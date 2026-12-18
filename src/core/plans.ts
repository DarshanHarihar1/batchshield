import { buildBriefFacts, templateBrief } from './brief';
import { serialAtOrAfter } from './lots';
import { hashId } from './identity';
import type {
  ActionKind,
  Approval,
  ApprovalCheck,
  GuidanceRecord,
  GuidanceView,
  Id,
  Investigation,
  ISODateTime,
  LedgerEntry,
  Lot,
  MoneyCents,
  MoneySummary,
  OutcomeKind,
  OutcomeRecord,
  PlanInput,
  PlanResult,
  PlannedAction,
  Policy,
  Proposal,
  ReasonCode,
  SignalCalculation,
  Unit,
  UnitDecision,
} from './types';

const DAY_MS = 86_400_000;

export function streamIdOf(installationId: string, lot: Lot, countRuleKey: string): string {
  return hashId('stream', installationId, lot.componentFamily, lot.lotId, countRuleKey);
}

export function investigationIdOf(streamId: string, episode: number): string {
  return hashId('investigation', streamId, episode);
}

export const actionIds = {
  createInvestigation: (invId: string) => hashId(invId, 'investigation'),
  safety: (invId: string) => hashId(invId, 'safety'),
  safetyLink: (invId: string) => hashId(invId, 'safety-link'),
  requestLink: (invId: string, issueId: string) => hashId(invId, 'request', issueId),
  route: (invId: string, unitId: string, policyRevision: string, cycle: number) =>
    hashId(invId, unitId, policyRevision, 'route', cycle),
  withdraw: (routeActionId: string) => hashId(routeActionId, 'withdraw'),
  review: (routeActionId: string) => hashId(routeActionId, 'review'),
};

const CREATION_KINDS = new Set<PlannedAction['kind']>([
  'CREATE_INVESTIGATION',
  'CREATE_SAFETY_REVIEW',
  'LINK_SAFETY_REVIEW',
  'LINK_REQUEST',
]);

/** Creation digests ignore body and summary. Remedy digests bind the exact text. */
export function actionDigestOf(a: Omit<PlannedAction, 'actionDigest'>): string {
  if (CREATION_KINDS.has(a.kind)) return hashId(a.kind, a.targetIssueId ?? null, a.visibility);
  return hashId(a.kind, a.targetIssueId ?? null, a.summary ?? null, a.body, a.visibility, a.policyRevision ?? null);
}

const REASON_PHRASE: Partial<Record<ReasonCode, string>> = {
  EXCLUDED_BY_RULE: 'a policy exclusion now applies',
  ALREADY_REPLACED: 'a replacement was already shipped',
  WRONG_COMPONENT: 'component not covered',
  FAULT_NOT_COVERED: 'fault not covered',
  CONFLICT: 'evidence conflict',
  POLICY_MISSING: 'policy no longer usable',
  POLICY_RETIRED: 'policy no longer usable',
  POLICY_REVIEW_DUE: 'policy no longer usable',
  EVIDENCE_REQUIRED: 'required evidence no longer confirmed',
  OUT_OF_WARRANTY: 'out of warranty',
  BUILT_AFTER_FIX: 'the unit was built after the fix',
};

type ReasonSituation = 'LEFT_LOT' | 'POLICY_REVISION';

function reasonText(reasonCodes: readonly ReasonCode[], situation?: ReasonSituation): string {
  if (situation === 'POLICY_REVISION') return 'policy revision changed';
  if (situation === 'LEFT_LOT') return 'the unit left the investigation';
  const phrases = reasonCodes.flatMap(code => {
    const phrase = REASON_PHRASE[code];
    return phrase ? [phrase] : [];
  });
  if (phrases.length === 0) return 'the unit left the investigation';
  return phrases.join('; ');
}

