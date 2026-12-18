import { randomUUID } from 'node:crypto';
import {
  buildUnits,
  componentSignals as groupComponentSignals,
  computeSignal,
  decideUnit,
  makeProposal,
  openInvestigation,
  planInvestigation,
  proposalIsCurrent,
  type Investigation,
  type LedgerEntry,
  type Lot,
  type OutcomeRecord,
  type PlanInput,
  type PlanResult,
  type PlannedAction,
  type Policy,
  type Proposal,
  type ComponentSignal,
  type SignalCalculation,
  type Unit,
  type UnitDecision,
  type UnresolvedTicket,
  type Approval,
} from '../core/index';
import type { AppDeps } from './deps';
import { executeActions } from './execute';
import { lotRequestLink, notifyApprover } from './notify';

export type InvestigationView = {
  investigation: Investigation;
  plan: PlanResult;
  proposal?: Proposal;
  approval?: Approval;
  busy?: boolean;
};

export type Snapshot = {
  units: Unit[];
  decisions: UnitDecision[];
  unresolved: UnresolvedTicket[];
  signals: SignalCalculation[];
  investigations: InvestigationView[];
};

export type World = {
  installationId: string;
  investigationProjectKey: string;
  tickets: Awaited<ReturnType<AppDeps['listTickets']>>;
  extra: Awaited<ReturnType<AppDeps['listExtraEvidence']>>;
  lots: Lot[];
  policies: Map<string, Policy>;
  units: Unit[];
  decisions: UnitDecision[];
  unresolved: UnresolvedTicket[];
  signals: SignalCalculation[];
  componentSignals: ComponentSignal[];
  nowIso: string;
  nowMs: number;
};

const EMPTY: Snapshot = { units: [], decisions: [], unresolved: [], signals: [], investigations: [] };

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

/** INTENT/UNCERTAIN actions are ids only on the real plan. Replaying them as FAILED
 *  returns the PlannedAction so the executor can reconcile by marker instead of skipping them. */
function replayLedger(ledger: readonly LedgerEntry[]): LedgerEntry[] {
  return ledger.map((entry) =>
    entry.status === 'INTENT' || entry.status === 'UNCERTAIN' ? { ...entry, status: 'FAILED' } : entry,
  );
}

export async function loadWorld(deps: Pick<
  AppDeps,
  'getConfig' | 'listTickets' | 'listExtraEvidence' | 'listCurrentLots' | 'getActivePolicy'
>, nowMs: number): Promise<World | undefined> {
  const config = await deps.getConfig();
  if (!config) return undefined;
  const tickets = await deps.listTickets();
  const extra = await deps.listExtraEvidence();
  const lots = await deps.listCurrentLots();
  const policies = new Map<string, Policy>();
  for (const lot of lots) {
    if (policies.has(lot.componentFamily)) continue;
    const policy = await deps.getActivePolicy(lot.componentFamily);
    if (policy) policies.set(lot.componentFamily, policy);
  }
  const nowIso = iso(nowMs);
  const built = buildUnits(tickets.map((record) => record.ticket), extra, lots, config.installationId);
  const lotById = new Map(lots.map((lot) => [lot.lotId, lot]));
  const decisions = built.units.map((unit) => {
    const lot = unit.lot.status === 'RESOLVED' ? lotById.get(unit.lot.lotId) : undefined;
    const policy = lot ? policies.get(lot.componentFamily) : undefined;
    return decideUnit(unit, lot, policy, nowIso);
  });
  const signals = lots.map((lot) => computeSignal(lot, built.units, nowIso));
  const grouped = groupComponentSignals(lots, built.units, nowIso);
  return {
    installationId: config.installationId,
    investigationProjectKey: config.investigationProjectKey || 'BSI',
    tickets,
    extra,
    lots,
    policies,
    units: built.units,
    decisions,
    unresolved: built.unresolved,
    signals,
    componentSignals: grouped,
    nowIso,
    nowMs,
  };
}

/** Other current lots of the same product. Printed on the brief and passed into the plan. */
export function siblingLots(world: World, lot: Lot): NonNullable<PlanInput['siblings']> {
  const siblings: NonNullable<PlanInput['siblings']>[number][] = [];
  for (const signal of world.signals) {
    if (signal.lotId === lot.lotId) continue;
    const other = world.lots.find((candidate) => candidate.lotId === signal.lotId);
    if (other?.product !== lot.product) continue;
    siblings.push({
      lotId: signal.lotId,
      n: signal.n,
      shippedUnits: signal.shippedUnits,
      multiplier: signal.multiplier,
      status: signal.status,
    });
  }
  return siblings;
}

