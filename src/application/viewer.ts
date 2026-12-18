import { canSeeSafety } from './lot-status';
import {
  buildUnits,
  decideUnit,
  certifyHold,
  panelSharedSentence,
  presentHold,
  escapeIssueCount,
  routingDecision,
  type HoldRange,
  type HoldView,
  diffProposals,
  ticketEvidence,
  type ActionLine,
  type ContainmentStatus,
  type EvidenceItem,
  type EvidenceKey,
  EVIDENCE_LABEL,
  type EvidenceValue,
  type GuidanceView,
  type Investigation,
  type Lot,
  type OutcomeKind,
  type PlanResult,
  type PlannedAction,
  precedentCopy,
  precedentKind,
  recallPrecedent,
  type Policy,
  type Proposal,
  type PrecedentCopy,
  type ReasonCode,
  type SafetyDecisionStatus,
  type Unit,
  type UnresolvedTicket,
  type UnitState,
} from '../core/index';
import type { TicketRecord } from './ingest-ticket';
import cpscRecalls from '../data/cpsc-recalls.json';
import type { AppDeps } from './deps';
import {
  issueIdsInLot,
  loadWorld,
  planPair,
  recompute,
  seesEveryUnitIssue,
  siblingLots,
  type InvestigationView,
  type World,
} from './recompute';

const RECOMPUTE_BUDGET_MS = 15_000; // resolver cap is 25 s

export type EvidenceRow = {
  key: EvidenceKey;
  status: string;
  value?: EvidenceValue;
  source: string;
};

export type PartialUnit = {
  serial: string;
  state: UnitState;
  missingKeys: EvidenceKey[];
  reasonCodes?: ReasonCode[];
};

export type PanelUnit = {
  serial: string;
  ticketKeys: string[];
  canonicalIssueId: string;
  state: UnitState;
  reasonCodes: ReasonCode[];
  missingKeys: EvidenceKey[];
  /** Evidence key the confirm form opens on. First missing key, or installer certified when none are missing. */
  confirmKey: EvidenceKey;
  exclusionLabel?: string;
  guidance?: GuidanceView;
  outcome?: OutcomeKind;
  /** Guidance is active and the caller can see every unit issue in the lot. */
  canRecordOutcome: boolean;
  evidence: EvidenceRow[];
};

export type ActionPreview = {
  actionId: string;
  kind: PlannedAction['kind'];
  serial: string | null;
  targetTicketKey: string | null;
  visibility: PlannedAction['visibility'];
  summary: string | null;
  body: string;
  /** Sentence for the panel. Never a raw action kind. */
  sentence: string;
};

export type EstimateFocus = 'proposed' | 'applied' | 'underReview' | 'realised';

export type PanelCutIn = {
  fromSerial: string;
  effectiveAt?: string;
  note?: string;
  setAt: string;
  /** Role words, never an account id. */
  setByLabel?: string;
};

export type PanelContainment = {
  status: ContainmentStatus;
  note?: string;
  setAt?: string;
  /** Role words, never an account id. */
  setByLabel?: string;
  newReports: number;
  canSet: boolean;
  /** Present once a fix cut-in is recorded, including zero. */
  escapeReports?: number;
  cutIn?: PanelCutIn;
  /** What the hold covers, and what it still leaves out. */
  certificate?: HoldView;
  /** Lots the hold editor can name. Suspect lots come first. */
  lotChoices?: { lotId: string; label: string }[];
  /** Stored ranges, omitted when a member lot is hidden. */
  ranges?: HoldRange[];
};

export type PanelShared = {
  sentence: string;
  atRisk: boolean;
  countsOnly: boolean;
  links: { key: string }[];
  /** Whether this lot sits inside the suspect lot's hold. Set only for a lot that is not suspicious on its own. */
  holdLine?: string;
};

export type PanelSafety = {
  status: SafetyDecisionStatus;
  setAt?: string;
  /** Role words, never an account id. */
  setByLabel?: string;
  daysAfterFirstReport?: number;
  canSet: boolean;
  /** Public recall comparison. Absent when this product has no precedent category. */
  precedent?: PrecedentCopy;
};

