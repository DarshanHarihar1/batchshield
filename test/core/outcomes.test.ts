import { describe, expect, it } from 'vitest';
import {
  applyResult,
  checkOutcome,
  decideUnit,
  openInvestigation,
  planInvestigation,
  type Investigation,
  type LedgerEntry,
  type OutcomeKind,
  type OutcomeRecord,
  type PlannedAction,
  type PlanResult,
  type Policy,
} from '../../src/core/index';
import { at, CONFIRMATIONS, confirm, INSTALL, LOTS, policy, RAWS, run, S, T } from './fixture';

const LOT = LOTS[0]!;

const planOf = (
  inv: Investigation,
  ledger: LedgerEntry[],
  extra = CONFIRMATIONS,
  active: Policy = policy,
  outcomes?: readonly OutcomeRecord[],
): PlanResult => {
  const ran = run(RAWS, extra);
  const decisions = ran.units.map(unit =>
    decideUnit(unit, unit.lot.status === 'RESOLVED' && unit.lot.lotId === LOT.lotId ? LOT : undefined, active, T),
  );
  return planInvestigation({
    investigation: inv,
    lot: LOT,
    policy: active,
    signal: ran.signal,
    units: ran.units,
    decisions,
    ledger,
    ...(outcomes ? { outcomes } : {}),
  });
};

const entry = (action: PlannedAction): LedgerEntry => ({
  actionId: action.actionId,
  investigationId: action.investigationId,
  kind: action.kind,
  actionDigest: action.actionDigest,
  status: 'APPLIED',
  actor: action.executionAs,
  targetIssueId: action.targetIssueId,
  attempts: 1,
  updatedAt: T,
});

const execute = (inv: Investigation, actions: PlannedAction[], ledger: LedgerEntry[]): Investigation => {
  let next = inv;
  for (const action of actions) {
    const id = `art-${ledger.length + 1}`;
    ledger.push(entry(action));
    next = applyResult(next, action, { id }, T);
  }
  return next;
};

const routed = () => {
  const seed = run(RAWS, CONFIRMATIONS);
  const ledger: LedgerEntry[] = [];
  let inv = openInvestigation(INSTALL, LOT, seed.signal, T);
  const first = planOf(inv, ledger);
  inv = execute(inv, [...first.automatic, ...first.remedy], ledger);
  return { seed, ledger, inv };
};

const outcome = (
  inv: Investigation,
  unitId: string,
  routeActionId: string,
  kind: OutcomeKind,
  recordedAt: string,
): OutcomeRecord => ({
  investigationId: inv.investigationId,
  unitId,
  serial: inv.guidance[unitId]?.serial ?? '',
  routeActionId,
  outcome: kind,
  recordedBy: 'admin',
  recordedAt,
});

