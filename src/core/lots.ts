import { strictIso } from './normalize';
import { storageProblem } from './storage';
import type { Lot, LotResolution } from './types';

export function resolveLot(input: { batch?: string; serial?: string }, lots: readonly Lot[]): LotResolution {
  const batch = input.batch ? input.batch : undefined;
  const serial = input.serial ? input.serial : undefined;
  const matched = serial ? lots.filter(lot => serialMatches(serial, lot)) : [];
  const matchedIds = sortedUnique(matched.map(lot => lot.lotId));

  if (batch) {
    const batchLot = lots.find(lot => lot.lotId === batch);
    if (!batchLot) return { status: 'UNKNOWN', reason: `unknown batch ${batch}` };
    if (matchedIds.length > 1) {
      return {
        status: 'CONFLICT',
        reason: 'serial matches multiple lots',
        candidateLotIds: sortedUnique([batch, ...matchedIds]),
      };
    }
    if (matchedIds.length === 1 && matchedIds[0] !== batch) {
      return {
        status: 'CONFLICT',
        reason: 'batch disagrees with serial',
        candidateLotIds: sortedUnique([batch, matchedIds[0]!]),
      };
    }
    // Plan rule: batch and serial disagree → conflict, not counted. A serial that fails the batch
    // lot's own prefix/range disagrees too (e.g. "unreadable" typed into the serial field).
    const hasFormat = Boolean(batchLot.serialPrefix) || Boolean(batchLot.serialFrom && batchLot.serialTo);
    if (serial && hasFormat && matchedIds.length === 0) {
      return { status: 'CONFLICT', reason: 'serial does not match batch', candidateLotIds: [batch] };
    }
    return { status: 'RESOLVED', lotId: batch, method: 'BATCH' };
  }

  if (!serial) return { status: 'UNKNOWN', reason: 'no serial' };
  if (matchedIds.length === 0) return { status: 'UNKNOWN', reason: 'no matching lot' };
  if (matchedIds.length > 1) {
    return { status: 'CONFLICT', reason: 'serial matches multiple lots', candidateLotIds: matchedIds };
  }
  const lotId = matchedIds[0]!;
  const lot = matched.find(item => item.lotId === lotId);
  const method = lot && rangeMatches(serial, lot) ? 'SERIAL_RANGE' : 'SERIAL_PREFIX';
  return { status: 'RESOLVED', lotId, method };
}

export function validateLots(lots: readonly Lot[]): { ok: true } | { ok: false; errors: string[] } {
  const errors: string[] = [];
  const seen = new Set<string>();
  for (const lot of lots) {
    if (seen.has(lot.lotId)) errors.push(`duplicate lotId ${lot.lotId}`);
    seen.add(lot.lotId);
    if (!(typeof lot.shippedUnits === 'number' && Number.isFinite(lot.shippedUnits) && lot.shippedUnits > 0)) {
      errors.push(`lot ${lot.lotId} shippedUnits must be > 0`);
    }
    if (!(typeof lot.baselineRatePerWindow === 'number' && Number.isFinite(lot.baselineRatePerWindow) && lot.baselineRatePerWindow > 0)) {
      errors.push(`lot ${lot.lotId} baselineRatePerWindow must be > 0`);
    }
    if (!(typeof lot.windowDays === 'number' && Number.isFinite(lot.windowDays) && lot.windowDays > 0)) {
      errors.push(`lot ${lot.lotId} windowDays must be > 0`);
    }
    if (!strictIso(lot.shipStart)) errors.push(`lot ${lot.lotId} shipStart is unparsable`);
    if (lot.shipEnd !== undefined && !strictIso(lot.shipEnd)) errors.push(`lot ${lot.lotId} shipEnd is unparsable`);
    if (!strictIso(lot.effectiveDate)) errors.push(`lot ${lot.lotId} effectiveDate is unparsable`);
    const lotKey = `bs:v1:lot:${lot.lotId}:${lot.revision}`;
    const headKey = `bs:v1:lot-head:${lot.lotId}`;
    if (storageProblem(lotKey, lot) || storageProblem(headKey, lot.revision)) {
      errors.push(`lot ${lot.lotId} cannot be stored`);
    }
  }
  for (let i = 0; i < lots.length; i++) {
    for (let j = i + 1; j < lots.length; j++) {
      const a = lots[i]!;
      const b = lots[j]!;
      if (prefixesOverlap(a.serialPrefix, b.serialPrefix)) errors.push(`prefix overlap ${a.lotId} ${b.lotId}`);
      if (rangesOverlap(a, b)) errors.push(`range overlap ${a.lotId} ${b.lotId}`);
    }
  }
  return errors.length === 0 ? { ok: true } : { ok: false, errors };
}

function serialMatches(serial: string, lot: Lot): boolean {
  return prefixMatches(serial, lot) || rangeMatches(serial, lot);
}

function prefixMatches(serial: string, lot: Lot): boolean {
  const prefix = lot.serialPrefix;
  if (!prefix) return false;
  return serial.startsWith(prefix);
}

/**
 * Comparable ranges share length and the non-digit prefix before the trailing digit run.
 * The digit runs compare as integers. Mixed formats never fall back to lexical order.
 */
function rangeMatches(serial: string, lot: Lot): boolean {
  if (!lot.serialFrom || !lot.serialTo) return false;
  const span = comparableSpan([lot.serialFrom, lot.serialTo, serial]);
  if (!span) return false;
  const value = span.digits[2]!;
  const from = span.digits[0]!;
  const to = span.digits[1]!;
  if (from > to) return false;
  return value >= from && value <= to;
}

function prefixesOverlap(a: string | undefined, b: string | undefined): boolean {
  if (!a || !b) return false;
  return a.startsWith(b) || b.startsWith(a);
}

function rangesOverlap(a: Lot, b: Lot): boolean {
  if (!a.serialFrom || !a.serialTo || !b.serialFrom || !b.serialTo) return false;
  const span = comparableSpan([a.serialFrom, a.serialTo, b.serialFrom, b.serialTo]);
  if (!span) return false;
  const aFrom = span.digits[0]!;
  const aTo = span.digits[1]!;
  const bFrom = span.digits[2]!;
  const bTo = span.digits[3]!;
  if (aFrom > aTo || bFrom > bTo) return false;
  return aFrom <= bTo && bFrom <= aTo;
}

/** True when `serial` is the cut-in serial or a later one. Mixed or unparsable formats are not later. */
export function serialAtOrAfter(serial: string, fromSerial: string): boolean {
  const span = comparableSpan([fromSerial, serial]);
  if (!span) return false;
  const from = span.digits[0];
  const value = span.digits[1];
  if (from === undefined || value === undefined) return false;
  return value >= from;
}

export function comparableSpan(values: string[]): { digits: bigint[] } | null {
  const parts = values.map(splitTrailingDigits);
  if (parts.some(part => part === null)) return null;
  const parsed = parts as { prefix: string; digits: bigint }[];
  const length = values[0]!.length;
  if (values.some(value => value.length !== length)) return null;
  const prefix = parsed[0]!.prefix;
  if (parsed.some(part => part.prefix !== prefix)) return null;
  return { digits: parsed.map(part => part.digits) };
}

export function splitTrailingDigits(value: string): { prefix: string; digits: bigint } | null {
  const match = /^(.*?)(\d+)$/.exec(value);
  const prefix = match?.[1];
  const digits = match?.[2];
  if (prefix === undefined || digits === undefined) return null;
  return { prefix, digits: BigInt(digits) };
}

function sortedUnique(ids: string[]): string[] {
  return [...new Set(ids)].sort();
}
