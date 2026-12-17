import { randomUUID } from 'node:crypto';
import { checkOutcome, normalizeSerial, type OutcomeKind, type OutcomeRecord } from '../core/index';
import type { AppDeps } from './deps';
import { loadWorld, planPair, seesEveryUnitIssue, type World } from './recompute';

const LOCK_TRIES = 25;
const LOCK_GAP_MS = 20;

export type OutcomeResult =
  | { ok: true }
  | { ok: false; reason: 'NOT_VISIBLE' | 'NO_GUIDANCE' | 'NOT_ACTIVE' | 'BAD_OUTCOME' | 'NO_INVESTIGATION' | 'BUSY' };

function pause(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function latestOutcome(outcomes: readonly OutcomeRecord[], unitId: string, routeActionId: string): OutcomeRecord | undefined {
  let best: OutcomeRecord | undefined;
  let bestAt = '';
  let bestIndex = -1;
  for (let index = 0; index < outcomes.length; index += 1) {
    const record = outcomes[index];
    if (!record || record.unitId !== unitId || record.routeActionId !== routeActionId) continue;
    if (!best || record.recordedAt > bestAt || (record.recordedAt === bestAt && index > bestIndex)) {
      best = record;
      bestAt = record.recordedAt;
      bestIndex = index;
    }
  }
  return best;
}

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
  const lockId = investigation.investigationId;
  for (let attempt = 0; attempt < LOCK_TRIES; attempt += 1) {
    const owner = randomUUID();
    const got = await deps.acquireLock(lockId, owner, deps.nowMs());
    if (got === 'BUSY') {
      const current = await deps.listOutcomes(lockId);
      if (latestOutcome(current, unit.unitId, verdict.routeActionId)?.outcome === outcome) return { ok: true };
      await pause(LOCK_GAP_MS);
      continue;
    }
    try {
      const current = await deps.listOutcomes(lockId);
      if (latestOutcome(current, unit.unitId, verdict.routeActionId)?.outcome === outcome) return { ok: true };
      await deps.putOutcome({
        investigationId: lockId,
        unitId: unit.unitId,
        serial: verdict.serial,
        routeActionId: verdict.routeActionId,
        outcome,
        recordedBy: accountId,
        recordedAt: new Date(deps.nowMs()).toISOString(),
      });
      return { ok: true };
    } finally {
      await deps.releaseLock(lockId, owner);
    }
  }
  const last = await deps.listOutcomes(lockId);
  if (latestOutcome(last, unit.unitId, verdict.routeActionId)?.outcome === outcome) return { ok: true };
  return { ok: false, reason: 'BUSY' };
}
