import { describe, expect, it } from 'vitest';
import {
  EVIDENCE_KEYS,
  computeSignal,
  type EffectiveEvidence,
  type EvidenceKey,
  type EvidenceValue,
  type Lot,
  type SignalCalculation,
  type Unit,
  type UnitConflict,
} from '../../src/core/index';

const T = '2026-12-17T12:00:00.000Z';
const DAY = 86_400_000;
const at = (days: number) => new Date(Date.parse(T) + days * DAY).toISOString();

const lot = (over: Partial<Lot> = {}): Lot => ({
  lotId: 'B26-09',
  revision: 'r1',
  product: 'Charger',
  componentFamily: 'relay-module',
  shippedUnits: 5,
  shipStart: at(-200),
  baselineRatePerWindow: 0.25,
  windowDays: 90,
  countRule: { faultCodes: ['E-RLY-07'] },
  unitReplacementCents: 1,
  fieldKitCents: 1,
  source: 'test',
  effectiveDate: T,
  importedBy: 'admin',
  importedAt: T,
  ...over,
});

const effects = (
  values: Partial<Record<EvidenceKey, { status: EffectiveEvidence['status']; value?: EvidenceValue }>>,
): EffectiveEvidence[] =>
  EVIDENCE_KEYS.map(key => {
    const row = values[key];
    const status = row?.status ?? 'MISSING';
    const result: EffectiveEvidence = {
      key,
      status,
      evidenceIds: status === 'MISSING' ? [] : [`e-${key}`],
      issueIds: status === 'MISSING' ? [] : ['1'],
    };
    if ((status === 'CONFIRMED' || status === 'UNCONFIRMED') && row?.value !== undefined) result.value = row.value;
    return result;
  });

const unit = (over: Partial<Unit> = {}): Unit => ({
  unitId: 'u1',
  serial: 'SN-1',
  lot: { status: 'RESOLVED', lotId: 'B26-09', method: 'BATCH' },
  observedAt: at(-1),
  issueIds: ['1'],
  ticketKeys: ['R-1'],
  canonicalIssueId: '1',
  evidenceIds: [],
  effectiveEvidence: effects({ FAULT_CODE: { status: 'CONFIRMED', value: 'E-RLY-07' } }),
  conflicts: [],
  ...over,
});

const counted = (id: string, days: number, over: Partial<Unit> = {}) => unit({ unitId: id, serial: id, observedAt: at(days), ...over });

