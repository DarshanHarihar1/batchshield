import {
  applyResult,
  type Investigation,
  type LedgerEntry,
  type LedgerStatus,
  type PlannedAction,
} from '../core/index';
import type { AppDeps, AsWho, MarkerSearch } from './deps';
import { httpStatusOf } from './http-error';

const FIVE_MIN_MS = 5 * 60 * 1000;
const DEADLINE_BUFFER_MS = 5 * 1000;

export type StopReason = 'DEADLINE' | 'DEPENDENCY' | 'UNCERTAIN' | 'FAILED' | 'MULTIPLE_MARKERS' | 'BLOCKED';

export type ExecuteResult = {
  investigation: Investigation;
  applied: string[];
  stopped?: { actionId: string; reason: StopReason };
  remaining: string[];
};

type ExecDeps = Pick<
  AppDeps,
  | 'listLedger'
  | 'putLedger'
  | 'createIssue'
  | 'findIssuesByMarker'
  | 'postInternalComment'
  | 'findCommentsByMarker'
  | 'linkIssues'
  | 'findLink'
  | 'nowMs'
  | 'afterWrite'
> & {
  saveInvestigation(investigation: Investigation): Promise<void>;
  investigationProjectKey: string;
};

const ISSUE_KINDS = new Set<PlannedAction['kind']>([
  'CREATE_INVESTIGATION',
  'CREATE_SAFETY_REVIEW',
  'CREATE_REVIEW_TASK',
]);

function asWho(executionAs: PlannedAction['executionAs']): AsWho {
  return executionAs === 'APP' ? 'app' : 'user';
}

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

function entryFor(
  action: PlannedAction,
  status: LedgerStatus,
  attempts: number,
  updatedAt: string,
  extra: {
    accountId?: string;
    proposalId?: string;
    approvalId?: string;
    artifactId?: string;
    artifactKey?: string;
    lastErrorCode?: string;
  },
): LedgerEntry {
  const entry: LedgerEntry = {
    actionId: action.actionId,
    investigationId: action.investigationId,
    kind: action.kind,
    actionDigest: action.actionDigest,
    status,
    actor: action.executionAs,
    attempts,
    updatedAt,
  };
  if (extra.proposalId) entry.proposalId = extra.proposalId;
  if (extra.approvalId) entry.approvalId = extra.approvalId;
  if (extra.accountId) entry.actorAccountId = extra.accountId;
  if (action.targetIssueId) entry.targetIssueId = action.targetIssueId;
  if (extra.artifactId) entry.artifactId = extra.artifactId;
  if (extra.artifactKey) entry.artifactKey = extra.artifactKey;
  if (extra.lastErrorCode) entry.lastErrorCode = extra.lastErrorCode;
  return entry;
}

async function searchMarkers(
  action: PlannedAction,
  investigation: Investigation,
  deps: ExecDeps,
): Promise<MarkerSearch> {
  const as = asWho(action.executionAs);
  try {
    if (ISSUE_KINDS.has(action.kind)) {
      return await deps.findIssuesByMarker(as, deps.investigationProjectKey, action.actionId);
    }
    if (action.kind === 'ROUTE_UNIT' || action.kind === 'WITHDRAW_GUIDANCE') {
      if (!action.targetIssueId) return { complete: false, found: [] };
      return await deps.findCommentsByMarker(as, action.targetIssueId, action.actionId);
    }
    if (action.kind === 'LINK_REQUEST') {
      if (!investigation.investigationIssueId || !action.targetIssueId) return { complete: false, found: [] };
      return await deps.findLink(as, investigation.investigationIssueId, action.targetIssueId);
    }
    if (action.kind === 'LINK_SAFETY_REVIEW') {
      if (!investigation.investigationIssueId || !investigation.safetyIssueId) return { complete: false, found: [] };
      return await deps.findLink(as, investigation.investigationIssueId, investigation.safetyIssueId);
    }
    return { complete: false, found: [] };
  } catch {
    return { complete: false, found: [] };
  }
}

async function writeOnce(
  action: PlannedAction,
  investigation: Investigation,
  deps: ExecDeps,
): Promise<{ id: string; key?: string }> {
  const as = asWho(action.executionAs);
  if (ISSUE_KINDS.has(action.kind)) {
    if (!action.summary) throw new Error('issue action has no summary');
    return deps.createIssue(as, {
      projectKey: deps.investigationProjectKey,
      issueTypeName: 'Task',
      summary: action.summary,
      body: action.body,
    });
  }
  if (action.kind === 'ROUTE_UNIT' || action.kind === 'WITHDRAW_GUIDANCE') {
    if (!action.targetIssueId) throw new Error('comment action has no target');
    return deps.postInternalComment(action.targetIssueId, action.body);
  }
  if (action.kind === 'LINK_REQUEST') {
    if (!investigation.investigationIssueId || !action.targetIssueId) throw new Error('request link is missing an end');
    return deps.linkIssues(investigation.investigationIssueId, action.targetIssueId);
  }
  if (action.kind === 'LINK_SAFETY_REVIEW') {
    if (!investigation.investigationIssueId || !investigation.safetyIssueId) throw new Error('safety link is missing an end');
    return deps.linkIssues(investigation.investigationIssueId, investigation.safetyIssueId);
  }
  throw new Error(`unsupported action ${action.kind}`);
}

