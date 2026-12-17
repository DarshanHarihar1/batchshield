import { randomUUID } from 'node:crypto';
import {
  checkApproval,
  makeApproval,
  type Investigation,
  type PlannedAction,
  type Policy,
  type Proposal,
} from '../core/index';
import type { AppDeps } from './deps';
import { executeActions } from './execute';
import { issueBelongsToInvestigation, loadWorld, planPair, recompute, seesEveryUnitIssue, type World } from './recompute';

// Resolver invocations are capped at 25 s. Deadlines are absolute from the call start; the executor
// stops 5 s before them, and Continue resumes whatever is left.
const REMEDY_BUDGET_MS = 21_000;
const RECOMPUTE_BUDGET_MS = 10_000;

export type ApproveResult =
  | { ok: true; applied: string[]; remaining: string[]; stopped: { actionId: string; reason: string } | null }
  | { ok: false; reason: string };

type Loaded = {
  world: World;
  investigation: Investigation;
  paired: NonNullable<ReturnType<typeof planPair>>;
};

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

async function loadLocked(deps: AppDeps, investigationId: string, nowMs: number): Promise<Loaded | undefined> {
  const world = await loadWorld(deps, nowMs);
  if (!world) return undefined;
  const investigation = await deps.getInvestigation(investigationId);
  if (!investigation) return undefined;
  const ledger = await deps.listLedger(investigation.investigationId);
  const outcomes = await deps.listOutcomes(investigation.investigationId);
  const paired = planPair(world, investigation, ledger, outcomes);
  if (!paired) return undefined;
  return { world, investigation, paired };
}

function remedyMatches(proposal: Proposal, actions: readonly PlannedAction[]): boolean {
  return actions.every((action) =>
    proposal.actions.some((saved) => saved.actionId === action.actionId && saved.actionDigest === action.actionDigest),
  );
}

async function runRemedy(
  deps: AppDeps,
  loaded: Loaded,
  actions: PlannedAction[],
  accountId: string,
  proposalId: string,
  approvalId: string,
  started: number,
): Promise<ApproveResult> {
  const exec = await executeActions({
    investigation: loaded.investigation,
    actions,
    accountId,
    proposalId,
    approvalId,
    deadlineMs: started + REMEDY_BUDGET_MS,
  }, {
    ...deps,
    saveInvestigation: (next) => deps.putInvestigation(next),
    investigationProjectKey: loaded.world.investigationProjectKey,
  });
  return {
    ok: true,
    applied: exec.applied,
    remaining: exec.remaining,
    stopped: exec.stopped ?? null,
  };
}

async function boundToIssue(
  deps: AppDeps,
  issueId: string | undefined,
  investigationId: string,
): Promise<true | string> {
  if (issueId === undefined) return true;
  if (!issueId) return 'NO_ISSUE';
  const world = await loadWorld(deps, deps.nowMs());
  if (!world) return 'NO_PROPOSAL';
  const investigation = await deps.getInvestigation(investigationId);
  if (!investigation || investigation.status !== 'OPEN') return 'NO_PROPOSAL';
  if (!issueBelongsToInvestigation(world, investigation, issueId)) return 'NOT_VISIBLE';
  return true;
}

export async function approve(
  input: { proposalId: string; issueId?: string },
  accountId: string,
  deps: AppDeps,
): Promise<ApproveResult> {
  const started = deps.nowMs();
  const snapshot = await recompute(deps, {
    nowMs: started,
    runAutomatic: true,
    deadlineMs: started + RECOMPUTE_BUDGET_MS,
  });

  let investigationId = snapshot.investigations.find((view) => view.investigation.latestProposalId === input.proposalId)
    ?.investigation.investigationId;
  if (!investigationId) {
    const stored = input.proposalId ? await deps.getProposal(input.proposalId) : undefined;
    if (!stored) return { ok: false, reason: 'NO_PROPOSAL' };
    investigationId = stored.investigationId;
  }

  const bound = await boundToIssue(deps, input.issueId, investigationId);
  if (bound !== true) return { ok: false, reason: bound };

  const owner = randomUUID();
  let locked = false;
  try {
    const got = await deps.acquireLock(investigationId, owner, deps.nowMs());
    if (got === 'BUSY') return { ok: false, reason: 'BUSY' };
    locked = true;

    const loaded = await loadLocked(deps, investigationId, deps.nowMs());
    if (!loaded) return { ok: false, reason: 'NO_PROPOSAL' };
    const proposal = input.proposalId ? await deps.getProposal(input.proposalId) : undefined;
    const existing = proposal ? await deps.getApproval(proposal.proposalId) : undefined;
    const fullView = await seesEveryUnitIssue(deps, loaded.world, loaded.investigation.lotId);
    const verdict = checkApproval({
      proposal,
      latestProposalId: loaded.investigation.latestProposalId,
      existingApproval: existing,
      plan: loaded.paired.plan,
      accountId,
      policy: loaded.paired.policy,
      fullView,
      now: iso(deps.nowMs()),
    });
    if (!verdict.ok) return { ok: false, reason: verdict.reason };
    if (!proposal) return { ok: false, reason: 'NO_PROPOSAL' };

    const approval = makeApproval(proposal, accountId, iso(deps.nowMs()));
    await deps.putApproval(approval);
    return await runRemedy(deps, loaded, loaded.paired.remedy, accountId, proposal.proposalId, approval.approvalId, started);
  } finally {
    if (locked) await deps.releaseLock(investigationId, owner);
  }
}

export async function continueExecution(
  input: { investigationId: string; issueId?: string },
  accountId: string,
  deps: AppDeps,
): Promise<ApproveResult> {
  const started = deps.nowMs();
  if (!input.investigationId) return { ok: false, reason: 'NO_PROPOSAL' };
  const bound = await boundToIssue(deps, input.issueId, input.investigationId);
  if (bound !== true) return { ok: false, reason: bound };
  const owner = randomUUID();
  let locked = false;
  try {
    const got = await deps.acquireLock(input.investigationId, owner, deps.nowMs());
    if (got === 'BUSY') return { ok: false, reason: 'BUSY' };
    locked = true;

    const loaded = await loadLocked(deps, input.investigationId, deps.nowMs());
    if (!loaded) return { ok: false, reason: 'NO_PROPOSAL' };
    const proposal = loaded.investigation.latestProposalId
      ? await deps.getProposal(loaded.investigation.latestProposalId)
      : undefined;
    if (!proposal) return { ok: false, reason: 'NO_PROPOSAL' };
    const approval = await deps.getApproval(proposal.proposalId);
    if (!approval) return { ok: false, reason: 'NO_APPROVAL' };
    const policy: Policy | undefined = loaded.paired.policy;
    if (accountId !== policy?.approverAccountId) return { ok: false, reason: 'NOT_APPROVER' };
    const fullView = await seesEveryUnitIssue(deps, loaded.world, loaded.investigation.lotId);
    if (!fullView) return { ok: false, reason: 'PARTIAL_VIEW' };
    if (approval.evidenceDigest !== loaded.paired.plan.evidenceDigest) return { ok: false, reason: 'STALE' };
    if (!remedyMatches(proposal, loaded.paired.remedy)) return { ok: false, reason: 'STALE' };
    return await runRemedy(deps, loaded, loaded.paired.remedy, accountId, proposal.proposalId, approval.approvalId, started);
  } finally {
    if (locked) await deps.releaseLock(input.investigationId, owner);
  }
}
