import { describe, expect, it } from 'vitest';
import { draftEvidenceRequest, type EvidenceWording } from '../src/application/agent';
import { approve } from '../src/application/approve';
import { confirmEvidence } from '../src/application/confirm';
import type { AppDeps } from '../src/application/deps';
import { attachEvidencePack } from '../src/application/evidence-pack';
import { lotStatus } from '../src/application/lot-status';
import { parseLotsCsv } from '../src/application/lots-import';
import { recordOutcome } from '../src/application/outcome';
import { recompute, type Snapshot } from '../src/application/recompute';
import { S, T } from './core/fixture';
import { harness, LOT_ID } from './harness';

const failEvidence: EvidenceWording = {
  evidenceRequestWording: async () => {
    throw new Error('wording down');
  },
};

const HEADER = [
  'lotId',
  'revision',
  'product',
  'componentFamily',
  'shippedUnits',
  'shipStart',
  'baselineRatePerWindow',
  'windowDays',
  'faultCodes',
  'unitReplacementCents',
  'fieldKitCents',
  'effectiveDate',
  'serialFrom',
  'serialTo',
].join(',');

function lotLine(lotId: string, product: string): string {
  return [
    lotId,
    'r1',
    product,
    'relay-module',
    '10',
    T,
    '0.005',
    '90',
    'E-RLY-07',
    '120000',
    '9000',
    T,
    `VH3-${lotId}-00001`,
    `VH3-${lotId}-00010`,
  ].join(',');
}