export type PanelView =
  | {
      partial: true;
      visibleCount: number;
      totalCount: number;
      units: PartialUnit[];
      canApprove: false;
      supplier?: string;
      componentLot?: string;
      sharedPart?: PanelShared;
      /** Counts only. The cut-in serial stays off a partial view. */
      escapeReports?: number;
      /** Present when the lot is on hold or marked contained. Count only; no ticket keys. */
      containment?: {
        status: 'QUARANTINE' | 'INSPECT_BEFORE_USE' | 'CONTAINED';
        note?: string;
        setAt: string;
        /** Role words, never an account id. */
        setByLabel?: string;
        newReports: number;
      };
    }
  | {
      partial: false;
      state: 'NO_SIGNAL';
      signal: {
        lotId: string;
        status: string;
        n: number;
        shippedUnits: number;
        expectedCount: number | null;
        multiplier: number | null;
        thresholdUnits: 3;
        thresholdMultiplier: 3;
      } | null;
      unit: { serial: string; state: UnitState; missingKeys: EvidenceKey[]; ticketKeys: string[] } | null;
      sharedPart?: PanelShared;
    }
  | {
      partial: false;
      state: 'INVESTIGATION';
      busy: boolean;
      investigationId: string;
      investigationKey: string;
      safetyReviewKey: string;
      policyTitle: string;
      policyRevision: string;
      /** Empty when the lot has no policy. */
      reviewDueAt: string;
      /** True when reviewDueAt is at or before now. Eligible units then need a policy review. */
      policyOverdue: boolean;
      /** One sentence: plan state and the single estimate that matches that state. */
      headline: string;
      /** Which money figure the headline used, so the panel can tuck the others under Details. */
      headlineEstimate: EstimateFocus;
      lastCheckedAt: string;
      signal: {
        status: string;
        n: number;
        shippedUnits: number;
        expectedCount: number | null;
        multiplier: number | null;
        firstReportAt?: string;
        thresholdCrossedAt?: string;
        countRuleKey: string;
        requests: number;
        lotId: string;
        product: string;
        windowDays: number;
      };
      siblings: { lotId: string; n: number; shipped: number; multiplier: number | null; status: string }[];
      counts: { eligible: number; excluded: number; needsEvidence: number; notCovered: number; units: number; requests: number };
      units: PanelUnit[];
      unresolvedCount: number;
      unresolvedKeys: string[];
      plan: { remedy: ActionPreview[] };
      underReview: PlanResult['underReview'];
      money: PlanResult['money'];
      pricing: { replacementCents: number; kitCents: number; perUnitCents: number };
      proposal: { proposalId: string | null; status: 'PENDING' | 'APPROVED_IN_PROGRESS' | 'NONE'; createdAt: string | null; expiresAt: string | null };
      canApprove: boolean;
      canContinue: boolean;
      reconcile: number;
      blocked: number;
      changes: { added: string[]; removed: string[]; estimateDeltaCents: number } | null;
      supplier?: string;
      componentLot?: string;
      containment: PanelContainment;
      safety?: PanelSafety;
      sharedPart?: PanelShared;
      /** The single most important thing the viewer can do now. */
      nextStep: string;
      /** Where the open request stands. */
      thisRequest?: string;
    };

function ticketKey(world: World, issueId: string | undefined): string | null {
  if (!issueId) return null;
  const record = world.tickets.find((item) => item.ticket.issueId === issueId);
  return record ? record.ticket.key : null;
}

function evidenceRows(unit: Unit, tickets: readonly TicketRecord[], extra: readonly EvidenceItem[]): EvidenceRow[] {
  const issueIds = new Set(unit.issueIds);
  const items = [
    ...tickets.filter((record) => issueIds.has(record.ticket.issueId)).flatMap((record) => ticketEvidence(record.ticket)),
    ...extra.filter((item) => issueIds.has(item.issueId)),
  ];
  return unit.effectiveEvidence.map((effect) => {
    const sources = [...new Set(items.filter((item) => effect.evidenceIds.includes(item.evidenceId)).map((item) => item.source))];
    const row: EvidenceRow = { key: effect.key, status: effect.status, source: sources.join(',') };
    if (effect.value !== undefined) row.value = effect.value;
    return row;
  });
}

function partialUnits(world: World, lotId: string, visible: Set<string>, investigation: Investigation): PartialUnit[] {
  const tickets = world.tickets.filter((record) => visible.has(record.ticket.issueId));
  const extra = world.extra.filter((item) => visible.has(item.issueId));
  const built = buildUnits(tickets.map((record) => record.ticket), extra, world.lots, world.installationId);
  const lot = world.lots.find((item) => item.lotId === lotId);
  const policy = lot ? world.policies.get(lot.componentFamily) : undefined;
  const rows: PartialUnit[] = [];
  for (const unit of built.units) {
    if (unit.lot.status !== 'RESOLVED' || unit.lot.lotId !== lotId) continue;
    const decision = routingDecision(unit, decideUnit(unit, lot, policy, world.nowIso), investigation);
    rows.push({
      serial: unit.serial,
      state: decision.state,
      missingKeys: decision.missingKeys,
      reasonCodes: decision.reasonCodes,
    });
  }
  rows.sort((a, b) => a.serial.localeCompare(b.serial));
  return rows;
}

async function visibleKey(deps: AppDeps, issueId: string | undefined, issueKey: string | undefined): Promise<string> {
  if (!issueId) return '';
  const allowed = await deps.canSeeIssue(issueId);
  if (!allowed || !issueKey) return 'restricted';
  return issueKey;
}

const ESTIMATE_LABEL: Record<EstimateFocus, string> = {
  proposed: 'proposed estimate',
  applied: 'applied estimate',
  underReview: 'under review estimate',
  realised: 'realised estimate',
};

/** Whole dollars when the cents are exact, otherwise two decimal places. */
export function formatMoney(cents: number): string {
  const amount = Number(cents);
  if (!Number.isFinite(amount)) return '$0';
  const sign = amount < 0 ? '-' : '';
  const dollars = Math.abs(amount) / 100;
  const whole = Math.round(dollars);
  const text = Math.abs(dollars - whole) < 0.001
    ? whole.toLocaleString('en-US')
    : dollars.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return `${sign}$${text}`;
}

/**
 * The figure that matches the plan state.
 * Waiting or still posting: the proposed estimate. If nothing is proposed, the under review estimate.
 * If execution is in progress and neither of those is left, the applied estimate.
 * Nothing left to route: under review, then realised, then applied.
 */