export function routeBody(actionId: string, unit: Unit, lot: Lot, policy: Policy, decision: UnitDecision): string {
  const fault = unit.effectiveEvidence.find(item => item.key === 'FAULT_CODE');
  const faultCode = typeof fault?.value === 'string' ? fault.value : 'n/a';
  const cents = lot.unitReplacementCents - lot.fieldKitCents;
  const revision = decision.policyRevision ?? policy.revision;
  return [
    `BatchShield routing note [BS:${actionId}]`,
    `Unit ${unit.serial} · lot ${lot.lotId} · ${lot.product}`,
    `Eligible for field repair under ${policy.sopTitle} (revision ${revision}).`,
    `Remedy: ${policy.remedy.summary} with kit ${policy.remedy.kitSku}, by an authorised technician.`,
    `Evidence used (all confirmed): serial, fault code ${faultCode}, installer certified, no physical damage, replacement not shipped.`,
    `Estimated replacement-cost avoidance: $${formatGrouped(cents)} (estimate).`,
    'Internal guidance approved in BatchShield. Do not share this note with the customer.',
  ].join('\n');
}

export function withdrawalBody(
  actionId: string,
  serial: string,
  routeActionId: string,
  reasonCodes: readonly ReasonCode[],
  situation?: ReasonSituation,
): string {
  return [
    `BatchShield guidance withdrawn [BS:${actionId}]`,
    `The routing note [BS:${routeActionId}] for unit ${serial} is withdrawn.`,
    `Reason: ${reasonText(reasonCodes, situation)}.`,
    'Do not perform the field repair. A review task has been opened for the quality team.',
  ].join('\n');
}

export function reviewTaskBody(
  actionId: string,
  serial: string,
  routeActionId: string,
  reasonCodes: readonly ReasonCode[],
  situation?: ReasonSituation,
): string {
  return [
    `BatchShield review task [BS:${actionId}]`,
    `The routing note [BS:${routeActionId}] for unit ${serial} was withdrawn.`,
    `Reason: ${reasonText(reasonCodes, situation)}.`,
    'Check whether the field repair was already performed and record the outcome.',
  ].join('\n');
}

export function investigationBody(actionId: string, investigation: Investigation, lot: Lot, signal: SignalCalculation): string {
  const expected = signal.expectedCount === null ? 'n/a' : signal.expectedCount.toFixed(2);
  const multiplier = signal.multiplier === null ? 'n/a' : `${signal.multiplier.toFixed(1)}×`;
  const detected = investigation.detection;
  return [
    `BatchShield investigation [BS:${actionId}]`,
    `Lot ${lot.lotId} · ${lot.product} · ${lot.componentFamily}`,
    `Count rule ${investigation.countRuleKey}`,
    `${signal.n} reported · ${signal.shippedUnits} shipped · expected ${expected} · ${multiplier}`,
    `Detected ${formatYmd(detected.detectedAt)} · first report ${formatYmd(signal.firstReportAt ?? detected.firstReportAt)} · threshold crossed ${formatYmd(signal.thresholdCrossedAt ?? detected.thresholdCrossedAt)}`,
    'Suspected signal, not a confirmed defect.',
  ].join('\n');
}

export function openInvestigation(installationId: string, lot: Lot, signal: SignalCalculation, now: ISODateTime): Investigation {
  if (signal.status !== 'SUSPECTED' || signal.lotId !== lot.lotId) {
    throw new Error('investigation opens only from a suspected signal for this lot');
  }
  if (signal.expectedCount === null || signal.multiplier === null) {
    throw new Error('suspected signal is missing expectedCount or multiplier');
  }
  const streamId = streamIdOf(installationId, lot, signal.countRuleKey);
  const detection: Investigation['detection'] = {
    detectedAt: now,
    n: signal.n,
    expectedCount: signal.expectedCount,
    multiplier: signal.multiplier,
  };
  if (signal.firstReportAt !== undefined) detection.firstReportAt = signal.firstReportAt;
  if (signal.thresholdCrossedAt !== undefined) detection.thresholdCrossedAt = signal.thresholdCrossedAt;
  return {
    investigationId: investigationIdOf(streamId, 1),
    streamId,
    lotId: lot.lotId,
    componentFamily: lot.componentFamily,
    countRuleKey: signal.countRuleKey,
    episode: 1,
    status: 'OPEN',
    openedAt: now,
    detection,
    lastCheckedAt: now,
    guidance: {},
    guidanceHistory: [],
  };
}

