import { describe, expect, it } from 'vitest';
import type { Investigation, LedgerEntry, PlannedAction } from '../src/core/index';
import { executeActions } from '../src/application/execute';
import { HttpStatusError } from '../src/application/http-error';

const T = '2026-12-17T12:00:00.000Z';
const NOW = Date.parse(T);

function investigation(): Investigation {
  return {
    investigationId: 'inv-1',
    streamId: 'stream-1',
    lotId: 'B26-09',
    componentFamily: 'relay-module',
    countRuleKey: 'E-RLY-07',
    episode: 1,
    status: 'OPEN',
    openedAt: T,
    detection: { detectedAt: T, n: 3, expectedCount: 0.6, multiplier: 5 },
    lastCheckedAt: T,
    guidance: {},
    guidanceHistory: [],
  };
}

function action(id: string, over: Partial<PlannedAction> = {}): PlannedAction {
  return {
    actionId: id,
    kind: 'CREATE_INVESTIGATION',
    investigationId: 'inv-1',
    summary: `Issue ${id}`,
    body: `Marker [BS:${id}]`,
    visibility: 'RESTRICTED_PROJECT',
    executionAs: 'APP',
    approvalRequired: false,
    dependsOn: [],
    actionDigest: `dig-${id}`,
    ...over,
  };
}

function harness(over: {
  find?: (actionId: string) => Promise<{ complete: boolean; found: { id: string; key?: string }[] }>;
  create?: () => Promise<{ id: string; key: string }>;
  afterWrite?: (action: PlannedAction) => void;
} = {}) {
  const ledger: LedgerEntry[] = [];
  const issues: { id: string; key: string; body: string }[] = [];
  let writes = 0;
  let saved: Investigation | undefined;
  const deps = {
    listLedger: async () => ledger.map((entry) => ({ ...entry })),
    putLedger: async (entry: LedgerEntry) => {
      const index = ledger.findIndex((item) => item.actionId === entry.actionId);
      if (index >= 0) ledger[index] = entry;
      else ledger.push(entry);
    },
    saveInvestigation: async (next: Investigation) => {
      saved = next;
    },
    investigationProjectKey: 'BSI',
    createIssue: async (_as: 'app' | 'user', draft: { body: string }) => {
      if (over.create) return over.create();
      writes += 1;
      const id = `i-${writes}`;
      const key = `BSI-${writes}`;
      issues.push({ id, key, body: draft.body });
      return { id, key };
    },
    findIssuesByMarker: async (_as: 'app' | 'user', _project: string, actionId: string) => {
      if (over.find) return over.find(actionId);
      const needle = `[BS:${actionId}]`;
      return { complete: true, found: issues.filter((issue) => issue.body.includes(needle)).map((issue) => ({ id: issue.id, key: issue.key })) };
    },
    postInternalComment: async () => {
      throw new Error('unexpected comment');
    },
    findCommentsByMarker: async () => ({ complete: true, found: [] as { id: string }[] }),
    linkIssues: async () => {
      throw new Error('unexpected link');
    },
    findLink: async () => ({ complete: true, found: [] as { id: string }[] }),
    nowMs: () => NOW,
    ...(over.afterWrite ? { afterWrite: over.afterWrite } : {}),
  };
  return {
    deps,
    ledger,
    get writes() {
      return writes;
    },
    saved: () => saved,
  };
}

async function run(h: ReturnType<typeof harness>, actions: PlannedAction[], deadlineMs = NOW + 60_000) {
  return executeActions({ investigation: investigation(), actions, deadlineMs }, h.deps);
}