export function featuredEstimate(
  status: 'PENDING' | 'APPROVED_IN_PROGRESS' | 'NONE',
  money: { proposedCents: number; appliedCents: number; underReviewCents: number; confirmedCents: number },
): { state: string; estimate: EstimateFocus; cents: number } {
  if (status === 'PENDING' || status === 'APPROVED_IN_PROGRESS') {
    const state = status === 'PENDING' ? 'Awaiting approval' : 'Approved and execution is in progress';
    if (money.proposedCents > 0) return { state, estimate: 'proposed', cents: money.proposedCents };
    if (money.underReviewCents > 0) return { state, estimate: 'underReview', cents: money.underReviewCents };
    if (status === 'APPROVED_IN_PROGRESS' && money.appliedCents > 0) {
      return { state, estimate: 'applied', cents: money.appliedCents };
    }
    return { state, estimate: 'proposed', cents: money.proposedCents };
  }
  if (money.underReviewCents > 0) {
    return { state: 'Nothing waiting for approval', estimate: 'underReview', cents: money.underReviewCents };
  }
  if (money.confirmedCents > 0) {
    return { state: 'Nothing waiting for approval', estimate: 'realised', cents: money.confirmedCents };
  }
  return { state: 'Nothing waiting for approval', estimate: 'applied', cents: money.appliedCents };
}

export function planHeadline(
  status: 'PENDING' | 'APPROVED_IN_PROGRESS' | 'NONE',
  money: { proposedCents: number; appliedCents: number; underReviewCents: number; confirmedCents: number },
): { text: string; estimate: EstimateFocus } {
  const featured = featuredEstimate(status, money);
  return {
    text: `${featured.state}, ${ESTIMATE_LABEL[featured.estimate]} ${formatMoney(featured.cents)}.`,
    estimate: featured.estimate,
  };
}

/** Same boundary as decideUnit: due at or before now forces a policy review. */
export function policyIsOverdue(reviewDueAt: string | undefined, nowIso: string): boolean {
  if (!reviewDueAt) return false;
  const due = Date.parse(reviewDueAt);
  const at = Date.parse(nowIso);
  return Number.isFinite(due) && Number.isFinite(at) && due <= at;
}

/** Confirm opens on the first missing key. Installer certified is the fallback when nothing is missing. */
export function firstEvidenceKey(missing: readonly EvidenceKey[]): EvidenceKey {
  return missing[0] ?? 'INSTALLER_CERTIFIED';
}

/** Roles for an account. Empty when the account is not a named policy role. Never returns the id. */
export function actorLabel(
  policy: Pick<Policy, 'approverAccountId' | 'investigationOwnerAccountId' | 'safetyReviewerAccountId'> | undefined,
  accountId: string | undefined,
): string {
  if (!policy || !accountId) return '';
  const roles: string[] = [];
  if (accountId === policy.approverAccountId) roles.push('approver');
  if (accountId === policy.investigationOwnerAccountId) roles.push('investigation owner');
  if (accountId === policy.safetyReviewerAccountId) roles.push('safety reviewer');
  if (roles.length === 0) return '';
  if (roles.length === 1) return roles[0] ?? '';
  if (roles.length === 2) return `${roles[0]} and ${roles[1]}`;
  return `${roles[0]}, ${roles[1]}, and ${roles[2]}`;
}

export function draftPanelMessage(existing: boolean): string {
  return existing ? 'Draft already posted' : 'Draft posted as an internal comment.';
}

export function actionSentence(action: {
  kind: PlannedAction['kind'];
  serial: string | null;
  targetTicketKey: string | null;
  visibility: PlannedAction['visibility'];
}): string {
  const where = action.visibility === 'INTERNAL' ? 'internal' : 'restricted project';
  const onKey = action.targetTicketKey;
  const serial = action.serial || 'the unit';
  if (action.kind === 'ROUTE_UNIT') {
    return onKey ? `Post a routing note on ${onKey} (${where})` : `Post a routing note for ${serial} (${where})`;
  }
  if (action.kind === 'WITHDRAW_GUIDANCE') {
    return onKey ? `Withdraw the routing note on ${onKey}` : `Withdraw the routing note for ${serial}`;
  }
  if (action.kind === 'CREATE_REVIEW_TASK') return `Open a review task for ${serial} (${where})`;
  if (action.kind === 'LINK_REQUEST') return onKey ? `Link ${onKey} to the investigation` : 'Link the request to the investigation';
  if (action.kind === 'CREATE_INVESTIGATION') return 'Open the investigation';
  if (action.kind === 'CREATE_SAFETY_REVIEW') return 'Open the safety assessment';
  if (action.kind === 'LINK_SAFETY_REVIEW') return 'Link the safety assessment to the investigation';
  if (action.kind === 'CHASE_EVIDENCE') return onKey ? `Draft an evidence request on ${onKey}` : `Draft an evidence request for ${serial}`;
  if (action.kind === 'NOTIFY_APPROVER') return 'Tell the approver a plan is waiting';
  return onKey ? `Update ${onKey} (${where})` : `Update ${serial} (${where})`;
}