/** An escape keeps no kit route. The original decision is unchanged when the unit is not past the cut-in. */
export function routingDecision(unit: Unit, decision: UnitDecision, investigation: Investigation): UnitDecision {
  const fromSerial = investigation.cutIn?.fromSerial;
  if (!fromSerial) return decision;
  if (unit.lot.status !== 'RESOLVED' || unit.lot.lotId !== investigation.lotId) return decision;
  if (!serialAtOrAfter(unit.serial, fromSerial)) return decision;
  return {
    unitId: decision.unitId,
    state: 'EXCLUDED',
    reasonCodes: ['BUILT_AFTER_FIX'],
    missingKeys: [],
  };
}

/** Issue ids on in-lot units built at or after the cut-in serial. */
export function escapeIssueCount(units: readonly Unit[], lotId: string, fromSerial: string): number {
  let count = 0;
  for (const unit of units) {
    if (unit.lot.status !== 'RESOLVED' || unit.lot.lotId !== lotId) continue;
    if (!serialAtOrAfter(unit.serial, fromSerial)) continue;
    count += unit.issueIds.length;
  }
  return count;
}

export function planInvestigation(input: PlanInput): PlanResult {
  const { investigation, lot, policy, signal, units, decisions, ledger, outcomes: recorded, siblings } = input;
  const inv = investigation.investigationId;
  const unitById = indexBy(units, unit => unit.unitId);
  const routedDecisions = decisions.map(decision => {
    const unit = unitById.get(decision.unitId);
    return unit ? routingDecision(unit, decision, investigation) : decision;
  });
  const decisionById = indexBy(routedDecisions, decision => decision.unitId);
  const ledgerByAction = latestLedger(ledger);
  const perUnitCents = Math.round(lot.unitReplacementCents - lot.fieldKitCents);
  const inLot = units
    .filter(unit => unit.lot.status === 'RESOLVED' && unit.lot.lotId === investigation.lotId)
    .slice()
    .sort(byUnitId);

  const inLotIds = new Set(inLot.map(unit => unit.unitId));
  const guidanceView: Record<Id, GuidanceView> = {};
  const underReview: PlanResult['underReview'] = [];
  for (const unitId of sortedKeys(investigation.guidance)) {
    const record = investigation.guidance[unitId];
    if (!record) continue;
    if (record.state === 'WITHDRAWN') {
      guidanceView[unitId] = 'WITHDRAWN';
      continue;
    }
    const decision = decisionById.get(unitId);
    const stillEligible =
      inLotIds.has(unitId) && decision?.state === 'ELIGIBLE' && decision.policyRevision === record.policyRevision;
    if (stillEligible) {
      guidanceView[unitId] = 'ACTIVE';
      continue;
    }
    guidanceView[unitId] = 'UNDER_REVIEW';
    underReview.push({ unitId, serial: record.serial, reasonCodes: decision?.reasonCodes ?? [] });
  }
  underReview.sort(byUnitId);

  const createId = actionIds.createInvestigation(inv);
  const desiredAutomatic: Omit<PlannedAction, 'actionDigest'>[] = [
    {
      actionId: createId,
      kind: 'CREATE_INVESTIGATION',
      investigationId: inv,
      summary: `BatchShield investigation — lot ${lot.lotId} (${investigation.countRuleKey})`,
      body: investigationBody(createId, investigation, lot, signal),
      visibility: 'RESTRICTED_PROJECT',
      executionAs: 'APP',
      approvalRequired: false,
      dependsOn: [],
    },
  ];

  if (policy?.safetyRelevant) {
    const safetyId = actionIds.safety(inv);
    desiredAutomatic.push({
      actionId: safetyId,
      kind: 'CREATE_SAFETY_REVIEW',
      investigationId: inv,
      summary: `Safety assessment — lot ${lot.lotId}`,
      body: templateBrief(
        safetyId,
        buildBriefFacts(lot, signal, units, routedDecisions, policy, siblings ?? [], input.sharedPart),
      ),
      visibility: 'RESTRICTED_PROJECT',
      executionAs: 'APP',
      approvalRequired: false,
      dependsOn: [],
    });
    desiredAutomatic.push({
      actionId: actionIds.safetyLink(inv),
      kind: 'LINK_SAFETY_REVIEW',
      investigationId: inv,
      body: '',
      visibility: 'RESTRICTED_PROJECT',
      executionAs: 'APP',
      approvalRequired: false,
      dependsOn: [createId, safetyId],
    });
  }

  const issueIds = units.flatMap(unit => (signal.countedUnitIds.includes(unit.unitId) ? unit.issueIds : []));
  issueIds.sort(compareIssueId);
  for (const issueId of issueIds) {
    desiredAutomatic.push({
      actionId: actionIds.requestLink(inv, issueId),
      kind: 'LINK_REQUEST',
      investigationId: inv,
      targetIssueId: issueId,
      body: '',
      visibility: 'RESTRICTED_PROJECT',
      executionAs: 'APP',
      approvalRequired: false,
      dependsOn: [createId],
    });
  }

  const desiredRemedy: Omit<PlannedAction, 'actionDigest'>[] = [];
  const guided = Object.values(investigation.guidance)
    .filter(record => guidanceView[record.unitId] === 'UNDER_REVIEW' || record.state === 'WITHDRAWN')
    .sort(byUnitId);
  for (const record of guided) {
    const decision = decisionById.get(record.unitId);
    const situation = reasonSituation(record, inLotIds, decision);
    const reasonCodes = decision?.reasonCodes ?? [];
    const withdrawId = actionIds.withdraw(record.routeActionId);
    if (guidanceView[record.unitId] === 'UNDER_REVIEW') {
      const targetIssueId = routeTarget(record, unitById, ledgerByAction);
      desiredRemedy.push({
        actionId: withdrawId,
        kind: 'WITHDRAW_GUIDANCE',
        investigationId: inv,
        unitId: record.unitId,
        serial: record.serial,
        policyRevision: record.policyRevision,
        ...(targetIssueId !== undefined ? { targetIssueId } : {}),
        body: withdrawalBody(withdrawId, record.serial, record.routeActionId, reasonCodes, situation),
        visibility: 'INTERNAL',
        executionAs: 'USER',
        approvalRequired: true,
        dependsOn: [],
        withdrawsActionId: record.routeActionId,
      });
    }
    // Resumes an interrupted withdraw/review pair. Once APPLIED it is history: not re-desired,
    // so later reason changes on the unit cannot flag a false DIGEST_CHANGED.
    const reviewId = actionIds.review(record.routeActionId);
    if (record.state === 'WITHDRAWN' && ledgerByAction.get(reviewId)?.status === 'APPLIED') continue;
    desiredRemedy.push({
      actionId: reviewId,
      kind: 'CREATE_REVIEW_TASK',
      investigationId: inv,
      unitId: record.unitId,
      serial: record.serial,
      policyRevision: record.policyRevision,
      summary: `Review withdrawn guidance — ${record.serial}`,
      body: reviewTaskBody(reviewId, record.serial, record.routeActionId, reasonCodes, situation),
      visibility: 'RESTRICTED_PROJECT',
      executionAs: 'USER',
      approvalRequired: true,
      dependsOn: [withdrawId],
    });
  }

  if (policy) {
    const routable = inLot
      .filter(unit => {
        const decision = decisionById.get(unit.unitId);
        if (!decision || decision.state !== 'ELIGIBLE' || decision.policyRevision === undefined) return false;
        const record = investigation.guidance[unit.unitId];
        if (!record) return true;
        if (record.state !== 'WITHDRAWN') return false;
        return ledgerByAction.get(actionIds.review(record.routeActionId))?.status === 'APPLIED';
      })
      .sort(byUnitId);
    for (const unit of routable) {
      const decision = decisionById.get(unit.unitId);
      if (!decision?.policyRevision) continue;
      const record = investigation.guidance[unit.unitId];
      const cycle = record ? record.routingCycle + 1 : 0;
      const actionId = actionIds.route(inv, unit.unitId, decision.policyRevision, cycle);
      desiredRemedy.push({
        actionId,
        kind: 'ROUTE_UNIT',
        investigationId: inv,
        unitId: unit.unitId,
        serial: unit.serial,
        policyRevision: decision.policyRevision,
        targetIssueId: unit.canonicalIssueId,
        body: routeBody(actionId, unit, lot, policy, decision),
        visibility: 'INTERNAL',
        executionAs: 'USER',
        approvalRequired: true,
        dependsOn: [],
        routingCycle: cycle,
        estimateCents: perUnitCents,
      });
    }
  }

  const reconcile: Id[] = [];
  const blocked: PlanResult['blocked'] = [];
  const automatic = diffActions(desiredAutomatic.map(withDigest), ledgerByAction, reconcile, blocked);
  const remedy = diffActions(desiredRemedy.map(withDigest), ledgerByAction, reconcile, blocked);

  const evidenceDigest = hashId(
    'evidence',
    policy ? [policy.policyId, policy.revision, policy.contentHash] : null,
    inLot.map(unit => {
      const decision = decisionById.get(unit.unitId);
      if (!decision) throw new Error(`no decision for unit ${unit.unitId}`);
      return [
        unit.unitId,
        unit.issueIds,
        decision.state,
        decision.reasonCodes,
        decision.missingKeys,
        unit.effectiveEvidence.map(item => [item.key, item.status, item.value ?? null]),
      ];
    }),
  );
  const actionsDigest = hashId(
    'actions',
    remedy.map(action => [action.actionId, action.actionDigest]),
  );

  const proposed = remedy.filter(action => action.kind === 'ROUTE_UNIT');
  const records = Object.values(investigation.guidance);
  const outcomeByUnit = latestOutcomes(investigation, guidanceView, recorded);
  const money: MoneySummary = {
    perUnitCents,
    proposedCents: proposed.reduce((sum, action) => sum + (action.estimateCents ?? 0), 0),
    proposedUnitIds: proposed.flatMap(action => (action.unitId ? [action.unitId] : [])),
    appliedCents: sumCents(records.filter(
      record => guidanceView[record.unitId] === 'ACTIVE' && outcomeByUnit[record.unitId] !== 'NO_TROUBLE_FOUND',
    )),
    underReviewCents: sumCents(records.filter(record =>
      guidanceView[record.unitId] === 'UNDER_REVIEW'
      && !decisionById.get(record.unitId)?.reasonCodes.includes('OUT_OF_WARRANTY'),
    )),
    withdrawnCents:
      sumCents(records.filter(record => guidanceView[record.unitId] === 'WITHDRAWN')) +
      sumCents(investigation.guidanceHistory),
    confirmedCents: sumCents(
      records.filter(
        record => guidanceView[record.unitId] === 'ACTIVE' && outcomeByUnit[record.unitId] === 'REPAIRED_WITH_KIT',
      ),
    ),
  };

  return {
    automatic,
    remedy,
    reconcile,
    blocked,
    guidance: guidanceView,
    underReview,
    evidenceDigest,
    actionsDigest,
    outcomes: outcomeByUnit,
    money,
  };
}

