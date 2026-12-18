import {
  agentSharedSentence,
  certifyHold,
  type Investigation,
  escapeIssueCount,
  EVIDENCE_LABEL,
  formatGrouped,
  normalizeSerial,
  presentHold,
  type Containment,
  type ContainmentStatus,
  type Lot,
  type Proposal,
  type SafetyDecision,
  type SafetyDecisionStatus,
  type SignalCalculation,
} from '../core/index';
import type { AppDeps } from './deps';
import { issueIdsInLot, loadWorld, lotIdForIssue, planPair, seesEveryUnitIssue, type World } from './recompute';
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

/** One suspected shared part batch on the lots page. Lot ids are omitted when any member is partly hidden. */
export type SharedBatchRow = {
  componentLot: string;
  supplier: string;
  lotIds: string[];
  countsOnly: boolean;
  n: number;
  expectedCount: number;
  multiplier: number;
  atRiskLotIds: string[];
};

export type LotsPageResult = {
  ok: true;
  lots: LotsPageRow[];
  sharedBatches: SharedBatchRow[];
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

/** A serial or request key resolves only through a ticket the caller can open, so a hidden request reveals nothing. */
async function lotByToken(deps: AppDeps, world: World, token: string): Promise<Lot | undefined> {
  const direct = world.lots.find((lot) => lot.lotId === token);
  if (direct) return direct;
  const serial = normalizeSerial(token);
  const key = token.toLowerCase();
  for (const unit of serial ? world.units.filter((item) => item.serial === serial && item.lot.status === 'RESOLVED') : []) {
    const resolution = unit.lot;
    if (resolution.status !== 'RESOLVED') continue;
    if (await anyVisible(deps, unit.issueIds)) return world.lots.find((lot) => lot.lotId === resolution.lotId);
  }
  const ticket = world.tickets.find((record) => record.ticket.key.toLowerCase() === key);
  if (!ticket || !(await deps.canSeeIssue(ticket.ticket.issueId))) return undefined;
  const id = lotIdForIssue(world, ticket.ticket.issueId);
  return id ? world.lots.find((lot) => lot.lotId === id) : undefined;
}

async function anyVisible(deps: AppDeps, issueIds: readonly string[]): Promise<boolean> {
  for (const id of issueIds) if (await deps.canSeeIssue(id)) return true;
  return false;
}

async function resolveQueriedLot(deps: AppDeps, world: World, lotId: string, serial: string, issueKey: string): Promise<Lot | undefined> {
  for (const token of [lotId, serial, issueKey]) {
    if (!token) continue;
    const found = await lotByToken(deps, world, token);
    if (found) return found;
  }
  return undefined;
}

async function speakLots(deps: AppDeps, world: World, selected: Lot[]): Promise<LotStatusResult> {
  const ordered = selected.slice().sort((a, b) => a.lotId.localeCompare(b.lotId));
  const raw: LotStatusLot[] = [];
  for (const lot of ordered) {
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
  const shared = await sharedSentences(deps, world, ordered);
  const escapes = await cutInSentences(deps, world, ordered);
  const holds = await holdHeadlines(deps, world, ordered);
  const message = [messageFor(raw), ...shared, ...escapes, ...holds].filter((line) => line.length > 0).join(' ');
  return { ok: true, lots, message };
}

/** One certificate headline per open investigation. Counts only when a member lot is hidden. */
async function holdHeadlines(deps: AppDeps, world: World, lots: readonly Lot[]): Promise<string[]> {
  const lines: string[] = [];
  const seen = new Set<string>();
  for (const lot of lots) {
    const investigationId = await deps.getOpenInvestigationId(lot.lotId);
    const stored = investigationId ? await deps.getInvestigation(investigationId) : undefined;
    if (!stored || stored.status !== 'OPEN' || seen.has(stored.investigationId)) continue;
    seen.add(stored.investigationId);
    const ranges = stored.containment?.ranges ?? [];
    const certificate = certifyHold({
      lots: world.lots,
      units: world.units,
      componentSignals: world.componentSignals,
      investigation: stored,
      ranges,
    });
    let countsOnly = false;
    for (const row of certificate.required) {
      if (!(await seesEveryUnitIssue(deps, world, row.lotId))) {
        countsOnly = true;
        break;
      }
    }
    lines.push(presentHold(certificate, ranges, countsOnly).headline);
  }
  return lines;
}

async function cutInSentences(deps: AppDeps, world: World, lots: readonly Lot[]): Promise<string[]> {
  const lines: string[] = [];
  for (const lot of lots) {
    const investigationId = await deps.getOpenInvestigationId(lot.lotId);
    const stored = investigationId ? await deps.getInvestigation(investigationId) : undefined;
    const fromSerial = stored && stored.status === 'OPEN' ? stored.cutIn?.fromSerial : undefined;
    if (!fromSerial) continue;
    const count = escapeIssueCount(world.units, lot.lotId, fromSerial);
    const reports = count === 1 ? '1 report' : `${count} reports`;
    const tail = `${reports} from units built after the fix.`;
    const full = await seesEveryUnitIssue(deps, world, lot.lotId);
    lines.push(full ? `Fix cut-in at serial ${fromSerial}. ${tail}` : tail);
  }
  return lines;
}

/** One sentence per suspected group that contains a listed lot. */
async function sharedSentences(deps: AppDeps, world: World, lots: readonly Lot[]): Promise<string[]> {
  const lines: string[] = [];
  const seen = new Set<string>();
  for (const lot of lots) {
    const group = world.componentSignals.find(
      (item) => item.status === 'SUSPECTED' && item.lotIds.includes(lot.lotId),
    );
    if (!group) continue;
    const id = group.lotIds.join('\0');
    if (seen.has(id)) continue;
    seen.add(id);
    lines.push(agentSharedSentence(group, await groupCountsOnly(deps, world, group.lotIds)));
  }
  return lines;
}

async function groupCountsOnly(deps: AppDeps, world: World, lotIds: readonly string[]): Promise<boolean> {
  for (const memberId of lotIds) {
    if (!(await seesEveryUnitIssue(deps, world, memberId))) return true;
  }
  return false;
}

async function sharedBatchRows(deps: AppDeps, world: World): Promise<SharedBatchRow[]> {
  const rows: SharedBatchRow[] = [];
  for (const group of world.componentSignals) {
    if (group.status !== 'SUSPECTED' || group.expectedCount === null || group.multiplier === null) continue;
    const countsOnly = await groupCountsOnly(deps, world, group.lotIds);
    rows.push({
      componentLot: group.componentLot,
      supplier: group.supplier,
      lotIds: countsOnly ? [] : group.lotIds,
      countsOnly,
      n: group.n,
      expectedCount: group.expectedCount,
      multiplier: group.multiplier,
      atRiskLotIds: countsOnly ? [] : group.atRiskLotIds,
    });
  }
  return rows;
}

export async function lotStatus(
  input: { lotId?: string; serial?: string; issueKey?: string },
  deps: AppDeps,
): Promise<LotStatusResult> {
  const lotId = input.lotId?.trim() ?? '';
  const serial = input.serial?.trim() ?? '';
  const issueKey = input.issueKey?.trim() ?? '';
  const token = lotId || serial || issueKey;
  const world = await loadWorld(deps, deps.nowMs());
  if (!token) {
    if (!world) return { ok: true, lots: [], message: 'No suspected lots.' };
    const suspected = world.lots.filter((lot) =>
      world.signals.some((signal) => signal.lotId === lot.lotId && signal.status === 'SUSPECTED'),
    );
    return speakLots(deps, world, suspected);
  }
  if (!world) return { ok: true, lots: [], message: `No lot matches ${token}.` };
  const lot = await resolveQueriedLot(deps, world, lotId, serial, issueKey);
  if (!lot) return { ok: true, lots: [], message: `No lot matches ${token}.` };
  return speakLots(deps, world, [lot]);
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

/** A lot with no investigation of its own that shares a failing part batch: say whether the suspect lot's hold covers it. */
async function sharedHoldLabel(deps: AppDeps, world: World, lotId: string): Promise<string | undefined> {
  const group = world.componentSignals.find((item) => item.status === 'SUSPECTED' && item.atRiskLotIds.includes(lotId));
  if (!group) return undefined;
  for (const memberId of group.lotIds) {
    if (memberId === lotId) continue;
    const id = await deps.getOpenInvestigationId(memberId);
    const other = id ? await deps.getInvestigation(id) : undefined;
    if (!other || other.status !== 'OPEN' || !other.investigationIssueKey) continue;
    if (!other.investigationIssueId || !(await deps.canSeeIssue(other.investigationIssueId))) return undefined;
    const key = other.investigationIssueKey;
    const status = other.containment?.status;
    const ranges = (other.containment?.ranges ?? []).filter((range) => range.lotId === lotId);
    if (status && status !== 'NONE' && ranges.some((range) => !range.fromSerial && !range.toSerial)) return `${containmentLabel(status)} via ${key}`;
    if (status && status !== 'NONE' && ranges.length > 0) return `Partly held via ${key}`;
    return `Needed for ${key}, not held`;
  }
  return undefined;
}

/** The hold check in a few words, for the lots page. */
function holdCheckSuffix(world: World, investigation: Investigation | undefined): string {
  if (!investigation) return '';
  const certificate = certifyHold({
    lots: world.lots,
    units: world.units,
    componentSignals: world.componentSignals,
    investigation,
    ranges: investigation.containment?.ranges ?? [],
  });
  if (certificate.gaps.length > 0) return ` · ${certificate.gaps.length} ${certificate.gaps.length === 1 ? 'gap' : 'gaps'}`;
  if (!investigation.containment || investigation.containment.status === 'NONE') return '';
  return certificate.minimal ? ' · certified' : ' · over-held';
}

async function pageDecoration(
  deps: AppDeps,
  world: World,
  lotId: string,
  row: LotStatusFull,
): Promise<Pick<LotsPageFull, 'containment' | 'safety' | 'plan' | 'investigationRestricted' | 'canPack'>> {
  const investigationId = await deps.getOpenInvestigationId(lotId);
  const stored = investigationId ? await deps.getInvestigation(investigationId) : undefined;
  const investigation = stored && stored.status === 'OPEN' ? stored : undefined;
  const issueId = investigation?.investigationIssueId;
  const restricted = !!issueId && !(await deps.canSeeIssue(issueId));
  return {
    containment: (!investigation && (await sharedHoldLabel(deps, world, lotId))) || `${containmentLabel(investigation?.containment?.status)}${holdCheckSuffix(world, investigation)}`,
    safety: investigation && !(await canSeeSafety(deps, investigation)) ? 'Restricted' : safetyLabel(investigation?.safetyDecision?.status),
    plan: planColumnLabel(row.proposalStatus, appliedGuidance(investigation)),
    investigationRestricted: restricted,
    canPack: row.status === 'SUSPECTED' && !!issueId && !restricted,
  };
}

/** Every current lot, suspected first. Counts and links use the same visibility check as the issue panel. */
export async function lotsOverview(deps: AppDeps): Promise<LotsPageResult> {
  const world = await loadWorld(deps, deps.nowMs());
  if (!world) return { ok: true, lots: [], sharedBatches: [] };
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
      ...(await pageDecoration(deps, world, lot.lotId, row)),
    });
  }
  lots.sort((a, b) => pageRank(a) - pageRank(b) || a.lotId.localeCompare(b.lotId));
  return { ok: true, lots, sharedBatches: await sharedBatchRows(deps, world) };
}