export function proposalStatus(
  proposal: Proposal | undefined,
  approved: boolean,
  evidenceMatches: boolean,
  runnable: number,
  remedy: number,
): 'PENDING' | 'APPROVED_IN_PROGRESS' | 'NONE' {
  // A plan with nothing left to route has nothing to approve, whatever was approved before.
  if (!proposal || remedy === 0) return 'NONE';
  if (!approved) return 'PENDING';
  if (evidenceMatches && runnable > 0) return 'APPROVED_IN_PROGRESS';
  if (evidenceMatches && runnable === 0) return 'NONE';
  return 'PENDING';
}

/** Suspected shared part batch for this lot. Counts only when any member lot is partly hidden. */
async function sharedPartFor(
  deps: AppDeps,
  world: World,
  lotId: string | undefined,
): Promise<{ sharedPart: PanelShared } | Record<string, never>> {
  if (!lotId) return {};
  const group = world.componentSignals.find(
    (item) => item.status === 'SUSPECTED' && item.lotIds.includes(lotId),
  );
  if (!group) return {};
  let countsOnly = false;
  for (const memberId of group.lotIds) {
    if (!(await seesEveryUnitIssue(deps, world, memberId))) {
      countsOnly = true;
      break;
    }
  }
  const links: { key: string }[] = [];
  const atRisk = group.atRiskLotIds.includes(lotId);
  let holdLine = '';
  if (!countsOnly) {
    for (const memberId of group.lotIds) {
      if (memberId === lotId) continue;
      const investigationId = await deps.getOpenInvestigationId(memberId);
      const stored = investigationId ? await deps.getInvestigation(investigationId) : undefined;
      if (!stored || stored.status !== 'OPEN') continue;
      const key = stored.investigationIssueKey;
      const id = stored.investigationIssueId;
      if (!key || !id) continue;
      if (!(await deps.canSeeIssue(id))) continue;
      links.push({ key });
      if (atRisk && !holdLine) holdLine = sharedHoldLine(stored.containment, lotId, key);
    }
  }
  return {
    sharedPart: {
      sentence: panelSharedSentence(group, lotId, countsOnly),
      atRisk,
      countsOnly,
      links,
      ...(holdLine ? { holdLine } : {}),
    },
  };
}

/** For a lot that only shares the part batch: is it inside the suspect lot's hold? */
export function sharedHoldLine(
  containment: Pick<NonNullable<Investigation['containment']>, 'status' | 'ranges'> | undefined,
  lotId: string,
  investigationKey: string,
): string {
  const status = containment?.status ?? 'NONE';
  const label = status === 'QUARANTINE' ? 'quarantine' : status === 'INSPECT_BEFORE_USE' ? 'inspect-before-use' : status === 'CONTAINED' ? 'containment' : '';
  const ranges = (containment?.ranges ?? []).filter((range) => range.lotId === lotId);
  if (label && ranges.some((range) => !range.fromSerial && !range.toSerial)) {
    return `Held: this whole lot is in the ${label} hold on ${investigationKey}.`;
  }
  if (label && ranges.length > 0) {
    const spans = ranges.map((range) => `${range.fromSerial} to ${range.toSerial}`).join(', ');
    return `Partly held: only ${spans} of this lot are in the ${label} hold on ${investigationKey}.`;
  }
  return `Not held: ${investigationKey} needs this lot in its hold, and it is not held yet. Check before shipping a replacement from this lot.`;
}

export async function panelView(issueId: string, accountId: string, deps: AppDeps): Promise<PanelView> {
  const nowMs = deps.nowMs();
  const snapshot = await recompute(deps, { nowMs, runAutomatic: true, deadlineMs: nowMs + RECOMPUTE_BUDGET_MS });
  const world = await loadWorld(deps, nowMs);
  if (!world) return { partial: false, state: 'NO_SIGNAL', signal: null, unit: null };

  const owned = world.units.find((unit) => unit.issueIds.includes(issueId));
  const unresolved = world.unresolved.find((item) => item.issueId === issueId);
  const lotId = owned && owned.lot.status === 'RESOLVED' ? owned.lot.lotId : unresolved?.lotId;
  const lot = lotId ? world.lots.find((item) => item.lotId === lotId) : undefined;
  const signal = lotId ? world.signals.find((item) => item.lotId === lotId) : undefined;

  const view = lotId
    ? snapshot.investigations.find((item) => item.investigation.lotId === lotId && item.investigation.status === 'OPEN')
    : undefined;

  if (!view || !lot || !signal || !lotId) {
    return emptyView(deps, world, lot, signal, owned, issueId);
  }

  const all = issueIdsInLot(world, lotId, true);
  const visible = await deps.visibleIssueIds(all);
  const visibleCount = all.filter((id) => visible.has(id)).length;
  const fullView = all.length === visibleCount && all.every((id) => visible.has(id));
  if (!fullView) {
    const policy = world.policies.get(lot.componentFamily);
    const hold = holdBanner(world, lotId, view.investigation, policy);
    return {
      partial: true,
      visibleCount,
      totalCount: all.length,
      units: partialUnits(world, lotId, visible, view.investigation),
      canApprove: false,
      ...(lot.supplier ? { supplier: lot.supplier } : {}),
      ...(lot.componentLot ? { componentLot: lot.componentLot } : {}),
      ...(hold ? { containment: hold } : {}),
      ...(await sharedPartFor(deps, world, lotId)),
      ...escapeReportsOf(world, lotId, view.investigation),
    };
  }

  const full = await fullViewOf(deps, world, view, lot, signal, accountId);
  if (full.partial || full.state !== 'INVESTIGATION') return full;
  const thisRequest = thisRequestLine(full.units, owned, unresolved);
  return thisRequest ? { ...full, thisRequest } : full;
}

