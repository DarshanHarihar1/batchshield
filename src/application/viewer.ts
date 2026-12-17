import {
  buildUnits,
  decideUnit,
  diffProposals,
  ticketEvidence,
  type ActionLine,
  type EvidenceItem,
  type EvidenceKey,
  type EvidenceValue,
  type GuidanceView,
  type Lot,
  type OutcomeKind,
  type PlanResult,
  type PlannedAction,
  type Policy,
  type Proposal,
  type ReasonCode,
  type Unit,
  type UnitState,
} from '../core/index';
import type { TicketRecord } from './ingest-ticket';
import type { AppDeps } from './deps';
import {
  issueIdsInLot,
  loadWorld,
  planPair,
  recompute,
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
};

export type PanelUnit = {
  serial: string;
  ticketKeys: string[];
  canonicalIssueId: string;
  state: UnitState;
  reasonCodes: ReasonCode[];
  missingKeys: EvidenceKey[];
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
};

export type PanelView =
  | {
      partial: true;
      visibleCount: number;
      totalCount: number;
      units: PartialUnit[];
      canApprove: false;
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

function partialUnits(world: World, lotId: string, visible: Set<string>): PartialUnit[] {
  const tickets = world.tickets.filter((record) => visible.has(record.ticket.issueId));
  const extra = world.extra.filter((item) => visible.has(item.issueId));
  const built = buildUnits(tickets.map((record) => record.ticket), extra, world.lots, world.installationId);
  const lot = world.lots.find((item) => item.lotId === lotId);
  const policy = lot ? world.policies.get(lot.componentFamily) : undefined;
  const rows: PartialUnit[] = [];
  for (const unit of built.units) {
    if (unit.lot.status !== 'RESOLVED' || unit.lot.lotId !== lotId) continue;
    const decision = decideUnit(unit, lot, policy, world.nowIso);
    rows.push({ serial: unit.serial, state: decision.state, missingKeys: decision.missingKeys });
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
    return {
      partial: true,
      visibleCount,
      totalCount: all.length,
      units: partialUnits(world, lotId, visible),
      canApprove: false,
    };
  }

  return fullViewOf(deps, world, view, lot, signal, accountId);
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
  if (!owned) return { partial: false, state: 'NO_SIGNAL', signal: summary, unit: null };
  const visible = await deps.visibleIssueIds(owned.issueIds);
  if (!visible.has(issueId)) return { partial: false, state: 'NO_SIGNAL', signal: summary, unit: null };
  const tickets = world.tickets.filter((record) => visible.has(record.ticket.issueId) && owned.issueIds.includes(record.ticket.issueId));
  const extra = world.extra.filter((item) => visible.has(item.issueId) && owned.issueIds.includes(item.issueId));
  const built = buildUnits(tickets.map((record) => record.ticket), extra, world.lots, world.installationId);
  const unit = built.units.find((item) => item.issueIds.includes(issueId));
  if (!unit) return { partial: false, state: 'NO_SIGNAL', signal: summary, unit: null };
  const policy = lot ? world.policies.get(lot.componentFamily) : undefined;
  const decision = decideUnit(unit, lot, policy, world.nowIso);
  return {
    partial: false,
    state: 'NO_SIGNAL',
    signal: summary,
    unit: { serial: unit.serial, state: decision.state, missingKeys: decision.missingKeys, ticketKeys: unit.ticketKeys },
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

  const decisionById = new Map(world.decisions.map((decision) => [decision.unitId, decision]));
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
        canRecordOutcome: guidance === 'ACTIVE',
        evidence: evidenceRows(unit, world.tickets, world.extra),
      };
      if (decision.exclusion) row.exclusionLabel = decision.exclusion.label;
      if (guidance) row.guidance = guidance;
      if (outcome) row.outcome = outcome;
      return [row];
    });

  const previews: ActionPreview[] = (canContinue ? runnable : plan.remedy).map((action) => ({
    actionId: action.actionId,
    kind: action.kind,
    serial: action.serial ?? null,
    targetTicketKey: ticketKey(world, action.targetIssueId),
    visibility: action.visibility,
    summary: action.summary ?? null,
    body: action.body,
  }));

  const siblings = siblingLots(world, lot).map((item) => ({
    lotId: item.lotId,
    n: item.n,
    shipped: item.shippedUnits,
    multiplier: item.multiplier,
    status: item.status,
  }));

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

  return {
    partial: false,
    state: 'INVESTIGATION',
    busy,
    investigationId: investigation.investigationId,
    investigationKey,
    safetyReviewKey,
    policyTitle: policy?.sopTitle ?? '',
    policyRevision: policy?.revision ?? '',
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
  };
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