export function applyResult(
  investigation: Investigation,
  action: PlannedAction,
  artifact: { id: string; key?: string },
  now: ISODateTime,
): Investigation {
  const next = copyInvestigation(investigation);
  if (action.kind === 'CREATE_INVESTIGATION') {
    next.investigationIssueId = artifact.id;
    if (artifact.key !== undefined) next.investigationIssueKey = artifact.key;
    return next;
  }
  if (action.kind === 'CREATE_SAFETY_REVIEW') {
    next.safetyIssueId = artifact.id;
    if (artifact.key !== undefined) next.safetyIssueKey = artifact.key;
    return next;
  }
  if (action.kind === 'ROUTE_UNIT') {
    if (!action.unitId) return next;
    const existing = next.guidance[action.unitId];
    if (existing?.state === 'WITHDRAWN') next.guidanceHistory.push({ ...existing });
    next.guidance[action.unitId] = {
      unitId: action.unitId,
      serial: action.serial ?? existing?.serial ?? '',
      routeActionId: action.actionId,
      routingCycle: action.routingCycle ?? (existing ? existing.routingCycle + 1 : 0),
      policyRevision: action.policyRevision ?? existing?.policyRevision ?? '',
      state: 'ACTIVE',
      appliedAt: now,
      estimateCents: action.estimateCents ?? existing?.estimateCents ?? 0,
    };
    return next;
  }
  if (action.kind === 'WITHDRAW_GUIDANCE') {
    const unitId = Object.keys(next.guidance).find(id => next.guidance[id]?.routeActionId === action.withdrawsActionId);
    if (!unitId) return next;
    const record = next.guidance[unitId];
    if (!record) return next;
    next.guidance[unitId] = {
      ...record,
      state: 'WITHDRAWN',
      withdrawalActionId: action.actionId,
      withdrawnAt: now,
    };
    return next;
  }
  return next;
}