describe('executeActions', () => {
  it('adopts an existing marker and does not write', async () => {
    const h = harness({
      find: async () => ({ complete: true, found: [{ id: '99', key: 'BSI-9' }] }),
    });
    const result = await run(h, [action('a')]);
    expect(result.applied).toEqual(['a']);
    expect(result.stopped).toBeUndefined();
    expect(h.writes).toBe(0);
    expect(h.ledger.find((entry) => entry.actionId === 'a')?.status).toBe('APPLIED');
    expect(h.saved()?.investigationIssueId).toBe('99');
  });

  it('reconciles a crash after the Jira write on the next run', async () => {
    let crashed = false;
    const h = harness({
      afterWrite: () => {
        if (!crashed) {
          crashed = true;
          throw new Error('crash');
        }
      },
    });
    const first = await run(h, [action('a')]);
    expect(first.stopped).toEqual({ actionId: 'a', reason: 'UNCERTAIN' });
    expect(h.writes).toBe(1);
    const second = await run(h, [action('a')]);
    expect(second.applied).toEqual(['a']);
    expect(second.stopped).toBeUndefined();
    expect(h.writes).toBe(1);
    expect(h.ledger.find((entry) => entry.actionId === 'a')?.status).toBe('APPLIED');
  });

  it('blocks when two markers match and does not write', async () => {
    const h = harness({
      find: async () => ({ complete: true, found: [{ id: '1', key: 'BSI-1' }, { id: '2', key: 'BSI-2' }] }),
    });
    const result = await run(h, [action('a')]);
    expect(result.stopped).toEqual({ actionId: 'a', reason: 'MULTIPLE_MARKERS' });
    expect(h.writes).toBe(0);
    expect(h.ledger.find((entry) => entry.actionId === 'a')).toMatchObject({ status: 'BLOCKED', lastErrorCode: 'MULTIPLE_MARKERS' });
  });

  it('stops uncertain when the marker search is incomplete and does not write', async () => {
    const h = harness({ find: async () => ({ complete: false, found: [] }) });
    const result = await run(h, [action('a')]);
    expect(result.stopped).toEqual({ actionId: 'a', reason: 'UNCERTAIN' });
    expect(h.writes).toBe(0);
    expect(h.ledger.find((entry) => entry.actionId === 'a')?.status).toBe('UNCERTAIN');
  });

  it('records HTTP 400 as FAILED', async () => {
    const h = harness({
      create: async () => {
        throw new HttpStatusError(400);
      },
    });
    const result = await run(h, [action('a')]);
    expect(result.stopped).toEqual({ actionId: 'a', reason: 'FAILED' });
    expect(h.ledger.find((entry) => entry.actionId === 'a')).toMatchObject({ status: 'FAILED', lastErrorCode: 'HTTP_400' });
  });

  it('records HTTP 503 and a thrown error as UNCERTAIN', async () => {
    const unavailable = harness({
      create: async () => {
        throw new HttpStatusError(503);
      },
    });
    expect((await run(unavailable, [action('a')])).stopped).toEqual({ actionId: 'a', reason: 'UNCERTAIN' });
    expect(unavailable.ledger.find((entry) => entry.actionId === 'a')?.status).toBe('UNCERTAIN');

    const dropped = harness({
      create: async () => {
        throw new Error('network');
      },
    });
    expect((await run(dropped, [action('b')])).stopped).toEqual({ actionId: 'b', reason: 'UNCERTAIN' });
    expect(dropped.ledger.find((entry) => entry.actionId === 'b')?.status).toBe('UNCERTAIN');
  });

  it('stops when a dependency is not applied and does not write', async () => {
    const h = harness();
    const result = await run(h, [action('b', { dependsOn: ['missing'] })]);
    expect(result.stopped).toEqual({ actionId: 'b', reason: 'DEPENDENCY' });
    expect(result.remaining).toEqual(['b']);
    expect(h.writes).toBe(0);
    expect(h.ledger).toHaveLength(0);
  });

  it('stops at the deadline and lists the remaining actions', async () => {
    const h = harness();
    const result = await run(h, [action('a'), action('b')], NOW - 1);
    expect(result.stopped).toEqual({ actionId: 'a', reason: 'DEADLINE' });
    expect(result.remaining).toEqual(['a', 'b']);
    expect(result.applied).toEqual([]);
    expect(h.writes).toBe(0);
  });

  it('does not create an issue while an uncertain creation is younger than 5 minutes', async () => {
    const h = harness();
    await h.deps.putLedger({
      actionId: 'a',
      investigationId: 'inv-1',
      kind: 'CREATE_INVESTIGATION',
      actionDigest: 'dig-a',
      status: 'UNCERTAIN',
      actor: 'APP',
      attempts: 1,
      updatedAt: new Date(NOW - 60_000).toISOString(),
    });
    const result = await run(h, [action('a')]);
    expect(result.stopped).toEqual({ actionId: 'a', reason: 'UNCERTAIN' });
    expect(h.writes).toBe(0);
    expect(h.ledger.find((entry) => entry.actionId === 'a')?.status).toBe('UNCERTAIN');
  });

  it('retries keep the first uncertain time, so creation resumes 5 minutes after it', async () => {
    const h = harness();
    let now = NOW;
    h.deps.nowMs = () => now;
    await h.deps.putLedger({
      actionId: 'a',
      investigationId: 'inv-1',
      kind: 'CREATE_INVESTIGATION',
      actionDigest: 'dig-a',
      status: 'UNCERTAIN',
      actor: 'APP',
      attempts: 1,
      updatedAt: new Date(NOW).toISOString(),
    });
    for (let minute = 1; minute <= 4; minute += 1) {
      now = NOW + minute * 60_000;
      const result = await run(h, [action('a')], now + 60_000);
      expect(result.stopped?.reason).toBe('UNCERTAIN');
    }
    expect(h.writes).toBe(0);
    now = NOW + 5 * 60_000 + 1;
    const result = await run(h, [action('a')], now + 60_000);
    expect(result.applied).toEqual(['a']);
    expect(h.writes).toBe(1);
  });
});