const STATE_WORDS: Record<string, string> = {
  ELIGIBLE: 'eligible for the field repair kit',
  EXCLUDED: 'excluded from the field repair',
  NEEDS_EVIDENCE: 'waiting for evidence',
  NOT_COVERED: 'not covered by the policy',
};

/** Where the open request stands, in one sentence. Empty when nothing useful can be said. */
export function thisRequestLine(
  units: readonly (Pick<PanelUnit, 'serial' | 'state' | 'canonicalIssueId'> & { missingKeys?: readonly EvidenceKey[] })[],
  owned: Pick<Unit, 'unitId' | 'serial' | 'issueIds'> | undefined,
  unresolved: Pick<UnresolvedTicket, 'reason'> | undefined,
): string {
  if (unresolved?.reason === 'SERIAL_MISSING') return 'This request has no serial yet, so it does not count toward the lot. Add the serial in BS Serial.';
  if (unresolved?.reason === 'LOT_CONFLICT') return 'The serial and batch on this request point to different lots, so it does not count yet. Check both fields.';
  if (unresolved?.reason === 'LOT_UNKNOWN') return 'This request\'s serial matches no loaded lot, so it does not count yet.';
  if (!owned) return '';
  const row = units.find((unit) => unit.serial === owned.serial);
  const missing = row?.state === 'NEEDS_EVIDENCE' && row.missingKeys?.length
    ? ` (missing: ${row.missingKeys.map((key) => EVIDENCE_LABEL[key]).join(', ')})`
    : '';
  const words = row ? STATE_WORDS[row.state] && `${STATE_WORDS[row.state]}${missing}` : undefined;
  const dup = owned.issueIds.length > 1 ? ` It is one of ${owned.issueIds.length} requests for the same unit.` : '';
  return words ? `This request: unit ${owned.serial}, ${words}.${dup}` : '';
}

async function emptyView(
  deps: AppDeps,
  world: World,
  lot: Lot | undefined,
  signal: World['signals'][number] | undefined,
  owned: Unit | undefined,
  issueId: string,
): Promise<PanelView> {
  const summary = signal && lot ? {
    lotId: signal.lotId,
    status: signal.status,
    n: signal.n,
    shippedUnits: signal.shippedUnits,
    expectedCount: signal.expectedCount,
    multiplier: signal.multiplier,
    thresholdUnits: 3 as const,
    thresholdMultiplier: 3 as const,
  } : null;
  const shared = await sharedPartFor(deps, world, lot?.lotId);
  if (!owned) return { partial: false, state: 'NO_SIGNAL', signal: summary, unit: null, ...shared };
  const visible = await deps.visibleIssueIds(owned.issueIds);
  if (!visible.has(issueId)) return { partial: false, state: 'NO_SIGNAL', signal: summary, unit: null, ...shared };
  const tickets = world.tickets.filter((record) => visible.has(record.ticket.issueId) && owned.issueIds.includes(record.ticket.issueId));
  const extra = world.extra.filter((item) => visible.has(item.issueId) && owned.issueIds.includes(item.issueId));
  const built = buildUnits(tickets.map((record) => record.ticket), extra, world.lots, world.installationId);
  const unit = built.units.find((item) => item.issueIds.includes(issueId));
  if (!unit) return { partial: false, state: 'NO_SIGNAL', signal: summary, unit: null, ...shared };
  const policy = lot ? world.policies.get(lot.componentFamily) : undefined;
  const decision = decideUnit(unit, lot, policy, world.nowIso);
  return {
    partial: false,
    state: 'NO_SIGNAL',
    signal: summary,
    unit: { serial: unit.serial, state: decision.state, missingKeys: decision.missingKeys, ticketKeys: unit.ticketKeys },
    ...shared,
  };
}

