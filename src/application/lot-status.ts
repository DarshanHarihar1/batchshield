import {
  EVIDENCE_LABEL,
  formatGrouped,
  type Containment,
  type ContainmentStatus,
  type Lot,
  type Proposal,
  type SafetyDecision,
  type SafetyDecisionStatus,
  type SignalCalculation,
} from '../core/index';
import type { AppDeps } from './deps';
import { issueIdsInLot, loadWorld, planPair, type World } from './recompute';
import { proposalStatus } from './viewer';

export type LotNeedsEvidence = {
  serial: string;
  missing: string[];
};

export type LotStatusFull = {
  lotId: string;
  product: string;
  status: string;
  unitsCounted: number;
  shippedUnits: number;
  multiplier: number | null;
  expectedCount: number | null;
  investigationKey?: string;
  counts: { eligible: number; excluded: number; needsEvidence: number; notCovered: number };
  needsEvidence: LotNeedsEvidence[];
  proposalStatus: 'PENDING' | 'APPROVED_IN_PROGRESS' | 'NONE';
  money: { proposed: string; applied: string; underReview: string; realisedEstimate: string };
  supplier?: string;
  componentLot?: string;
};

export type LotStatusPartial = {
  lotId: string;
  partial: true;
  visible: number;
  total: number;
};

export type LotStatusLot = LotStatusFull | LotStatusPartial;

export type HoldWords = {
  status: string;
  note?: string;
  setAt?: string;
};

export type SafetyWords = {
  status: string;
  setAt?: string;
};

/** Lot status as the agent hears it: signal and plan are words, and an open investigation adds the hold and the safety read. */
export type SpokenLot = Omit<LotStatusFull, 'status' | 'proposalStatus'> & {
  status: string;
  proposalStatus: string;
  containment?: HoldWords;
  safetyDecision?: SafetyWords;
};

export type LotStatusResult = {
  ok: true;
  lots: Array<SpokenLot | LotStatusPartial>;
  message: string;
};

/** One row on the lots page. Partial rows carry a count only, same as lot status. */
export type LotsPageFull = LotStatusFull & {
  partial: false;
  containment: string;
  safety: string;
  plan: string;
  /** Open investigation issue the caller cannot open. The key is omitted. */
  investigationRestricted: boolean;
  /** Suspected lot whose investigation issue the caller can open. */
  canPack: boolean;
};

export type LotsPageRow = LotsPageFull | LotStatusPartial;

export type LotsPageResult = {
  ok: true;
  lots: LotsPageRow[];
};

function isPartial(lot: LotStatusLot): lot is LotStatusPartial {
  return 'partial' in lot && lot.partial === true;
}


function usd(cents: number): string {
  return `$${formatGrouped(cents)}`;
}

function unitPhrase(count: number): string {
  return count === 1 ? '1 unit' : `${count} units`;
}

function lotPhrase(lot: LotStatusFull): string {
  const times = lot.multiplier === null || !Number.isFinite(lot.multiplier) ? 'n/a' : lot.multiplier.toFixed(1);
  return `${lot.lotId}, ${unitPhrase(lot.unitsCounted)}, ${times}× expected`;
}

function messageFor(lots: LotStatusLot[]): string {
  const full = lots.filter((lot): lot is LotStatusFull => !isPartial(lot));
  const partial = lots.filter(isPartial);
  const suspected = full.filter((lot) => lot.status === 'SUSPECTED');
  const other = full.filter((lot) => lot.status !== 'SUSPECTED');
  const lines: string[] = [];
  if (suspected.length > 0) {
    const noun = suspected.length === 1 ? 'suspected lot' : 'suspected lots';
    lines.push(`${suspected.length} ${noun}: ${suspected.map(lotPhrase).join('; ')}.`);
  }
  if (other.length > 0) {
    const noun = other.length === 1 ? 'lot' : 'lots';
    lines.push(`${other.length} ${noun}: ${other.map(lotPhrase).join('; ')}.`);
  }
  if (partial.length === 1) lines.push('1 lot is partly visible.');
  else if (partial.length > 1) lines.push(`${partial.length} lots are partly visible.`);
  if (lines.length === 0) return 'No suspected lots.';
  return lines.join(' ');
}