export function makeProposal(investigationId: Id, plan: PlanResult, now: ISODateTime, supersedes?: Id): Proposal {
  if (plan.remedy.length === 0) throw new Error('cannot propose an empty remedy');
  const proposal: Proposal = {
    proposalId: hashId('proposal', investigationId, plan.evidenceDigest, plan.actionsDigest, now),
    investigationId,
    evidenceDigest: plan.evidenceDigest,
    actionsDigest: plan.actionsDigest,
    actions: plan.remedy.map(action => ({ ...action })),
    estimate: { proposedCents: plan.money.proposedCents, unitIds: [...plan.money.proposedUnitIds] },
    createdAt: now,
    expiresAt: addMs(now, 7 * DAY_MS),
  };
  if (supersedes !== undefined) proposal.supersedes = supersedes;
  return proposal;
}

export function proposalIsCurrent(proposal: Proposal | undefined, plan: PlanResult, now: ISODateTime): boolean {
  if (!proposal) return false;
  const nowMs = Date.parse(now);
  const expiresMs = Date.parse(proposal.expiresAt);
  if (!Number.isFinite(nowMs) || !Number.isFinite(expiresMs) || nowMs >= expiresMs) return false;
  return proposal.evidenceDigest === plan.evidenceDigest && proposal.actionsDigest === plan.actionsDigest;
}