describe('outcomes', () => {
  it('sums confirmed money from the latest repaired-with-kit outcome on the current route', () => {
    const { inv, ledger } = routed();
    const records = Object.values(inv.guidance);
    const u1 = records.find(record => record.serial === S('00412'));
    const u2 = records.find(record => record.serial === S('00415'));
    const u3 = records.find(record => record.serial === S('00417'));
    if (!u1 || !u2 || !u3) throw new Error('expected three routed units');

    const bare = planOf(inv, ledger);
    const marked = planOf(inv, ledger, CONFIRMATIONS, policy, [
      outcome(inv, u1.unitId, u1.routeActionId, 'REPLACEMENT_REQUIRED', T),
      outcome(inv, u1.unitId, u1.routeActionId, 'REPAIRED_WITH_KIT', T),
      outcome(inv, u2.unitId, u2.routeActionId, 'REPAIRED_WITH_KIT', T),
      outcome(inv, u3.unitId, u3.routeActionId, 'REPAIRED_WITH_KIT', T),
      outcome(inv, u3.unitId, u3.routeActionId, 'UNRESOLVED', at(1)),
    ]);

    expect(marked.outcomes[u1.unitId]).toBe('REPAIRED_WITH_KIT');
    expect(marked.outcomes[u2.unitId]).toBe('REPAIRED_WITH_KIT');
    expect(marked.outcomes[u3.unitId]).toBe('UNRESOLVED');
    expect(marked.money.confirmedCents).toBe(u1.estimateCents + u2.estimateCents);
    expect(bare.money.confirmedCents).toBe(0);
    expect(bare.outcomes).toEqual({});
    expect(checkOutcome({ investigation: inv, plan: marked, unitId: u1.unitId, outcome: 'REPAIRED_WITH_KIT' })).toEqual({
      ok: true,
      routeActionId: u1.routeActionId,
      serial: u1.serial,
    });
  });

  it('leaves digests and actions unchanged when outcomes are recorded', () => {
    const { inv, ledger } = routed();
    const record = Object.values(inv.guidance)[0];
    if (!record) throw new Error('expected guidance');
    const bare = planOf(inv, ledger);
    const marked = planOf(inv, ledger, CONFIRMATIONS, policy, [
      outcome(inv, record.unitId, record.routeActionId, 'REPAIRED_WITH_KIT', T),
    ]);
    expect(marked.automatic).toEqual(bare.automatic);
    expect(marked.remedy).toEqual(bare.remedy);
    expect(marked.evidenceDigest).toBe(bare.evidenceDigest);
    expect(marked.actionsDigest).toBe(bare.actionsDigest);
    expect(marked.blocked).toEqual(bare.blocked);
    expect(marked.money.confirmedCents).toBe(record.estimateCents);
    expect(bare.money.confirmedCents).toBe(0);
  });

  it('ignores an outcome recorded against an older routing cycle', () => {
    const { inv: opened, ledger } = routed();
    let inv = opened;
    const unitId = Object.values(inv.guidance).find(record => record.serial === S('00412'))?.unitId;
    if (!unitId) throw new Error('expected 00412');
    const oldRoute = inv.guidance[unitId]!.routeActionId;
    const revised: Policy = { ...policy, revision: '2.2' };
    const review = planOf(inv, ledger, CONFIRMATIONS, revised);
    inv = execute(inv, review.remedy, ledger);
    const again = planOf(inv, ledger, CONFIRMATIONS, revised);
    inv = execute(inv, again.remedy, ledger);
    const newRoute = inv.guidance[unitId]!.routeActionId;
    expect(newRoute).not.toBe(oldRoute);

    const onlyOld = planOf(inv, ledger, CONFIRMATIONS, revised, [
      outcome(inv, unitId, oldRoute, 'REPAIRED_WITH_KIT', at(5)),
    ]);
    expect(onlyOld.guidance[unitId]).toBe('ACTIVE');
    expect(onlyOld.outcomes[unitId]).toBeUndefined();
    expect(onlyOld.money.confirmedCents).toBe(0);

    const both = planOf(inv, ledger, CONFIRMATIONS, revised, [
      outcome(inv, unitId, oldRoute, 'REPAIRED_WITH_KIT', at(5)),
      outcome(inv, unitId, newRoute, 'REPLACEMENT_REQUIRED', T),
    ]);
    expect(both.outcomes[unitId]).toBe('REPLACEMENT_REQUIRED');
    expect(both.money.confirmedCents).toBe(0);
  });

  it('does not count an under-review unit and rejects the outcome', () => {
    const { seed, inv, ledger } = routed();
    const under = Object.values(inv.guidance).find(record => record.serial === S('00415'));
    const active = Object.values(inv.guidance).find(record => record.serial === S('00412'));
    if (!under || !active) throw new Error('expected routed units');
    const previous = CONFIRMATIONS.find(item => item.issueId === '20002' && item.key === 'PHYSICAL_DAMAGE');
    if (!previous) throw new Error('missing damage evidence');
    const damage = { ...confirm(2, 'PHYSICAL_DAMAGE', true), supersedes: [previous.evidenceId] };
    const extra = [...CONFIRMATIONS, damage];
    const planned = planOf(inv, ledger, extra, policy, [
      outcome(inv, under.unitId, under.routeActionId, 'REPAIRED_WITH_KIT', T),
      outcome(inv, active.unitId, active.routeActionId, 'REPAIRED_WITH_KIT', T),
    ]);
    expect(planned.guidance[under.unitId]).toBe('UNDER_REVIEW');
    expect(planned.outcomes[under.unitId]).toBeUndefined();
    expect(planned.outcomes[active.unitId]).toBe('REPAIRED_WITH_KIT');
    expect(planned.money.confirmedCents).toBe(active.estimateCents);
    expect(
      checkOutcome({ investigation: inv, plan: planned, unitId: under.unitId, outcome: 'REPAIRED_WITH_KIT' }),
    ).toEqual({ ok: false, reason: 'NOT_ACTIVE' });
    expect(seed.bySerial(S('00415')).unitId).toBe(under.unitId);
  });

  it('rejects a unit with no guidance record', () => {
    const { seed, inv, ledger } = routed();
    const planned = planOf(inv, ledger);
    const excluded = seed.bySerial(S('00421'));
    expect(planned.guidance[excluded.unitId]).toBeUndefined();
    expect(
      checkOutcome({ investigation: inv, plan: planned, unitId: excluded.unitId, outcome: 'UNRESOLVED' }),
    ).toEqual({ ok: false, reason: 'NO_GUIDANCE' });
  });

  it('rejects an outcome that is not one of the three kinds', () => {
    const { inv, ledger } = routed();
    const record = Object.values(inv.guidance)[0];
    if (!record) throw new Error('expected guidance');
    const planned = planOf(inv, ledger);
    expect(checkOutcome({ investigation: inv, plan: planned, unitId: record.unitId, outcome: 'REPAIRED' })).toEqual({
      ok: false,
      reason: 'BAD_OUTCOME',
    });
  });

  it('keeps no trouble found on the unit and out of applied and realised money', () => {
    const { inv, ledger } = routed();
    const records = Object.values(inv.guidance);
    const clear = records.find(record => record.serial === S('00412'));
    const repaired = records.find(record => record.serial === S('00415'));
    if (!clear || !repaired) throw new Error('expected routed units');
    const marked = planOf(inv, ledger, CONFIRMATIONS, policy, [
      outcome(inv, clear.unitId, clear.routeActionId, 'NO_TROUBLE_FOUND', T),
      outcome(inv, repaired.unitId, repaired.routeActionId, 'REPAIRED_WITH_KIT', T),
    ]);
    expect(marked.outcomes[clear.unitId]).toBe('NO_TROUBLE_FOUND');
    expect(marked.outcomes[repaired.unitId]).toBe('REPAIRED_WITH_KIT');
    const activeSum = records
      .filter(record => marked.guidance[record.unitId] === 'ACTIVE')
      .reduce((sum, record) => sum + record.estimateCents, 0);
    expect(marked.money.appliedCents).toBe(activeSum - clear.estimateCents);
    expect(marked.money.confirmedCents).toBe(repaired.estimateCents);
    expect(checkOutcome({
      investigation: inv,
      plan: marked,
      unitId: clear.unitId,
      outcome: 'NO_TROUBLE_FOUND',
    })).toEqual({ ok: true, routeActionId: clear.routeActionId, serial: clear.serial });
  });
});