async function oneLot(
  deps: AppDeps,
  world: World,
  lot: Lot,
  signal: SignalCalculation,
  includeUnresolved = false,
): Promise<LotStatusLot> {
  const ids = issueIdsInLot(world, lot.lotId, includeUnresolved);
  const visible = await deps.visibleIssueIds(ids);
  const visibleCount = ids.filter((id) => visible.has(id)).length;
  if (visibleCount !== ids.length) {
    return { lotId: lot.lotId, partial: true, visible: visibleCount, total: ids.length };
  }

  const investigationId = await deps.getOpenInvestigationId(lot.lotId);
  const stored = investigationId ? await deps.getInvestigation(investigationId) : undefined;
  const investigation = stored && stored.status === 'OPEN' ? stored : undefined;

  const decisionById = new Map(world.decisions.map((decision) => [decision.unitId, decision]));
  const inLot = world.units.filter((unit) => unit.lot.status === 'RESOLVED' && unit.lot.lotId === lot.lotId);
  const counts = { eligible: 0, excluded: 0, needsEvidence: 0, notCovered: 0 };
  const needsEvidence: LotNeedsEvidence[] = [];
  for (const unit of inLot) {
    const decision = decisionById.get(unit.unitId);
    if (!decision) continue;
    if (decision.state === 'ELIGIBLE') counts.eligible += 1;
    else if (decision.state === 'EXCLUDED') counts.excluded += 1;
    else if (decision.state === 'NEEDS_EVIDENCE') {
      counts.needsEvidence += 1;
      needsEvidence.push({
        serial: unit.serial,
        missing: decision.missingKeys.map((key) => EVIDENCE_LABEL[key]),
      });
    } else if (decision.state === 'NOT_COVERED') counts.notCovered += 1;
  }
  needsEvidence.sort((a, b) => a.serial.localeCompare(b.serial));

  let proposal: Proposal | undefined;
  let proposalState: LotStatusFull['proposalStatus'] = 'NONE';
  let money: LotStatusFull['money'] = { proposed: '$0', applied: '$0', underReview: '$0', realisedEstimate: '$0' };
  if (investigation) {
    const ledger = await deps.listLedger(investigation.investigationId);
    const outcomes = await deps.listOutcomes(investigation.investigationId);
    const paired = planPair(world, investigation, ledger, outcomes);
    proposal = investigation.latestProposalId ? await deps.getProposal(investigation.latestProposalId) : undefined;
    if (paired) {
      const approval = proposal ? await deps.getApproval(proposal.proposalId) : undefined;
      const evidenceMatches = !!approval && approval.evidenceDigest === paired.plan.evidenceDigest;
      const runnable = paired.remedy;
      const savedActions = proposal?.actions ?? [];
      const matches = !!proposal && evidenceMatches && runnable.every((action) =>
        savedActions.some((saved) => saved.actionId === action.actionId && saved.actionDigest === action.actionDigest),
      );
      proposalState = proposalStatus(
        proposal,
        !!approval,
        evidenceMatches,
        matches ? runnable.length : 0,
        paired.plan.remedy.length,
      );
      money = {
        proposed: usd(paired.plan.money.proposedCents),
        applied: usd(paired.plan.money.appliedCents),
        underReview: usd(paired.plan.money.underReviewCents),
        realisedEstimate: usd(paired.plan.money.confirmedCents),
      };
    }
  }

  const row: LotStatusFull = {
    lotId: lot.lotId,
    product: lot.product,
    status: signal.status,
    unitsCounted: signal.n,
    shippedUnits: signal.shippedUnits,
    multiplier: signal.multiplier,
    expectedCount: signal.expectedCount,
    counts,
    needsEvidence,
    proposalStatus: proposalState,
    money,
  };
  if (investigation?.investigationIssueId && investigation.investigationIssueKey) {
    if (await deps.canSeeIssue(investigation.investigationIssueId)) {
      row.investigationKey = investigation.investigationIssueKey;
    }
  }
  if (lot.supplier) row.supplier = lot.supplier;
  if (lot.componentLot) row.componentLot = lot.componentLot;
  return row;
}

export async function lotStatus(input: { lotId?: string }, deps: AppDeps): Promise<LotStatusResult> {
  const world = await loadWorld(deps, deps.nowMs());
  const wanted = input.lotId?.trim() ?? '';
  if (!world) return { ok: true, lots: [], message: wanted ? 'No lot matches that id.' : 'No suspected lots.' };
  const selected = world.lots
    .filter((lot) => {
      if (wanted) return lot.lotId === wanted;
      return world.signals.some((signal) => signal.lotId === lot.lotId && signal.status === 'SUSPECTED');
    })
    .sort((a, b) => a.lotId.localeCompare(b.lotId));
  if (wanted && selected.length === 0) return { ok: true, lots: [], message: 'No lot matches that id.' };
  const raw: LotStatusLot[] = [];
  for (const lot of selected) {
    const signal = world.signals.find((item) => item.lotId === lot.lotId);
    if (!signal) continue;
    raw.push(await oneLot(deps, world, lot, signal));
  }
  const lots: Array<SpokenLot | LotStatusPartial> = [];
  for (const lot of raw) {
    if (isPartial(lot)) {
      lots.push(lot);
      continue;
    }
    const facts = await investigationWords(deps, lot.lotId);
    const spoken: SpokenLot = {
      ...lot,
      status: signalWords(lot.status),
      proposalStatus: planColumnLabel(lot.proposalStatus, facts?.applied ?? false),
    };
    if (facts) {
      spoken.containment = facts.containment;
      if (facts.safetyDecision) spoken.safetyDecision = facts.safetyDecision;
    }
    lots.push(spoken);
  }
  return { ok: true, lots, message: messageFor(raw) };
}