export function checkApproval(input: {
  proposal: Proposal | undefined;
  latestProposalId?: Id;
  existingApproval?: Approval;
  plan: PlanResult;
  accountId: Id;
  policy?: Policy;
  fullView: boolean;
  now: ISODateTime;
}): ApprovalCheck {
  const { proposal, latestProposalId, existingApproval, plan, accountId, policy, fullView, now } = input;
  if (accountId !== policy?.approverAccountId) return { ok: false, reason: 'NOT_APPROVER' };
  if (!fullView) return { ok: false, reason: 'PARTIAL_VIEW' };
  if (!proposal) return { ok: false, reason: 'NO_PROPOSAL' };
  if (existingApproval?.proposalId === proposal.proposalId) return { ok: false, reason: 'ALREADY_APPROVED' };
  if (proposal.proposalId !== latestProposalId) return { ok: false, reason: 'SUPERSEDED' };
  const nowMs = Date.parse(now);
  const expiresMs = Date.parse(proposal.expiresAt);
  if (!Number.isFinite(nowMs) || !Number.isFinite(expiresMs) || nowMs >= expiresMs) return { ok: false, reason: 'EXPIRED' };
  if (
    proposal.evidenceDigest !== plan.evidenceDigest ||
    proposal.actionsDigest !== plan.actionsDigest ||
    plan.remedy.length === 0
  ) {
    return { ok: false, reason: 'STALE' };
  }
  return { ok: true };
}

const OUTCOME_KINDS: readonly string[] = ['REPAIRED_WITH_KIT', 'REPLACEMENT_REQUIRED', 'UNRESOLVED', 'NO_TROUBLE_FOUND'];

export function checkOutcome(input: {
  investigation: Investigation;
  plan: PlanResult;
  unitId: Id;
  outcome: unknown;
}): { ok: true; routeActionId: Id; serial: string } | { ok: false; reason: 'BAD_OUTCOME' | 'NO_GUIDANCE' | 'NOT_ACTIVE' } {
  if (typeof input.outcome !== 'string' || !OUTCOME_KINDS.includes(input.outcome)) return { ok: false, reason: 'BAD_OUTCOME' };
  const record = input.investigation.guidance[input.unitId];
  if (!record) return { ok: false, reason: 'NO_GUIDANCE' };
  if (input.plan.guidance[input.unitId] !== 'ACTIVE') return { ok: false, reason: 'NOT_ACTIVE' };
  return { ok: true, routeActionId: record.routeActionId, serial: record.serial };
}

