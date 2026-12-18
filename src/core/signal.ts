import type { ISODateTime, Lot, SignalCalculation, Unit } from './types';

const DAY_MS = 86_400_000;

export function computeSignal(lot: Lot, units: readonly Unit[], now: ISODateTime): SignalCalculation {
  const insufficientReason = insufficient(lot, now);
  const exposure = exposureDaysAt(lot, now);
  const expected = insufficientReason ? null : expectedCountAt(lot, now);
  const counted = countedUnits(lot, units, now);
  const multiplier = expected !== null && expected > 0 ? stableRatio(counted.length, expected) : null;
  const status: SignalCalculation['status'] = insufficientReason
    ? 'INSUFFICIENT_DATA'
    : counted.length >= 3 && multiplier !== null && multiplier >= 3
      ? 'SUSPECTED'
      : 'NORMAL';

  let thresholdCrossedAt: string | undefined;
  for (let k = 3; k <= counted.length; k++) {
    const unit = counted[k - 1];
    if (!unit) break;
    const expectedAt = expectedCountAt(lot, unit.observedAt);
    if (expectedAt !== null && expectedAt > 0 && stableRatio(k, expectedAt) >= 3) {
      thresholdCrossedAt = unit.observedAt;
      break;
    }
  }

  const result: SignalCalculation = {
    status,
    lotId: lot.lotId,
    lotRevision: lot.revision,
    countRuleKey: 'all' in lot.countRule ? 'ALL' : lot.countRule.faultCodes.join('+'),
    windowStart: shiftIso(now, -lot.windowDays * DAY_MS),
    checkedAt: now,
    n: counted.length,
    shippedUnits: lot.shippedUnits,
    exposureDays: exposure ?? 0,
    baselineRatePerWindow: lot.baselineRatePerWindow,
    expectedCount: expected,
    multiplier: status === 'INSUFFICIENT_DATA' ? null : multiplier,
    countedUnitIds: counted.map(unit => unit.unitId),
  };
  const first = counted[0];
  if (first) result.firstReportAt = first.observedAt;
  if (thresholdCrossedAt) result.thresholdCrossedAt = thresholdCrossedAt;
  if (insufficientReason) result.insufficientReason = insufficientReason;
  return result;
}

function insufficient(lot: Lot, now: ISODateTime): string | undefined {
  if (!(lot.shippedUnits > 0)) return 'shippedUnits <= 0';
  if (!(lot.baselineRatePerWindow > 0)) return 'baselineRatePerWindow <= 0';
  if (!(lot.windowDays > 0)) return 'windowDays <= 0';
  const ship = Date.parse(lot.shipStart);
  const at = Date.parse(now);
  if (!Number.isFinite(ship)) return 'unparsable shipStart';
  if (Number.isFinite(at) && ship > at) return 'shipStart after now';
  const expected = expectedCountAt(lot, now);
  if (expected === null || !(expected > 0)) return 'expectedCount <= 0';
  return undefined;
}

function countedUnits(lot: Lot, units: readonly Unit[], now: ISODateTime): Unit[] {
  const start = Date.parse(shiftIso(now, -lot.windowDays * DAY_MS));
  const end = Date.parse(now);
  return units
    .filter(unit => inSignal(lot, unit, start, end))
    .slice()
    .sort((a, b) => {
      const time = instant(a.observedAt) - instant(b.observedAt);
      if (time !== 0) return time;
      return a.unitId < b.unitId ? -1 : a.unitId > b.unitId ? 1 : 0;
    });
}

function inSignal(lot: Lot, unit: Unit, windowStart: number, now: number): boolean {
  if (unit.lot.status !== 'RESOLVED' || unit.lot.lotId !== lot.lotId) return false;
  if (unit.conflicts.some(conflict => conflict.kind === 'LOT' || conflict.kind === 'IDENTITY')) return false;
  const observed = Date.parse(unit.observedAt);
  if (!Number.isFinite(observed) || !Number.isFinite(windowStart) || !Number.isFinite(now)) return false;
  if (observed < windowStart || observed > now) return false;
  return matchesRule(lot, unit);
}

function matchesRule(lot: Lot, unit: Unit): boolean {
  if ('all' in lot.countRule) return true;
  const fault = unit.effectiveEvidence.find(item => item.key === 'FAULT_CODE');
  if (!fault || (fault.status !== 'CONFIRMED' && fault.status !== 'UNCONFIRMED')) return false;
  return typeof fault.value === 'string' && lot.countRule.faultCodes.includes(fault.value);
}

/**
 * (shipped * rate * exposure) / window is not always exact.
 * 165 / 55.00000000000001 is 2.9999999999999996, which is a 3× rate.
 * Snap only when the ratio is already within a billionth of an integer.
 */
export function stableRatio(count: number, expected: number): number {
  const raw = count / expected;
  const nearest = Math.round(raw);
  if (nearest > 0 && Math.abs(raw - nearest) <= 1e-9 * nearest) return nearest;
  return raw;
}

function expectedCountAt(lot: Lot, at: ISODateTime): number | null {
  if (!(lot.shippedUnits > 0) || !(lot.baselineRatePerWindow > 0) || !(lot.windowDays > 0)) return null;
  const exposure = exposureDaysAt(lot, at);
  if (exposure === null) return null;
  return (lot.shippedUnits * lot.baselineRatePerWindow * exposure) / lot.windowDays;
}

function exposureDaysAt(lot: Lot, at: ISODateTime): number | null {
  const nowMs = Date.parse(at);
  const shipMs = Date.parse(lot.shipStart);
  if (!Number.isFinite(nowMs) || !Number.isFinite(shipMs)) return null;
  const days = (nowMs - shipMs) / DAY_MS;
  const cap = lot.windowDays > 0 ? lot.windowDays : 0;
  return clamp(days, 0, cap);
}

function clamp(value: number, min: number, max: number): number {
  if (max < min) return min;
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

function shiftIso(iso: string, deltaMs: number): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  return new Date(ms + deltaMs).toISOString();
}

function instant(iso: string): number {
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : Number.NEGATIVE_INFINITY;
}
