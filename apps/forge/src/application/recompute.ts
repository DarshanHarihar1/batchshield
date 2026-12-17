import { randomUUID } from 'node:crypto';
import {
  buildUnits,
  computeSignal,
  decideUnit,
  makeProposal,
  openInvestigation,
  planInvestigation,
  proposalIsCurrent,
  type Investigation,
  type LedgerEntry,
  type Lot,
  type PlanResult,
  type PlannedAction,
  type Policy,
  type Proposal,
  type SignalCalculation,
  type Unit,
  type UnitDecision,
  type UnresolvedTicket,
  type Approval,
} from '../../../../packages/core/src/index';
import type { AppDeps } from './deps';
import { executeActions } from './execute';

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
    nowIso,
    nowMs,
  };
}

export function planPair(
  world: World,
  investigation: Investigation,
  ledger: readonly LedgerEntry[],
): { plan: PlanResult; automatic: PlannedAction[]; remedy: PlannedAction[]; lot: Lot; policy?: Policy } | undefined {
  const lot = world.lots.find((item) => item.lotId === investigation.lotId);
  if (!lot) return undefined;
  const policy = world.policies.get(lot.componentFamily);
  const signal = world.signals.find((item) => item.lotId === lot.lotId) ?? computeSignal(lot, world.units, world.nowIso);
  const input = {
    investigation,
    lot,
    ...(policy ? { policy } : {}),
    signal,
    units: world.units,
    decisions: world.decisions,
    ledger,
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
      const got = await deps.acquireLock(storedInv.investigationId, owner, opts.nowMs);
      if (got === 'BUSY') {
        const current = await deps.getInvestigation(storedInv.investigationId) ?? storedInv;
        const ledger = await deps.listLedger(current.investigationId);
        const paired = planPair(world, current, ledger);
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
      let paired = planPair(world, investigation, ledger);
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
        paired = planPair(world, investigation, ledger);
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