export interface ActionLine {
  actionId: Id;
  kind: ActionKind;
  serial?: string;
  targetIssueId?: Id;
}

export function diffProposals(
  prev: Proposal | undefined,
  next: Proposal,
): { added: ActionLine[]; removed: ActionLine[]; estimateDeltaCents: MoneyCents } {
  const previous = new Map<Id, PlannedAction>();
  for (const action of prev?.actions ?? []) previous.set(action.actionId, action);
  const upcoming = new Map<Id, PlannedAction>();
  for (const action of next.actions) upcoming.set(action.actionId, action);

  const added: ActionLine[] = [];
  const removed: ActionLine[] = [];
  for (const action of upcoming.values()) {
    const before = previous.get(action.actionId);
    if (!before) {
      added.push(toActionLine(action));
      continue;
    }
    if (before.actionDigest !== action.actionDigest) {
      removed.push(toActionLine(before));
      added.push(toActionLine(action));
    }
  }
  for (const action of previous.values()) {
    if (!upcoming.has(action.actionId)) removed.push(toActionLine(action));
  }
  added.sort(compareActionLines);
  removed.sort(compareActionLines);
  return {
    added,
    removed,
    estimateDeltaCents: next.estimate.proposedCents - (prev?.estimate.proposedCents ?? 0),
  };
}

export function makeApproval(proposal: Proposal, accountId: Id, now: ISODateTime): Approval {
  return {
    approvalId: hashId('approval', proposal.proposalId, accountId),
    proposalId: proposal.proposalId,
    investigationId: proposal.investigationId,
    evidenceDigest: proposal.evidenceDigest,
    actionsDigest: proposal.actionsDigest,
    approvedBy: accountId,
    approvedAt: now,
  };
}

function withDigest(action: Omit<PlannedAction, 'actionDigest'>): PlannedAction {
  return { ...action, actionDigest: actionDigestOf(action) };
}

function diffActions(
  desired: PlannedAction[],
  ledger: Map<string, LedgerEntry>,
  reconcile: Id[],
  blocked: PlanResult['blocked'],
): PlannedAction[] {
  const kept: PlannedAction[] = [];
  for (const action of desired) {
    const entry = ledger.get(action.actionId);
    if (!entry || entry.status === 'FAILED') {
      kept.push(action);
      continue;
    }
    if (entry.status === 'APPLIED') {
      if (entry.actionDigest !== action.actionDigest) blocked.push({ actionId: action.actionId, reason: 'DIGEST_CHANGED' });
      continue;
    }
    if (entry.status === 'BLOCKED') {
      blocked.push({ actionId: action.actionId, reason: 'LEDGER_BLOCKED' });
      continue;
    }
    if (entry.status === 'INTENT' || entry.status === 'UNCERTAIN') {
      reconcile.push(action.actionId);
      continue;
    }
    kept.push(action);
  }
  return kept;
}

function reasonSituation(
  record: GuidanceRecord,
  inLotIds: ReadonlySet<string>,
  decision: UnitDecision | undefined,
): ReasonSituation | undefined {
  if (!inLotIds.has(record.unitId)) return 'LEFT_LOT';
  if (decision?.state === 'ELIGIBLE' && decision.policyRevision !== record.policyRevision) return 'POLICY_REVISION';
  return undefined;
}

function routeTarget(
  record: GuidanceRecord,
  units: Map<string, Unit>,
  ledger: Map<string, LedgerEntry>,
): string | undefined {
  const unit = units.get(record.unitId);
  if (unit) return unit.canonicalIssueId;
  return ledger.get(record.routeActionId)?.targetIssueId;
}