function signalWords(status: string): string {
  if (status === 'INSUFFICIENT_DATA') return 'insufficient data';
  return status.replaceAll('_', ' ').toLowerCase();
}

function containmentFacts(hold: Containment | undefined): HoldWords {
  if (!hold || hold.status === 'NONE') return { status: 'No hold' };
  const facts: HoldWords = { status: containmentLabel(hold.status), setAt: hold.setAt };
  if (hold.note) facts.note = hold.note;
  return facts;
}

function safetyFacts(decision: SafetyDecision | undefined): SafetyWords {
  if (!decision || decision.status === 'NOT_ASSESSED') return { status: 'Not assessed' };
  return { status: safetyLabel(decision.status), setAt: decision.setAt };
}

/** The safety read is visible only to people who can open the safety assessment (or the investigation when there is none). */
export async function canSeeSafety(deps: AppDeps, investigation: { safetyIssueId?: string; investigationIssueId?: string }): Promise<boolean> {
  const issueId = investigation.safetyIssueId ?? investigation.investigationIssueId;
  return !issueId || deps.canSeeIssue(issueId);
}

async function investigationWords(
  deps: AppDeps,
  lotId: string,
): Promise<{ containment: HoldWords; safetyDecision?: SafetyWords; applied: boolean } | undefined> {
  const investigationId = await deps.getOpenInvestigationId(lotId);
  const stored = investigationId ? await deps.getInvestigation(investigationId) : undefined;
  const investigation = stored && stored.status === 'OPEN' ? stored : undefined;
  if (!investigation) return undefined;
  return {
    applied: appliedGuidance(investigation),
    containment: containmentFacts(investigation.containment),
    ...(await canSeeSafety(deps, investigation) ? { safetyDecision: safetyFacts(investigation.safetyDecision) } : {}),
  };
}

function containmentLabel(status: ContainmentStatus | undefined): string {
  if (status === 'QUARANTINE') return 'Quarantine';
  if (status === 'INSPECT_BEFORE_USE') return 'Inspect before use';
  if (status === 'CONTAINED') return 'Contained';
  return 'No hold';
}

function safetyLabel(status: SafetyDecisionStatus | undefined): string {
  if (status === 'NOT_SAFETY') return 'Not a safety issue';
  if (status === 'POSSIBLE_REPORTABLE') return 'Possible reportable hazard';
  return 'Not assessed';
}

/** Pending proposal, applied guidance with nothing left pending, or nothing to approve. */
export function planColumnLabel(
  status: LotStatusFull['proposalStatus'],
  appliedGuidance: boolean,
): string {
  if (status === 'PENDING') return 'Awaiting approval';
  if (status === 'APPROVED_IN_PROGRESS') return 'Posting';
  if (status === 'NONE' && appliedGuidance) return 'Applied';
  return 'Nothing to approve';
}

function appliedGuidance(investigation: { guidance: Record<string, { state: string } | undefined> } | undefined): boolean {
  if (!investigation) return false;
  return Object.values(investigation.guidance).some((record) => record?.state === 'ACTIVE');
}

function pageRank(row: LotsPageRow): number {
  return !isPartial(row) && row.status === 'SUSPECTED' ? 0 : 1;
}

async function pageDecoration(
  deps: AppDeps,
  lotId: string,
  row: LotStatusFull,
): Promise<Pick<LotsPageFull, 'containment' | 'safety' | 'plan' | 'investigationRestricted' | 'canPack'>> {
  const investigationId = await deps.getOpenInvestigationId(lotId);
  const stored = investigationId ? await deps.getInvestigation(investigationId) : undefined;
  const investigation = stored && stored.status === 'OPEN' ? stored : undefined;
  const issueId = investigation?.investigationIssueId;
  const restricted = !!issueId && !(await deps.canSeeIssue(issueId));
  return {
    containment: containmentLabel(investigation?.containment?.status),
    safety: investigation && !(await canSeeSafety(deps, investigation)) ? 'Restricted' : safetyLabel(investigation?.safetyDecision?.status),
    plan: planColumnLabel(row.proposalStatus, appliedGuidance(investigation)),
    investigationRestricted: restricted,
    canPack: row.status === 'SUSPECTED' && !!issueId && !restricted,
  };
}

/** Every current lot, suspected first. Counts and links use the same visibility check as the issue panel. */
export async function lotsOverview(deps: AppDeps): Promise<LotsPageResult> {
  const world = await loadWorld(deps, deps.nowMs());
  if (!world) return { ok: true, lots: [] };
  const lots: LotsPageRow[] = [];
  for (const lot of world.lots) {
    const signal = world.signals.find((item) => item.lotId === lot.lotId);
    if (!signal) continue;
    const row = await oneLot(deps, world, lot, signal, true);
    if (isPartial(row)) {
      lots.push(row);
      continue;
    }
    lots.push({
      ...row,
      partial: false,
      ...(await pageDecoration(deps, lot.lotId, row)),
    });
  }
  lots.sort((a, b) => pageRank(a) - pageRank(b) || a.lotId.localeCompare(b.lotId));
  return { ok: true, lots };
}