async function fullViewOf(
  deps: AppDeps,
  world: World,
  view: InvestigationView,
  lot: Lot,
  signal: World['signals'][number],
  accountId: string,
): Promise<PanelView> {
  const investigation = view.investigation;
  const ledger = await deps.listLedger(investigation.investigationId);
  const outcomes = await deps.listOutcomes(investigation.investigationId);
  const paired = planPair(world, investigation, ledger, outcomes);
  const plan = paired?.plan ?? view.plan;
  const runnable = paired?.remedy ?? plan.remedy;
  const policy: Policy | undefined = paired?.policy ?? world.policies.get(lot.componentFamily);
  const proposal = view.proposal;
  const approval = view.approval;
  const evidenceMatches = !!approval && approval.evidenceDigest === plan.evidenceDigest;
  const matches = !!proposal && evidenceMatches && runnable.every((action) =>
    proposal.actions.some((saved) => saved.actionId === action.actionId && saved.actionDigest === action.actionDigest),
  );
  const status = proposalStatus(proposal, !!approval, evidenceMatches, matches ? runnable.length : 0, plan.remedy.length);
  const approver = !!policy && accountId === policy.approverAccountId;
  const busy = view.busy === true;
  const canApprove = approver && !busy && status === 'PENDING' && plan.remedy.length > 0;
  const canContinue = approver && !busy && matches && runnable.length > 0;

  const unitById = new Map(world.units.map((unit) => [unit.unitId, unit]));
  const decisionById = new Map(world.decisions.map((decision) => {
    const unit = unitById.get(decision.unitId);
    return [decision.unitId, unit ? routingDecision(unit, decision, investigation) : decision] as const;
  }));
  const inLot = world.units.filter((unit) => unit.lot.status === 'RESOLVED' && unit.lot.lotId === lot.lotId);
  const counts = { eligible: 0, excluded: 0, needsEvidence: 0, notCovered: 0, units: inLot.length, requests: 0 };
  for (const unit of inLot) {
    counts.requests += unit.issueIds.length;
    const state = decisionById.get(unit.unitId)?.state;
    if (state === 'ELIGIBLE') counts.eligible += 1;
    else if (state === 'EXCLUDED') counts.excluded += 1;
    else if (state === 'NEEDS_EVIDENCE') counts.needsEvidence += 1;
    else if (state === 'NOT_COVERED') counts.notCovered += 1;
  }

  const units: PanelUnit[] = inLot
    .slice()
    .sort((a, b) => a.serial.localeCompare(b.serial))
    .flatMap((unit) => {
      const decision = decisionById.get(unit.unitId);
      if (!decision) return [];
      const guidance = plan.guidance[unit.unitId];
      const outcome = plan.outcomes[unit.unitId];
      const row: PanelUnit = {
        serial: unit.serial,
        ticketKeys: unit.ticketKeys,
        canonicalIssueId: unit.canonicalIssueId,
        state: decision.state,
        reasonCodes: decision.reasonCodes,
        missingKeys: decision.missingKeys,
        confirmKey: firstEvidenceKey(decision.missingKeys),
        canRecordOutcome: guidance === 'ACTIVE',
        evidence: evidenceRows(unit, world.tickets, world.extra),
      };
      if (decision.exclusion) row.exclusionLabel = decision.exclusion.label;
      if (guidance) row.guidance = guidance;
      if (outcome) row.outcome = outcome;
      return [row];
    });

  const previews: ActionPreview[] = (canContinue ? runnable : plan.remedy).map((action) => {
    const targetTicketKey = ticketKey(world, action.targetIssueId);
    const serial = action.serial ?? null;
    return {
      actionId: action.actionId,
      kind: action.kind,
      serial,
      targetTicketKey,
      visibility: action.visibility,
      summary: action.summary ?? null,
      body: action.body,
      sentence: actionSentence({ kind: action.kind, serial, targetTicketKey, visibility: action.visibility }),
    };
  });

  const siblings: { lotId: string; n: number; shipped: number; multiplier: number | null; status: string }[] = [];
  for (const item of siblingLots(world, lot)) {
    if (!(await seesEveryUnitIssue(deps, world, item.lotId))) continue;
    siblings.push({
      lotId: item.lotId,
      n: item.n,
      shipped: item.shippedUnits,
      multiplier: item.multiplier,
      status: item.status,
    });
  }

  let changes: { added: string[]; removed: string[]; estimateDeltaCents: number } | null = null;
  if (proposal?.supersedes && status === 'PENDING') {
    const previous = await deps.getProposal(proposal.supersedes);
    const diff = diffProposals(previous, proposal);
    changes = {
      added: diff.added.map((line) => changeLine(world, line)),
      removed: diff.removed.map((line) => changeLine(world, line)),
      estimateDeltaCents: diff.estimateDeltaCents,
    };
  }

  const [investigationKey, safetyReviewKey] = await Promise.all([
    visibleKey(deps, investigation.investigationIssueId, investigation.investigationIssueKey),
    visibleKey(deps, investigation.safetyIssueId, investigation.safetyIssueKey),
  ]);
  const headline = planHeadline(status, plan.money);

  const full = {
    partial: false as const,
    state: 'INVESTIGATION' as const,
    busy,
    investigationId: investigation.investigationId,
    investigationKey,
    safetyReviewKey,
    policyTitle: policy?.sopTitle ?? '',
    policyRevision: policy?.revision ?? '',
    reviewDueAt: policy?.reviewDueAt ?? '',
    policyOverdue: policyIsOverdue(policy?.reviewDueAt, world.nowIso),
    headline: headline.text,
    headlineEstimate: headline.estimate,
    lastCheckedAt: investigation.lastCheckedAt,
    signal: {
      status: signal.status,
      n: signal.n,
      shippedUnits: signal.shippedUnits,
      expectedCount: signal.expectedCount,
      multiplier: signal.multiplier,
      ...(signal.firstReportAt ? { firstReportAt: signal.firstReportAt } : {}),
      ...(signal.thresholdCrossedAt ? { thresholdCrossedAt: signal.thresholdCrossedAt } : {}),
      countRuleKey: signal.countRuleKey,
      requests: counts.requests,
      lotId: lot.lotId,
      product: lot.product,
      windowDays: lot.windowDays,
    },
    siblings,
    counts,
    units,
    unresolvedCount: world.unresolved.filter((item) => item.lotId === lot.lotId).length,
    unresolvedKeys: world.unresolved.filter((item) => item.lotId === lot.lotId).map((item) => item.ticketKey),
    plan: { remedy: previews },
    underReview: plan.underReview,
    money: plan.money,
    pricing: {
      replacementCents: lot.unitReplacementCents,
      kitCents: lot.fieldKitCents,
      perUnitCents: plan.money.perUnitCents,
    },
    proposal: {
      proposalId: proposal?.proposalId ?? null,
      status,
      createdAt: proposal?.createdAt ?? null,
      expiresAt: proposal?.expiresAt ?? null,
    },
    canApprove,
    canContinue,
    reconcile: plan.reconcile.length,
    blocked: plan.blocked.length,
    changes,
    ...(lot.supplier ? { supplier: lot.supplier } : {}),
    ...(lot.componentLot ? { componentLot: lot.componentLot } : {}),
    containment: await containmentOf(deps, world, lot.lotId, investigation, policy, accountId),
    ...(await sharedPartFor(deps, world, lot.lotId)),
    ...(await canSeeSafety(deps, investigation)
      ? { safety: safetyOf(investigation, policy, accountId, signal.firstReportAt, lot, signal.n) }
      : {}),
  };
  return { ...full, nextStep: nextStepFor(full) };
}