function copyInvestigation(investigation: Investigation): Investigation {
  const guidance: Investigation['guidance'] = {};
  for (const unitId of Object.keys(investigation.guidance)) {
    const record = investigation.guidance[unitId];
    if (record) guidance[unitId] = { ...record };
  }
  return {
    ...investigation,
    detection: { ...investigation.detection },
    guidance,
    guidanceHistory: investigation.guidanceHistory.map(record => ({ ...record })),
  };
}

function latestLedger(entries: readonly LedgerEntry[]): Map<string, LedgerEntry> {
  const map = new Map<string, LedgerEntry>();
  for (const entry of entries) map.set(entry.actionId, entry);
  return map;
}

function sumCents(records: readonly GuidanceRecord[]): number {
  return records.reduce((sum, record) => sum + record.estimateCents, 0);
}

function latestOutcomes(
  investigation: Investigation,
  guidanceView: Record<Id, GuidanceView>,
  outcomes: readonly OutcomeRecord[] | undefined,
): Record<Id, OutcomeKind> {
  const found: Record<Id, OutcomeKind> = {};
  if (!outcomes || outcomes.length === 0) return found;
  for (const unitId of sortedKeys(investigation.guidance)) {
    const record = investigation.guidance[unitId];
    if (!record || guidanceView[unitId] !== 'ACTIVE') continue;
    let best = -1;
    let bestAt = Number.NEGATIVE_INFINITY;
    for (let index = 0; index < outcomes.length; index += 1) {
      const item = outcomes[index];
      if (!item || item.routeActionId !== record.routeActionId) continue;
      const parsed = Date.parse(item.recordedAt);
      const at = Number.isFinite(parsed) ? parsed : Number.NEGATIVE_INFINITY;
      if (best < 0 || at > bestAt || (at === bestAt && index > best)) {
        best = index;
        bestAt = at;
      }
    }
    const chosen = best >= 0 ? outcomes[best] : undefined;
    if (chosen) found[unitId] = chosen.outcome;
  }
  return found;
}

function toActionLine(action: PlannedAction): ActionLine {
  const line: ActionLine = { actionId: action.actionId, kind: action.kind };
  if (action.serial !== undefined) line.serial = action.serial;
  if (action.targetIssueId !== undefined) line.targetIssueId = action.targetIssueId;
  return line;
}

function compareActionLines(a: ActionLine, b: ActionLine): number {
  const kind = compareText(a.kind, b.kind);
  if (kind !== 0) return kind;
  const serial = compareText(a.serial ?? '', b.serial ?? '');
  if (serial !== 0) return serial;
  return compareText(a.actionId, b.actionId);
}

function indexBy<T>(items: readonly T[], id: (item: T) => string): Map<string, T> {
  const map = new Map<string, T>();
  for (const item of items) {
    const key = id(item);
    if (!map.has(key)) map.set(key, item);
  }
  return map;
}

function sortedKeys(record: Record<string, unknown>): string[] {
  return Object.keys(record).sort(compareText);
}

function byUnitId(a: { unitId: string }, b: { unitId: string }): number {
  return compareText(a.unitId, b.unitId);
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareIssueId(a: string, b: string): number {
  const aDigits = /^\d+$/.test(a);
  const bDigits = /^\d+$/.test(b);
  if (aDigits && bDigits) {
    const aNum = BigInt(a);
    const bNum = BigInt(b);
    if (aNum < bNum) return -1;
    if (aNum > bNum) return 1;
    if (a.length !== b.length) return a.length - b.length;
    return 0;
  }
  return compareText(a, b);
}

export function formatGrouped(cents: number): string {
  const rounded = Math.round(Number.isFinite(cents) ? cents : 0);
  const sign = rounded < 0 ? '-' : '';
  const abs = Math.abs(rounded);
  const dollars = Math.floor(abs / 100);
  const rem = abs % 100;
  const grouped = dollars.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return rem === 0 ? `${sign}${grouped}` : `${sign}${grouped}.${String(rem).padStart(2, '0')}`;
}

function formatYmd(iso: string | undefined): string {
  if (!iso) return 'n/a';
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return 'n/a';
  const date = new Date(ms);
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
}

function addMs(iso: string, ms: number): string {
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) throw new Error('unparsable time');
  return new Date(parsed + ms).toISOString();
}