export async function executeActions(
  args: {
    investigation: Investigation;
    actions: PlannedAction[];
    accountId?: string;
    proposalId?: string;
    approvalId?: string;
    deadlineMs: number;
  },
  deps: ExecDeps,
): Promise<ExecuteResult> {
  let investigation = args.investigation;
  const applied: string[] = [];
  const extra = {
    ...(args.accountId ? { accountId: args.accountId } : {}),
    ...(args.proposalId ? { proposalId: args.proposalId } : {}),
    ...(args.approvalId ? { approvalId: args.approvalId } : {}),
  };

  const stop = (index: number, actionId: string, reason: StopReason): ExecuteResult => ({
    investigation,
    applied,
    stopped: { actionId, reason },
    remaining: args.actions.slice(index).map((action) => action.actionId),
  });

  for (let index = 0; index < args.actions.length; index++) {
    const action = args.actions[index];
    if (!action) continue;
    const ledger = await deps.listLedger(action.investigationId);
    const prev = ledger.find((entry) => entry.actionId === action.actionId);

    if (prev?.status === 'APPLIED') continue;
    if (prev?.status === 'BLOCKED') return stop(index, action.actionId, 'BLOCKED');

    const blockedBy = action.dependsOn.find((id) => ledger.find((entry) => entry.actionId === id)?.status !== 'APPLIED');
    if (blockedBy) return stop(index, action.actionId, 'DEPENDENCY');

    if (deps.nowMs() > args.deadlineMs - DEADLINE_BUFFER_MS) return stop(index, action.actionId, 'DEADLINE');

    const reconciling = prev?.status === 'INTENT' || prev?.status === 'UNCERTAIN';
    const previousUpdatedAt = prev?.updatedAt;
    const attempts = (prev?.attempts ?? 0) + 1;
    const intent = entryFor(action, 'INTENT', attempts, iso(deps.nowMs()), extra);
    // Retries of an uncertain action keep its first time, so the 5-minute wait below can end.
    if (!reconciling) await deps.putLedger(intent);

    const search = await searchMarkers(action, investigation, deps);
    if (!search.complete) {
      if (!reconciling) await deps.putLedger(entryFor(action, 'UNCERTAIN', attempts, iso(deps.nowMs()), extra));
      return stop(index, action.actionId, 'UNCERTAIN');
    }
    if (search.found.length > 1) {
      await deps.putLedger(entryFor(action, 'BLOCKED', attempts, iso(deps.nowMs()), {
        ...extra,
        lastErrorCode: 'MULTIPLE_MARKERS',
      }));
      return stop(index, action.actionId, 'MULTIPLE_MARKERS');
    }

    let artifact = search.found[0];
    if (!artifact) {
      const previousMs = previousUpdatedAt ? Date.parse(previousUpdatedAt) : Number.NaN;
      const young = Number.isFinite(previousMs) && deps.nowMs() - previousMs < FIVE_MIN_MS;
      if (reconciling && ISSUE_KINDS.has(action.kind) && young) {
        return stop(index, action.actionId, 'UNCERTAIN');
      }
      if (reconciling) await deps.putLedger(intent);
      try {
        artifact = await writeOnce(action, investigation, deps);
        deps.afterWrite?.(action);
      } catch (error) {
        const status = httpStatusOf(error);
        console.warn(JSON.stringify({ bs: 'write-failed', kind: action.kind, status: status ?? null, message: String((error as Error)?.message ?? error).slice(0, 300) }));
        if (status !== undefined && status >= 400 && status < 500) {
          await deps.putLedger(entryFor(action, 'FAILED', attempts, iso(deps.nowMs()), {
            ...extra,
            lastErrorCode: `HTTP_${status}`,
          }));
          return stop(index, action.actionId, 'FAILED');
        }
        await deps.putLedger(entryFor(action, 'UNCERTAIN', attempts, iso(deps.nowMs()), extra));
        return stop(index, action.actionId, 'UNCERTAIN');
      }
    }

    const hit = artifact;
    if (!hit) {
      await deps.putLedger(entryFor(action, 'UNCERTAIN', attempts, iso(deps.nowMs()), extra));
      return stop(index, action.actionId, 'UNCERTAIN');
    }
    await deps.putLedger(entryFor(action, 'APPLIED', attempts, iso(deps.nowMs()), {
      ...extra,
      artifactId: hit.id,
      ...(hit.key ? { artifactKey: hit.key } : {}),
    }));
    investigation = applyResult(investigation, action, { id: hit.id, ...(hit.key ? { key: hit.key } : {}) }, iso(deps.nowMs()));
    await deps.saveInvestigation(investigation);
    applied.push(action.actionId);
  }

  return { investigation, applied, remaining: [] };
}