type NextStepInput = {
  canApprove: boolean;
  canContinue: boolean;
  proposal: { status: 'PENDING' | 'APPROVED_IN_PROGRESS' | 'NONE' };
  plan: { remedy: readonly unknown[] };
  counts: { needsEvidence: number };
  containment: Pick<PanelContainment, 'status' | 'canSet' | 'certificate'>;
  safety?: Pick<PanelSafety, 'status' | 'canSet'>;
};

/** One plain sentence: the most important thing this viewer can do now. Safety first, then money, then evidence. */
export function nextStepFor(view: NextStepInput): string {
  const cert = view.containment.certificate;
  if (view.containment.canSet && cert && !cert.complete) {
    if (view.containment.status === 'NONE') return 'Set a hold. In Containment, Hold the certified scope covers every unit tied to the suspect batch.';
    const gaps = cert.gaps.length;
    return `Close the hold gaps. ${gaps === 1 ? '1 group of units is' : `${gaps} groups of units are`} not held yet; see Containment.`;
  }
  if (view.canApprove && view.proposal.status === 'PENDING' && view.plan.remedy.length > 0) {
    const n = view.plan.remedy.length;
    return `Approve the repair-routing plan: ${n === 1 ? '1 action' : `${n} actions`} waiting.`;
  }
  if (view.canContinue) return 'Continue the approved plan. BatchShield checks Jira before each write.';
  if (view.counts.needsEvidence > 0) {
    const n = view.counts.needsEvidence;
    return `Get evidence for ${n === 1 ? '1 unit' : `${n} units`}. Each card under Needs attention has Draft evidence request.`;
  }
  if (view.safety?.canSet && view.safety.status === 'NOT_ASSESSED') return 'Record the safety decision in Safety assessment.';
  return 'Nothing needs you right now. BatchShield rechecks every hour.';
}

const DAY_MS = 86_400_000;
const HOLDS = new Set(['QUARANTINE', 'INSPECT_BEFORE_USE', 'CONTAINED']);

function canSetContainment(policy: Policy | undefined, accountId: string): boolean {
  if (!policy || !accountId) return false;
  return accountId === policy.approverAccountId
    || accountId === policy.investigationOwnerAccountId
    || accountId === policy.safetyReviewerAccountId;
}

/** Tickets in the lot, including ones that are not in the signal, reported strictly after setAt. */
export function newReportsSince(world: World, lotId: string, setAt: string): number {
  const cutoff = Date.parse(setAt);
  if (!Number.isFinite(cutoff)) return 0;
  const ids = new Set<string>();
  for (const unit of world.units) {
    if (unit.lot.status !== 'RESOLVED' || unit.lot.lotId !== lotId) continue;
    for (const id of unit.issueIds) ids.add(id);
  }
  for (const item of world.unresolved) {
    if (item.lotId === lotId) ids.add(item.issueId);
  }
  let count = 0;
  for (const id of ids) {
    const record = world.tickets.find((item) => item.ticket.issueId === id);
    const at = record ? Date.parse(record.ticket.reportedAt) : Number.NaN;
    if (Number.isFinite(at) && at > cutoff) count += 1;
  }
  return count;
}

function daysAfterFirstReport(setAt: string, firstReportAt: string | undefined): number | undefined {
  if (!firstReportAt) return undefined;
  const set = Date.parse(setAt);
  const first = Date.parse(firstReportAt);
  if (!Number.isFinite(set) || !Number.isFinite(first)) return undefined;
  return Math.floor((set - first) / DAY_MS);
}