/** Lot of a request, when the batch or the serial resolved one. */
export function lotIdForIssue(world: World, issueId: string): string | undefined {
  const owned = world.units.find((unit) => unit.issueIds.includes(issueId));
  if (owned && owned.lot.status === 'RESOLVED') return owned.lot.lotId;
  return world.unresolved.find((item) => item.issueId === issueId)?.lotId;
}

/** True when `issueId` is a request in the investigation's lot, or the investigation or safety issue. */
export function issueBelongsToInvestigation(
  world: World,
  investigation: { lotId: string; investigationIssueId?: string; safetyIssueId?: string },
  issueId: string,
): boolean {
  if (!issueId) return false;
  if (investigation.investigationIssueId === issueId || investigation.safetyIssueId === issueId) return true;
  return lotIdForIssue(world, issueId) === investigation.lotId;
}

/** True when the caller can see every issue on units whose lot resolved to `lotId`. */
export async function seesEveryUnitIssue(
  deps: Pick<AppDeps, 'visibleIssueIds'>,
  world: World,
  lotId: string,
): Promise<boolean> {
  const ids = issueIdsInLot(world, lotId, false);
  if (ids.length === 0) return true;
  const visible = await deps.visibleIssueIds(ids);
  return ids.every((id) => visible.has(id));
}

export function planPair(
  world: World,
  investigation: Investigation,
  ledger: readonly LedgerEntry[],
  outcomes: readonly OutcomeRecord[] = [],
): { plan: PlanResult; automatic: PlannedAction[]; remedy: PlannedAction[]; lot: Lot; policy?: Policy } | undefined {
  const lot = world.lots.find((item) => item.lotId === investigation.lotId);
  if (!lot) return undefined;
  const policy = world.policies.get(lot.componentFamily);
  const signal = world.signals.find((item) => item.lotId === lot.lotId) ?? computeSignal(lot, world.units, world.nowIso);
  const shared = world.componentSignals.find(
    (group) => group.status === 'SUSPECTED' && group.lotIds.includes(lot.lotId),
  );
  const input = {
    investigation,
    lot,
    ...(policy ? { policy } : {}),
    signal,
    units: world.units,
    decisions: world.decisions,
    ledger,
    outcomes,
    siblings: siblingLots(world, lot),
    ...(shared ? { sharedPart: { supplier: shared.supplier, componentLot: shared.componentLot } } : {}),
  };
  const plan = planInvestigation(input);
  const exec = planInvestigation({ ...input, ledger: replayLedger(ledger) });
  return { plan, automatic: exec.automatic, remedy: exec.remedy, lot, ...(policy ? { policy } : {}) };
}

function keepApproved(proposal: Proposal, approval: Approval, plan: PlanResult): boolean {
  if (approval.proposalId !== proposal.proposalId) return false;
  if (approval.evidenceDigest !== plan.evidenceDigest) return false;
  return plan.remedy.every((action) =>
    proposal.actions.some((saved) => saved.actionId === action.actionId && saved.actionDigest === action.actionDigest),
  );
}

function stamp(investigation: Investigation, nowIso: string): Investigation {
  const guidance: Investigation['guidance'] = {};
  for (const unitId of Object.keys(investigation.guidance)) {
    const record = investigation.guidance[unitId];
    if (record) guidance[unitId] = { ...record };
  }
  return {
    ...investigation,
    detection: { ...investigation.detection },
    guidance,
    guidanceHistory: investigation.guidanceHistory.map((record) => ({ ...record })),
    lastCheckedAt: nowIso,
  };
}

