import { checkOutcome, normalizeSerial, type OutcomeKind } from '../core/index';
import type { AppDeps } from './deps';
import { loadWorld, planPair, seesEveryUnitIssue, type World } from './recompute';

export type OutcomeResult =
  | { ok: true }
  | { ok: false; reason: 'NOT_VISIBLE' | 'NO_GUIDANCE' | 'NOT_ACTIVE' | 'BAD_OUTCOME' | 'NO_INVESTIGATION' };

function lotIdForIssue(world: World, issueId: string): string | undefined {
  const owned = world.units.find((unit) => unit.issueIds.includes(issueId));
  if (owned && owned.lot.status === 'RESOLVED') return owned.lot.lotId;
  return world.unresolved.find((item) => item.issueId === issueId)?.lotId;
}

export async function recordOutcome(
  input: { serial: unknown; outcome: unknown },
  issueId: string,
  accountId: string,
  deps: AppDeps,
): Promise<OutcomeResult> {
  if (!issueId) return { ok: false, reason: 'NO_INVESTIGATION' };
  const world = await loadWorld(deps, deps.nowMs());
  if (!world) return { ok: false, reason: 'NO_INVESTIGATION' };
  const lotId = lotIdForIssue(world, issueId);
  if (!lotId) return { ok: false, reason: 'NO_INVESTIGATION' };
  const investigationId = await deps.getOpenInvestigationId(lotId);
  const investigation = investigationId ? await deps.getInvestigation(investigationId) : undefined;
  if (!investigation || investigation.status !== 'OPEN') return { ok: false, reason: 'NO_INVESTIGATION' };

  if (!(await seesEveryUnitIssue(deps, world, lotId))) return { ok: false, reason: 'NOT_VISIBLE' };

  const serial = normalizeSerial(input.serial);
  const unit = serial
    ? world.units.find((item) => item.serial === serial && item.lot.status === 'RESOLVED' && item.lot.lotId === lotId)
    : undefined;
  const ledger = await deps.listLedger(investigation.investigationId);
  const outcomes = await deps.listOutcomes(investigation.investigationId);
  const paired = planPair(world, investigation, ledger, outcomes);
  if (!paired) return { ok: false, reason: 'NO_INVESTIGATION' };

  const verdict = checkOutcome({
    investigation,
    plan: paired.plan,
    unitId: unit?.unitId ?? '',
    outcome: input.outcome,
  });
  if (!verdict.ok) return { ok: false, reason: verdict.reason };
  if (!unit) return { ok: false, reason: 'NO_GUIDANCE' };
  const kind = input.outcome;
  if (
    kind !== 'REPAIRED_WITH_KIT' &&
    kind !== 'REPLACEMENT_REQUIRED' &&
    kind !== 'UNRESOLVED' &&
    kind !== 'NO_TROUBLE_FOUND'
  ) {
    return { ok: false, reason: 'BAD_OUTCOME' };
  }
  const outcome: OutcomeKind = kind;
  await deps.putOutcome({
    investigationId: investigation.investigationId,
    unitId: unit.unitId,
    serial: verdict.serial,
    routeActionId: verdict.routeActionId,
    outcome,
    recordedBy: accountId,
    recordedAt: new Date(deps.nowMs()).toISOString(),
  });
  return { ok: true };
}