describe('signal', () => {
  it('clamps exposure and computes the unrounded expected count', () => {
    const partial = computeSignal(lot({ shippedUnits: 120, baselineRatePerWindow: 0.005, windowDays: 90, shipStart: at(-45) }), [], T);
    expect(partial.exposureDays).toBe(45);
    expect(partial.expectedCount).toBeCloseTo(0.3, 10);
    expect(partial.windowStart).toBe(at(-90));
    expect(partial.checkedAt).toBe(T);
    expect(partial.lotRevision).toBe('r1');

    const capped = computeSignal(lot({ shipStart: at(-200), windowDays: 90 }), [], T);
    expect(capped.exposureDays).toBe(90);
    const future = computeSignal(lot({ shipStart: at(5) }), [], T);
    expect(future.exposureDays).toBe(0);

    const unrounded = computeSignal(
      lot({ shippedUnits: 120, baselineRatePerWindow: 0.005, windowDays: 90, shipStart: at(-110) }),
      [counted('a', -4), counted('b', -3), counted('c', -2), counted('d', -1), counted('e', 0)],
      T,
    );
    expect(unrounded.expectedCount).toBeCloseTo(0.6, 10);
    expect(unrounded.multiplier).toBeCloseTo(unrounded.n / unrounded.expectedCount!, 10);
    expect(unrounded.multiplier!.toFixed(1)).toBe('8.3');
    expect(unrounded.multiplier).not.toBe(8.3);
  });

  it('is suspected only when n is at least 3 and the multiplier is at least 3', () => {
    const onThreshold = computeSignal(
      lot({ shippedUnits: 2, baselineRatePerWindow: 0.5, windowDays: 10, shipStart: at(-10) }),
      [counted('a', -3), counted('b', -2), counted('c', -1)],
      T,
    );
    expect(onThreshold.expectedCount).toBe(1);
    expect(onThreshold.multiplier).toBe(3);
    expect(onThreshold.status).toBe('SUSPECTED');

    const under = computeSignal(
      lot({ shippedUnits: 4, baselineRatePerWindow: 0.5, windowDays: 10, shipStart: at(-10) }),
      [counted('a', -3), counted('b', -2), counted('c', -1)],
      T,
    );
    expect(under.expectedCount).toBe(2);
    expect(under.multiplier).toBe(1.5);
    expect(under.status).toBe('NORMAL');

    const few = computeSignal(
      lot({ shippedUnits: 1, baselineRatePerWindow: 0.5, windowDays: 10, shipStart: at(-10) }),
      [counted('a', -2), counted('b', -1)],
      T,
    );
    expect(few.n).toBe(2);
    expect(few.multiplier).toBe(4);
    expect(few.status).toBe('NORMAL');
  });

  it('treats a binary 3× as suspected when the division lands just under 3', () => {
    const units = Array.from({ length: 165 }, (_, index) => counted(`n${index}`, -1));
    const edge = computeSignal(
      lot({ shippedUnits: 50, baselineRatePerWindow: 1.1, windowDays: 30, shipStart: at(-30) }),
      units,
      T,
    );
    expect(edge.n).toBe(165);
    expect(edge.expectedCount).toBeCloseTo(55, 8);
    expect(edge.status).toBe('SUSPECTED');
    expect(edge.multiplier).toBeGreaterThanOrEqual(3);
  });

  it('counts fault matches that are confirmed or unconfirmed, and all-rule units with no fault', () => {
    const units = [
      counted('confirmed', -5, { effectiveEvidence: effects({ FAULT_CODE: { status: 'CONFIRMED', value: 'E-RLY-07' } }) }),
      counted('open', -4, { effectiveEvidence: effects({ FAULT_CODE: { status: 'UNCONFIRMED', value: 'E-RLY-07' } }) }),
      counted('other', -3, { effectiveEvidence: effects({ FAULT_CODE: { status: 'UNCONFIRMED', value: 'E-OTHER' } }) }),
      counted('conflict', -2, { effectiveEvidence: effects({ FAULT_CODE: { status: 'CONFLICT' } }) }),
      counted('missing', -1, { effectiveEvidence: effects({}) }),
    ];
    const fault = computeSignal(lot(), units, T);
    expect(fault.countedUnitIds).toEqual(['confirmed', 'open']);
    expect(fault.countRuleKey).toBe('E-RLY-07');

    const joined = computeSignal(lot({ countRule: { faultCodes: ['B', 'A'] } }), units, T);
    expect(joined.countRuleKey).toBe('B+A');
    expect(joined.n).toBe(0);

    const all = computeSignal(lot({ countRule: { all: true } }), [counted('bare', -1, { effectiveEvidence: effects({}) })], T);
    expect(all.countRuleKey).toBe('ALL');
    expect(all.n).toBe(1);
  });

  it('keeps excluded and replaced units, and drops lot, identity, window, and other-lot units', () => {
    const excluded = counted('excluded', -2, {
      effectiveEvidence: effects({
        FAULT_CODE: { status: 'CONFIRMED', value: 'E-RLY-07' },
        INSTALLER_CERTIFIED: { status: 'CONFIRMED', value: false },
        REPLACEMENT_SHIPPED: { status: 'CONFIRMED', value: true },
      }),
    });
    const evidenceConflict = counted('evidence', -3, {
      conflicts: [{ kind: 'EVIDENCE', key: 'PHYSICAL_DAMAGE', evidenceIds: ['e'], reason: 'PHYSICAL_DAMAGE conflict' }],
    });
    const identity: UnitConflict = { kind: 'IDENTITY', evidenceIds: [], reason: 'identity' };
    const lotConflict: UnitConflict = { kind: 'LOT', evidenceIds: [], reason: 'lot' };
    const units = [
      excluded,
      evidenceConflict,
      counted('identity', -4, { conflicts: [identity] }),
      counted('lot-flag', -5, { conflicts: [lotConflict] }),
      counted('other-lot', -6, { lot: { status: 'RESOLVED', lotId: 'OTHER', method: 'BATCH' } }),
      counted('unknown', -7, { lot: { status: 'UNKNOWN', reason: 'no matching lot' } }),
      counted('edge', -90),
      counted('just-out', -90, { observedAt: new Date(Date.parse(at(-90)) - 1).toISOString() }),
      counted('now', 0),
      counted('future', 0, { observedAt: new Date(Date.parse(T) + 1).toISOString() }),
    ];
    const signal = computeSignal(lot({ shippedUnits: 2, baselineRatePerWindow: 0.5 }), units, T);
    expect(signal.countedUnitIds).toEqual(['edge', 'evidence', 'excluded', 'now']);
    expect(signal.firstReportAt).toBe(at(-90));
  });

  it('sorts counted ids by observed time then unit id', () => {
    const signal = computeSignal(
      lot(),
      [counted('b', -1), counted('c', -1), counted('a', -1), counted('z', -5)],
      T,
    );
    expect(signal.countedUnitIds).toEqual(['z', 'a', 'b', 'c']);
  });

  it('marks the observed time where the running ratio first reaches 3', () => {
    const flat = lot({ shippedUnits: 5, baselineRatePerWindow: 0.25, windowDays: 90, shipStart: at(-200) });
    const four = [counted('u1', -10), counted('u2', -8), counted('u3', -6), counted('u4', -4)];
    const crossedLater = computeSignal(flat, four, T);
    expect(crossedLater.expectedCount).toBe(1.25);
    expect(crossedLater.thresholdCrossedAt).toBe(at(-4));
    expect(crossedLater.status).toBe('SUSPECTED');

    const early = computeSignal(lot({ shippedUnits: 2, baselineRatePerWindow: 0.5 }), [counted('u1', -9), counted('u2', -5), counted('u3', -1)], T);
    expect(early.thresholdCrossedAt).toBe(at(-1));

    const never = computeSignal(
      lot({ shippedUnits: 4, baselineRatePerWindow: 0.5 }),
      [counted('u1', -3), counted('u2', -2), counted('u3', -1)],
      T,
    );
    expect(never.thresholdCrossedAt).toBeUndefined();
    expect(never.status).toBe('NORMAL');

    const historical = computeSignal(
      lot({ shippedUnits: 100, baselineRatePerWindow: 0.05, windowDays: 100, shipStart: at(-100) }),
      [counted('a', -99), counted('b', -99), counted('c', -99)],
      T,
    );
    expect(historical.status).toBe('NORMAL');
    expect(historical.multiplier).toBeCloseTo(0.6, 10);
    expect(historical.thresholdCrossedAt).toBe(at(-99));

    const two = computeSignal(lot({ shippedUnits: 1, baselineRatePerWindow: 0.5, windowDays: 10, shipStart: at(-10) }), [counted('a', -2), counted('b', -1)], T);
    expect(two.thresholdCrossedAt).toBeUndefined();
  });

  it('returns insufficient data without dropping the count', () => {
    const units = [counted('a', 0), counted('b', 0)];
    const cases: { name: string; sample: Lot; reason: string }[] = [
      { name: 'shipped', sample: lot({ shippedUnits: 0 }), reason: 'shippedUnits <= 0' },
      { name: 'baseline', sample: lot({ baselineRatePerWindow: 0 }), reason: 'baselineRatePerWindow <= 0' },
      { name: 'window', sample: lot({ windowDays: 0 }), reason: 'windowDays <= 0' },
      { name: 'date', sample: lot({ shipStart: 'not-a-date' }), reason: 'unparsable shipStart' },
      { name: 'future', sample: lot({ shipStart: new Date(Date.parse(T) + 1).toISOString() }), reason: 'shipStart after now' },
      { name: 'zero', sample: lot({ shipStart: T, shippedUnits: 2, baselineRatePerWindow: 0.5 }), reason: 'expectedCount <= 0' },
    ];
    for (const entry of cases) {
      const signal: SignalCalculation = computeSignal(entry.sample, units, T);
      expect(signal.status, entry.name).toBe('INSUFFICIENT_DATA');
      expect(signal.insufficientReason, entry.name).toBe(entry.reason);
      expect(signal.expectedCount, entry.name).toBeNull();
      expect(signal.multiplier, entry.name).toBeNull();
      expect(signal.n, entry.name).toBe(2);
      expect(signal.countedUnitIds, entry.name).toEqual(['a', 'b']);
    }
    expect(computeSignal(lot({ shippedUnits: -1, shipStart: 'not-a-date' }), [], T).insufficientReason).toBe('shippedUnits <= 0');
  });
});