export async function recompute(
  deps: AppDeps,
  opts: { nowMs: number; runAutomatic: boolean; deadlineMs: number },
): Promise<Snapshot> {
  const world = await loadWorld(deps, opts.nowMs);
  if (!world) return EMPTY;

  for (const lot of world.lots) {
    const signal = world.signals.find((item) => item.lotId === lot.lotId);
    if (!signal || signal.status !== 'SUSPECTED') continue;
    const pointer = await deps.getOpenInvestigationId(lot.lotId);
    if (pointer && await deps.getInvestigation(pointer)) continue;
    const opened = openInvestigation(world.installationId, lot, signal, world.nowIso);
    const existing = await deps.getInvestigation(opened.investigationId);
    if (!existing) await deps.putInvestigation(opened);
    await deps.setOpenInvestigationId(lot.lotId, opened.investigationId);
  }

  const stored = await deps.listInvestigations();
  const open = stored.filter((investigation) => investigation.status === 'OPEN');
  const investigations: InvestigationView[] = [];
  let automaticApplied = 0;
  const stopped: { investigationId: string; actionId: string; reason: string }[] = [];

  for (const storedInv of open) {
    const owner = randomUUID();
    let locked = false;
    try {
      // The schedule runs up to the deadline. A 60s lock taken from the call-start clock
      // expires while this pass is still writing, and the issue trigger can take over.
      const lockAt = deps.nowMs();
      const remainingSec = Math.ceil((opts.deadlineMs - lockAt) / 1000);
      const ttlSec = Math.max(60, remainingSec + 30);
      const got = await deps.acquireLock(storedInv.investigationId, owner, lockAt, ttlSec);
      if (got === 'BUSY') {
        const current = await deps.getInvestigation(storedInv.investigationId) ?? storedInv;
        const ledger = await deps.listLedger(current.investigationId);
        const paired = await planWithOutcomes(deps, world, current, ledger);
        if (!paired) continue;
        const proposal = current.latestProposalId ? await deps.getProposal(current.latestProposalId) : undefined;
        const approval = proposal ? await deps.getApproval(proposal.proposalId) : undefined;
        investigations.push({
          investigation: current,
          plan: paired.plan,
          ...(proposal ? { proposal } : {}),
          ...(approval ? { approval } : {}),
          busy: true,
        });
        continue;
      }
      locked = true;

      let investigation = await deps.getInvestigation(storedInv.investigationId) ?? storedInv;
      let ledger = await deps.listLedger(investigation.investigationId);
      let paired = await planWithOutcomes(deps, world, investigation, ledger);
      if (!paired) continue;

      if (opts.runAutomatic && paired.automatic.length > 0) {
        const exec = await executeActions({
          investigation,
          actions: paired.automatic,
          deadlineMs: opts.deadlineMs,
        }, {
          ...deps,
          saveInvestigation: (next) => deps.putInvestigation(next),
          investigationProjectKey: world.investigationProjectKey,
        });
        investigation = exec.investigation;
        automaticApplied += exec.applied.length;
        if (exec.stopped) {
          stopped.push({
            investigationId: investigation.investigationId,
            actionId: exec.stopped.actionId,
            reason: exec.stopped.reason,
          });
        }
        ledger = await deps.listLedger(investigation.investigationId);
        paired = await planWithOutcomes(deps, world, investigation, ledger);
        if (!paired) continue;
      }

      let proposal = investigation.latestProposalId
        ? await deps.getProposal(investigation.latestProposalId)
        : undefined;
      let approval = proposal ? await deps.getApproval(proposal.proposalId) : undefined;
      if (paired.plan.remedy.length > 0) {
        const held = proposal && approval && keepApproved(proposal, approval, paired.plan);
        if (!held && !proposalIsCurrent(proposal, paired.plan, world.nowIso)) {
          const made = makeProposal(
            investigation.investigationId,
            paired.plan,
            world.nowIso,
            proposal?.proposalId,
          );
          await deps.putProposal(made);
          investigation = { ...investigation, latestProposalId: made.proposalId };
          proposal = made;
          approval = undefined;
        }
      }

      investigation = stamp(investigation, world.nowIso);
      await deps.putInvestigation(investigation);
      if (proposal && !approval && paired.plan.remedy.length > 0) {
        await notifyApprover({
          investigation,
          approverAccountId: paired.policy?.approverAccountId,
          request: lotRequestLink(world, investigation.lotId),
          deadlineMs: opts.deadlineMs,
        }, deps);
      }
      investigations.push({
        investigation,
        plan: paired.plan,
        ...(proposal ? { proposal } : {}),
        ...(approval ? { approval } : {}),
      });
    } finally {
      if (locked) await deps.releaseLock(storedInv.investigationId, owner);
    }
  }

  const snapshot: Snapshot = {
    units: world.units,
    decisions: world.decisions,
    unresolved: world.unresolved,
    signals: world.signals,
    investigations,
  };
  console.log(JSON.stringify({
    bs: 'recompute',
    investigations: investigations.length,
    automaticApplied,
    stopped: stopped.length > 0 ? stopped : null,
  }));
  return snapshot;
}

async function planWithOutcomes(
  deps: AppDeps,
  world: World,
  investigation: Investigation,
  ledger: readonly LedgerEntry[],
) {
  const outcomes = await deps.listOutcomes(investigation.investigationId);
  return planPair(world, investigation, ledger, outcomes);
}

/** Issue ids of units whose lot resolved to `lotId`. Unresolved tickets are optional (panel scope). */
export function issueIdsInLot(world: World, lotId: string, includeUnresolved: boolean): string[] {
  const ids = new Set<string>();
  for (const unit of world.units) {
    if (unit.lot.status !== 'RESOLVED' || unit.lot.lotId !== lotId) continue;
    for (const id of unit.issueIds) ids.add(id);
  }
  if (includeUnresolved) {
    for (const item of world.unresolved) {
      if (item.lotId === lotId) ids.add(item.issueId);
    }
  }
  return [...ids];
}
