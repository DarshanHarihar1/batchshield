import {
  EVIDENCE_LABEL,
  formatGrouped,
  type Lot,
  type Proposal,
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

export type LotStatusResult = {
  ok: true;
  lots: LotStatusLot[];
  message: string;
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

async function oneLot(deps: AppDeps, world: World, lot: Lot, signal: SignalCalculation): Promise<LotStatusLot> {
  const ids = issueIdsInLot(world, lot.lotId, false);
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
  const lots: LotStatusLot[] = [];
  for (const lot of selected) {
    const signal = world.signals.find((item) => item.lotId === lot.lotId);
    if (!signal) continue;
    lots.push(await oneLot(deps, world, lot, signal));
  }
  return { ok: true, lots, message: messageFor(lots) };
}