async function recomputeNow(deps: AppDeps): Promise<Snapshot> {
  const nowMs = deps.nowMs();
  return recompute(deps, { nowMs, runAutomatic: true, deadlineMs: nowMs + 50_000 });
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

async function until(ready: () => boolean): Promise<void> {
  const start = Date.now();
  while (!ready()) {
    if (Date.now() - start > 1000) throw new Error('timed out');
    await wait(5);
  }
}

describe('lot csv quotes', () => {
  it('rejects an unclosed quote and names the line where it opened', () => {
    const opened = parseLotsCsv(`${HEADER}\n${lotLine('B99-01', '"VoltHome')}\n${lotLine('B99-02', 'Other')}`, {
      importedBy: 'admin',
      importedAt: T,
    });
    expect(opened).toEqual({ ok: false, errors: ['Line 2 has an unclosed quote'] });

    const later = parseLotsCsv(`${HEADER}\n${lotLine('B99-01', 'VoltHome')}\n${lotLine('B99-02', '"Other')}`, {
      importedBy: 'admin',
      importedAt: T,
    });
    expect(later).toEqual({ ok: false, errors: ['Line 3 has an unclosed quote'] });
  });

  it('keeps a quoted comma, an escaped quote, and a newline inside a closed quote', () => {
    const comma = parseLotsCsv(`${HEADER}\n${lotLine('B99-01', '"VoltHome, Gen-3"')}`, {
      importedBy: 'admin',
      importedAt: T,
    });
    expect(comma.ok).toBe(true);
    if (!comma.ok) return;
    expect(comma.lots[0]?.product).toBe('VoltHome, Gen-3');

    const escaped = parseLotsCsv(`${HEADER}\n${lotLine('B99-02', '"VoltHome ""Gen-3"""')}`, {
      importedBy: 'admin',
      importedAt: T,
    });
    expect(escaped.ok).toBe(true);
    if (!escaped.ok) return;
    expect(escaped.lots[0]?.product).toBe('VoltHome "Gen-3"');

    const closed = parseLotsCsv(`${HEADER}\n${lotLine('B99-03', '"VoltHome\nGen-3"')}`, {
      importedBy: 'admin',
      importedAt: T,
    });
    expect(closed.ok).toBe(true);
    if (!closed.ok) return;
    expect(closed.lots).toHaveLength(1);
    expect(closed.lots[0]?.product).toBe('VoltHome\nGen-3');
  });
});

describe('confirm is idempotent for the same value', () => {
  const input = {
    issueId: '20001',
    key: 'INSTALLER_CERTIFIED' as const,
    value: true,
    source: 'AGENT_CONFIRMED' as const,
  };

  it('returns the same result and does not store a second item', async () => {
    const h = harness();
    await recomputeNow(h.deps);
    const first = await confirmEvidence(input, 'admin', h.deps);
    const second = await confirmEvidence(input, 'admin', h.deps);
    expect(first.ok).toBe(true);
    expect(second).toEqual(first);
    const stored = (await h.deps.listExtraEvidence()).filter((item) => item.key === 'INSTALLER_CERTIFIED' && item.issueId === '20001');
    expect(stored).toHaveLength(1);
  });

  it('records a corrected value, then ignores the same correction', async () => {
    const h = harness();
    await recomputeNow(h.deps);
    const yes = await confirmEvidence(input, 'admin', h.deps);
    const no = await confirmEvidence({ ...input, value: false, source: 'TECH_INSPECTION' }, 'admin', h.deps);
    const again = await confirmEvidence({ ...input, value: false, source: 'TECH_INSPECTION' }, 'admin', h.deps);
    expect(yes.ok && no.ok && again.ok).toBe(true);
    if (!yes.ok || !no.ok || !again.ok) return;
    expect(no.previous).toEqual([true]);
    expect(no.evidenceId).not.toBe(yes.evidenceId);
    expect(again).toEqual(no);
    const stored = (await h.deps.listExtraEvidence()).filter((item) => item.key === 'INSTALLER_CERTIFIED' && item.issueId === '20001');
    expect(stored).toHaveLength(2);
  });

  it('stores one item when the same confirm runs twice together', async () => {
    const h = harness();
    await recomputeNow(h.deps);
    const corrected = { ...input, value: false as const };
    const [first, second] = await Promise.all([
      confirmEvidence(corrected, 'admin', h.deps),
      confirmEvidence(corrected, 'admin', h.deps),
    ]);
    expect(first.ok).toBe(true);
    expect(second).toEqual(first);
    if (!first.ok) return;
    expect(first.previous).toEqual([true]);
    const stored = (await h.deps.listExtraEvidence()).filter((item) => item.key === 'INSTALLER_CERTIFIED' && item.issueId === '20001');
    expect(stored).toHaveLength(2);
  });
});

describe('write resolvers run twice', () => {
  it('records one outcome when the same kind is saved twice', async () => {
    const h = harness();
    await recomputeNow(h.deps);
    const proposalId = (await h.lot()).latestProposalId;
    if (!proposalId) throw new Error('missing proposal');
    expect((await approve({ proposalId }, 'admin', h.deps)).ok).toBe(true);
    const inv = await h.lot();
    const first = await recordOutcome({ serial: S('00412'), outcome: 'NO_TROUBLE_FOUND' }, '20001', 'admin', h.deps);
    h.advance(1000);
    const second = await recordOutcome({ serial: S('00412'), outcome: 'NO_TROUBLE_FOUND' }, '20001', 'admin', h.deps);
    expect(first).toEqual({ ok: true });
    expect(second).toEqual({ ok: true });
    expect(await h.deps.listOutcomes(inv.investigationId)).toHaveLength(1);
    h.advance(1000);
    expect(await recordOutcome({ serial: S('00412'), outcome: 'REPAIRED_WITH_KIT' }, '20001', 'admin', h.deps)).toEqual({ ok: true });
    expect(await h.deps.listOutcomes(inv.investigationId)).toHaveLength(2);
  });

  it('attaches one evidence pack when the same lot is packed twice', async () => {
    const h = harness();
    await recomputeNow(h.deps);
    const first = await attachEvidencePack({ lotId: LOT_ID, accountId: 'admin' }, h.deps);
    h.advance(2 * 24 * 60 * 60 * 1000);
    const second = await attachEvidencePack({ lotId: LOT_ID, accountId: 'admin' }, h.deps);
    expect(first.ok).toBe(true);
    expect(second).toEqual(first);
    expect(h.attachments).toHaveLength(1);
    if (!first.ok) return;
    expect(first.filename).toBe('evidence-pack-B26-09-20261217.csv');
  });

  it('attaches one evidence pack when two packs run together', async () => {
    const h = harness();
    await recomputeNow(h.deps);
    let started = 0;
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const real = h.deps.attachIssueFile.bind(h.deps);
    h.deps.attachIssueFile = async (issueId, filename, csv) => {
      started += 1;
      if (started === 1) await gate;
      return real(issueId, filename, csv);
    };
    const pending = Promise.all([
      attachEvidencePack({ lotId: LOT_ID, accountId: 'admin' }, h.deps),
      attachEvidencePack({ lotId: LOT_ID, accountId: 'admin' }, h.deps),
    ]);
    await until(() => started >= 1);
    release();
    const [first, second] = await pending;
    expect(first.ok).toBe(true);
    expect(second).toEqual(first);
    expect(h.attachments).toHaveLength(1);
  });

  it('posts one evidence draft when two drafts run together', async () => {
    const h = harness();
    await recomputeNow(h.deps);
    let started = 0;
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const real = h.deps.postInternalComment.bind(h.deps);
    h.deps.postInternalComment = async (issueId, body) => {
      started += 1;
      if (started === 1) await gate;
      return real(issueId, body);
    };
    const request = { issueId: '20004', issueKey: 'RMA-4', accountId: 'agent' };
    const pending = Promise.all([
      draftEvidenceRequest(request, h.deps, failEvidence),
      draftEvidenceRequest(request, h.deps, failEvidence),
    ]);
    await until(() => started >= 1);
    release();
    const results = await pending;
    expect(h.comments.filter((comment) => comment.issueId === '20004')).toHaveLength(1);
    expect(results.every((result) => result.ok)).toBe(true);
    const created = results.find((result) => result.ok && result.existing === false);
    const reused = results.find((result) => result.ok && result.existing === true);
    expect(created && reused && created.ok && reused.ok && created.commentId === reused.commentId).toBe(true);
  });
});

describe('lot status when nothing matches', () => {
  it('says the lot is not loaded, in a sentence', async () => {
    const h = harness();
    await recomputeNow(h.deps);
    const missing = await lotStatus({ lotId: 'B99-99' }, h.deps);
    expect(missing).toEqual({ ok: true, lots: [], message: 'No lot matches B99-99.' });

    const serial = await lotStatus({ serial: 'VH3-NONE-1' }, h.deps);
    expect(serial).toEqual({ ok: true, lots: [], message: 'No lot matches VH3-NONE-1.' });

    const key = await lotStatus({ issueKey: 'RMA-404' }, h.deps);
    expect(key).toEqual({ ok: true, lots: [], message: 'No lot matches RMA-404.' });
  });

  it('still finds a lot by id, serial, or request key', async () => {
    const h = harness();
    await recomputeNow(h.deps);
    const byId = await lotStatus({ lotId: 'B26-09' }, h.deps);
    expect(byId.lots.map((lot) => lot.lotId)).toEqual(['B26-09']);
    expect(byId.message).not.toContain('is loaded');

    const bySerial = await lotStatus({ serial: 'VH3-B2511-01133' }, h.deps);
    expect(bySerial.lots.map((lot) => lot.lotId)).toEqual(['B25-11']);

    const byKey = await lotStatus({ issueKey: 'rma-7' }, h.deps);
    expect(byKey.lots.map((lot) => lot.lotId)).toEqual(['B25-11']);

    const asLotId = await lotStatus({ lotId: 'VH3-B2511-01133' }, h.deps);
    expect(asLotId.lots.map((lot) => lot.lotId)).toEqual(['B25-11']);

    const empty = await lotStatus({}, h.deps);
    expect(empty.message).toBe('1 suspected lot: B26-09, 5 units, 8.3× expected. Not complete: 1 gap');
  });

  it('does not reveal the lot of a request or serial the caller cannot open', async () => {
    const h = harness();
    await recomputeNow(h.deps);
    const ticket = (await h.deps.listTickets()).find((record) => record.ticket.key === 'RMA-7');
    if (!ticket) throw new Error('missing RMA-7');
    h.hidden.add(ticket.ticket.issueId);
    expect(await lotStatus({ issueKey: 'RMA-7' }, h.deps)).toEqual({ ok: true, lots: [], message: 'No lot matches RMA-7.' });
    expect((await lotStatus({ serial: 'VH3-B2511-01133' }, h.deps)).lots).toEqual([]);
  });
});

describe('deleted request', () => {
  it('forgets a stored request whose issue is gone', async () => {
    const { ingestTicket } = await import('../src/application/ingest-ticket');
    const removed: string[] = [];
    const deps = {
      config: {} as never,
      readIssue: async () => null,
      getTicket: async () => ({ ticket: { issueId: '9' } } as never),
      putTicket: async () => {},
      deleteTicket: async (id: string) => { removed.push(id); },
      gapFill: async () => ({ ok: false as const, error: 'off' }),
      now: () => '2026-12-19T00:00:00.000Z',
    };
    expect(await ingestTicket('9', deps)).toEqual({ outcome: 'NOT_FOUND', removed: true });
    expect(removed).toEqual(['9']);
    expect(await ingestTicket('9', { ...deps, getTicket: async () => undefined })).toEqual({ outcome: 'NOT_FOUND' });
  });
});