async function containmentOf(
  deps: AppDeps,
  world: World,
  lotId: string,
  investigation: Investigation,
  policy: Policy | undefined,
  accountId: string,
): Promise<PanelContainment> {
  const stored = investigation.containment;
  const view: PanelContainment = {
    status: stored?.status ?? 'NONE',
    newReports: stored ? newReportsSince(world, lotId, stored.setAt) : 0,
    canSet: canSetContainment(policy, accountId),
  };
  if (stored?.note) view.note = stored.note;
  if (stored?.setAt) view.setAt = stored.setAt;
  const label = whoSet(policy, stored);
  if (label) view.setByLabel = label;
  const cut = cutInOf(investigation, policy);
  if (cut) {
    view.cutIn = cut;
    view.escapeReports = escapeIssueCount(world.units, lotId, cut.fromSerial);
  }
  const ranges = stored?.ranges ?? [];
  const certificate = certifyHold({
    lots: world.lots,
    units: world.units,
    componentSignals: world.componentSignals,
    investigation,
    ranges,
  });
  const memberIds = certificate.required.map((row) => row.lotId);
  let countsOnly = false;
  for (const memberId of memberIds) {
    if (!(await seesEveryUnitIssue(deps, world, memberId))) {
      countsOnly = true;
      break;
    }
  }
  const shown = presentHold(certificate, ranges, countsOnly);
  if (stored?.gapReason) shown.gapReason = stored.gapReason;
  view.certificate = shown;
  const suspect = new Set(memberIds);
  const choices: { lotId: string; label: string }[] = [];
  for (const lot of world.lots) {
    if (countsOnly && !(await seesEveryUnitIssue(deps, world, lot.lotId))) continue;
    choices.push({ lotId: lot.lotId, label: lot.lotId });
  }
  choices.sort((a, b) => Number(suspect.has(b.lotId)) - Number(suspect.has(a.lotId)) || a.lotId.localeCompare(b.lotId));
  view.lotChoices = choices;
  if (!countsOnly && ranges.length > 0) view.ranges = ranges;
  return view;
}

function cutInOf(investigation: Investigation, policy: Policy | undefined): PanelCutIn | undefined {
  const stored = investigation.cutIn;
  if (!stored?.fromSerial) return undefined;
  const view: PanelCutIn = { fromSerial: stored.fromSerial, setAt: stored.setAt };
  if (stored.effectiveAt) view.effectiveAt = stored.effectiveAt;
  if (stored.note) view.note = stored.note;
  const label = whoSet(policy, stored);
  if (label) view.setByLabel = label;
  return view;
}

function escapeReportsOf(
  world: World,
  lotId: string,
  investigation: Investigation,
): { escapeReports: number } | Record<string, never> {
  const fromSerial = investigation.cutIn?.fromSerial;
  if (!fromSerial) return {};
  return { escapeReports: escapeIssueCount(world.units, lotId, fromSerial) };
}

function holdBanner(
  world: World,
  lotId: string,
  investigation: Investigation,
  policy: Policy | undefined,
): { status: 'QUARANTINE' | 'INSPECT_BEFORE_USE' | 'CONTAINED'; note?: string; setAt: string; setByLabel?: string; newReports: number } | undefined {
  const stored = investigation.containment;
  if (!stored || !HOLDS.has(stored.status)) return undefined;
  if (stored.status !== 'QUARANTINE' && stored.status !== 'INSPECT_BEFORE_USE' && stored.status !== 'CONTAINED') {
    return undefined;
  }
  const label = whoSet(policy, stored);
  return {
    status: stored.status,
    setAt: stored.setAt,
    newReports: newReportsSince(world, lotId, stored.setAt),
    ...(stored.note ? { note: stored.note } : {}),
    ...(label ? { setByLabel: label } : {}),
  };
}

function whoSet(policy: Policy | undefined, stored: { setBy: string; setByName?: string } | undefined): string {
  if (!stored) return '';
  if (stored.setByName) return stored.setByName;
  const role = actorLabel(policy, stored.setBy);
  // A list of roles reads badly; fall back to the date alone.
  return role && !role.includes(' and ') ? `the ${role}` : '';
}

function safetyOf(
  investigation: Investigation,
  policy: Policy | undefined,
  accountId: string,
  firstReportAt: string | undefined,
  lot: Pick<Lot, 'product' | 'componentFamily'>,
  lotReports: number,
): PanelSafety {
  const stored = investigation.safetyDecision;
  const view: PanelSafety = {
    status: stored?.status ?? 'NOT_ASSESSED',
    canSet: !!policy && accountId === policy.safetyReviewerAccountId,
  };
  const stats = recallPrecedent(cpscRecalls, precedentKind(lot), lotReports);
  if (stats) view.precedent = precedentCopy(stats);
  if (!stored) return view;
  view.setAt = stored.setAt;
  const label = whoSet(policy, stored);
  if (label) view.setByLabel = label;
  // Same first report the panel shows, so the two lines agree.
  const days = daysAfterFirstReport(stored.setAt, firstReportAt ?? investigation.detection.firstReportAt);
  if (days !== undefined) view.daysAfterFirstReport = days;
  return view;
}

function changeLine(world: World, line: ActionLine): string {
  const serial = line.serial ?? 'the unit';
  if (line.kind === 'ROUTE_UNIT') {
    const key = ticketKey(world, line.targetIssueId);
    return key ? `Route ${serial} (${key})` : `Route ${serial}`;
  }
  if (line.kind === 'WITHDRAW_GUIDANCE') return `Withdraw guidance for ${serial}`;
  if (line.kind === 'CREATE_REVIEW_TASK') return `Review task for ${serial}`;
  return `Update for ${serial}`;
}
