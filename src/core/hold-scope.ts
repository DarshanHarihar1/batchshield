import type { ComponentSignal } from './component-signal';
import { comparableSpan, splitTrailingDigits } from './lots';
import { normalizeSerial } from './normalize';
import { escapeIssueCount } from './plans';
import type { Investigation, Lot, Unit } from './types';

/** One held slice. No ends means the whole lot. */
export interface HoldRange {
  lotId: string;
  fromSerial?: string;
  toSerial?: string;
}

export interface RequiredLot {
  lotId: string;
  whole: boolean;
  fromSerial?: string;
  toSerial?: string;
  /** Cut-in serial when the lot has no serial start, so the required scope is everything before it. */
  beforeSerial?: string;
  units: number | null;
  /** "suspected lot" or "shares part batch <componentLot> from <supplier>". */
  witness: string;
  reports: number;
}

export interface Gap {
  lotId: string;
  sentence: string;
  hiddenSentence: string;
  serials: string[];
  units: number | null;
}

export interface OverHold {
  lotId: string;
  reason: 'not tied to the suspect part batch' | 'built after a fix that held';
  sentence: string;
  hiddenSentence: string;
}

export interface HoldCertificate {
  required: RequiredLot[];
  gaps: Gap[];
  overHolds: OverHold[];
  complete: boolean;
  minimal: boolean;
  requiredUnits: number | null;
  heldUnits: number | null;
  fixNote?: string;
}

export interface HoldView {
  headline: string;
  complete: boolean;
  minimal: boolean;
  required: string[];
  gaps: string[];
  overHolds: string[];
  held: string[];
  fixNote?: string;
  gapReason?: string;
  certifiedRanges: HoldRange[];
  countsOnly: boolean;
}

const MAX_RANGES = 20;
const TIED = 'not tied to the suspect part batch';
const AFTER_FIX = 'built after a fix that held';

type Span = { from: bigint; to: bigint };

export function certifyHold(input: {
  lots: readonly Lot[];
  units: readonly Unit[];
  componentSignals: readonly ComponentSignal[];
  investigation: Investigation;
  ranges: readonly HoldRange[];
}): HoldCertificate {
  const lotById = new Map(input.lots.map((lot) => [lot.lotId, lot]));
  const investigationLot = lotById.get(input.investigation.lotId);
  const family = familyWord(investigationLot?.componentFamily);
  const sharedByLot = new Map<string, ComponentSignal>();
  const suspect = new Set<string>([input.investigation.lotId]);
  for (const signal of input.componentSignals) {
    if (signal.status !== 'SUSPECTED' || !signal.lotIds.includes(input.investigation.lotId)) continue;
    for (const lotId of signal.lotIds) {
      suspect.add(lotId);
      if (lotId !== input.investigation.lotId && !sharedByLot.has(lotId)) sharedByLot.set(lotId, signal);
    }
  }

  const cutIn = input.investigation.cutIn?.fromSerial;
  const escapes = cutIn ? escapeIssueCount(input.units, input.investigation.lotId, cutIn) : 0;
  const fixNote = cutIn && escapes > 0
    ? `The fix from ${cutIn} did not hold: ${reportPhrase(escapes)} from units built after it.`
    : undefined;
  const narrow = Boolean(cutIn && escapes === 0 && investigationLot && cutInMatches(investigationLot, cutIn));

  const ranges = input.ranges
    .map((range) => acceptedRange(range, input.lots))
    .filter((range): range is HoldRange => range !== undefined);
  const byLot = groupRanges(ranges);

  const required: RequiredLot[] = [];
  for (const lotId of [...suspect].sort()) {
    const lot = lotById.get(lotId);
    if (!lot) continue;
    const reports = lotReports(input.units, lotId);
    const shared = sharedByLot.get(lotId);
    const witness = shared
      ? `shares part batch ${shared.componentLot} from ${shared.supplier}`
      : 'suspected lot';
    const row = requirementFor(lot, lotId === input.investigation.lotId && narrow ? cutIn : undefined, reports.reports, witness);
    if (row) required.push(row);
  }

  const gaps: Gap[] = [];
  for (const row of required) {
    const lot = lotById.get(row.lotId);
    if (!lot) continue;
    const held = byLot.get(row.lotId) ?? [];
    const gap = gapFor(row, lot, held, input.units, family);
    if (gap) gaps.push(gap);
  }

  const investigationRequired = required.find((row) => row.lotId === input.investigation.lotId);
  const narrowed = Boolean(narrow && cutIn && (!investigationRequired || !investigationRequired.whole));
  const overHolds: OverHold[] = [];
  for (const range of ranges) {
    if (!suspect.has(range.lotId)) {
      overHolds.push(overHold(range.lotId, TIED, `Over-hold: ${range.lotId} is not tied to the suspect part batch.`, 'Over-hold: one range is not tied to the suspect part batch.'));
      continue;
    }
    if (range.lotId === input.investigation.lotId && narrowed && cutIn && heldPastCutIn(range, cutIn)) {
      overHolds.push(overHold(
        range.lotId,
        AFTER_FIX,
        `Over-hold: ${range.lotId} from ${cutIn} is built after a fix that held.`,
        'Over-hold: one range is built after a fix that held.',
      ));
    }
  }
  overHolds.sort(byLotId);

  const requiredUnits = sumUnits(required.map((row) => row.units));
  const heldUnits = heldCount(ranges, lotById);
  const certificate: HoldCertificate = {
    required,
    gaps,
    overHolds,
    complete: gaps.length === 0,
    minimal: overHolds.length === 0,
    requiredUnits,
    heldUnits,
  };
  if (fixNote) certificate.fixNote = fixNote;
  return certificate;
}

/** Ranges that equal the required scope. A prefix-only lot narrowed by a cut-in has no exact range. */
export function certifiedRanges(certificate: HoldCertificate): HoldRange[] {
  const ranges: HoldRange[] = [];
  for (const row of certificate.required) {
    // ponytail: no serial start means we cannot name the units before the cut-in
    if (row.beforeSerial) continue;
    if (row.whole || !row.fromSerial || !row.toSerial) ranges.push({ lotId: row.lotId });
    else ranges.push({ lotId: row.lotId, fromSerial: row.fromSerial, toSerial: row.toSerial });
  }
  return ranges;
}

export function presentHold(certificate: HoldCertificate, ranges: readonly HoldRange[], countsOnly: boolean): HoldView {
  const view: HoldView = {
    headline: holdHeadline(certificate, countsOnly),
    complete: certificate.complete,
    minimal: certificate.minimal,
    required: certificate.required.map((row) => requiredLine(row, countsOnly)),
    gaps: certificate.gaps.map((gap) => countsOnly ? gap.hiddenSentence : gap.sentence),
    overHolds: certificate.overHolds.map((item) => countsOnly ? item.hiddenSentence : item.sentence),
    held: describeHeld(ranges, countsOnly),
    certifiedRanges: countsOnly ? [] : certifiedRanges(certificate),
    countsOnly,
  };
  if (certificate.fixNote) view.fixNote = countsOnly ? redactFix(certificate.fixNote) : certificate.fixNote;
  return view;
}

export function parseHoldRanges(
  raw: unknown,
  lots: readonly Lot[],
): { ok: true; ranges: HoldRange[] } | { ok: false; reason: 'BAD_RANGE' } {
  if (raw === undefined || raw === null) return { ok: true, ranges: [] };
  if (!Array.isArray(raw) || raw.length > MAX_RANGES) return { ok: false, reason: 'BAD_RANGE' };
  const ranges: HoldRange[] = [];
  for (const item of raw) {
    const range = acceptedRange(item, lots);
    if (!range) return { ok: false, reason: 'BAD_RANGE' };
    ranges.push(range);
  }
  return { ok: true, ranges };
}

/** "B26-09 all; B26-10 VH3-B2610-00101-VH3-B2610-00150" */
export function parseHoldRangeText(
  text: string,
  lots: readonly Lot[],
): { ok: true; ranges: HoldRange[] } | { ok: false; reason: 'BAD_RANGE' } {
  const parts = text.split(';').map((part) => part.trim()).filter((part) => part.length > 0);
  if (parts.length > MAX_RANGES) return { ok: false, reason: 'BAD_RANGE' };
  const raw: unknown[] = [];
  for (const part of parts) {
    const space = part.indexOf(' ');
    if (space <= 0) return { ok: false, reason: 'BAD_RANGE' };
    const lotId = part.slice(0, space).trim();
    const rest = part.slice(space + 1).trim();
    if (rest.toLowerCase() === 'all') {
      raw.push({ lotId });
      continue;
    }
    const pair = splitSerialPair(rest);
    if (!pair) return { ok: false, reason: 'BAD_RANGE' };
    raw.push({ lotId, fromSerial: pair.from, toSerial: pair.to });
  }
  return parseHoldRanges(raw, lots);
}

function holdHeadline(certificate: HoldCertificate, countsOnly: boolean): string {
  if (certificate.complete && certificate.minimal) {
    const across = countsOnly ? acrossCount(certificate.required.length) : acrossNames(certificate.required.map((row) => row.lotId));
    if (certificate.requiredUnits === null) return `Complete and minimal ${across}.`;
    return `Complete and minimal: ${unitPhrase(certificate.requiredUnits)} ${across}.`;
  }
  if (!certificate.complete) {
    return certificate.gaps.length === 1 ? 'Not complete: 1 gap' : `Not complete: ${certificate.gaps.length} gaps`;
  }
  const count = certificate.overHolds.length;
  const verb = count === 1 ? '1 range is' : `${count} ranges are`;
  const fix = certificate.overHolds.every((item) => item.reason === AFTER_FIX);
  if (fix) return `Complete, not minimal: ${verb} built after a fix that held`;
  return `Complete, not minimal: ${verb} not tied to the suspect batch`;
}

function acrossNames(ids: string[]): string {
  if (ids.length === 0) return 'no lots';
  if (ids.length === 1) return `across ${ids[0]}`;
  if (ids.length === 2) return `across ${ids[0]} and ${ids[1]}`;
  return `across ${ids.slice(0, -1).join(', ')}, and ${ids[ids.length - 1]}`;
}

function acrossCount(count: number): string {
  if (count === 1) return 'across 1 lot';
  return `across ${count} lots`;
}

function requiredLine(row: RequiredLot, countsOnly: boolean): string {
  const scope = countsOnly ? hiddenScope(row) : shownScope(row);
  const who = row.witness.charAt(0).toUpperCase() + row.witness.slice(1);
  const name = countsOnly ? '' : `${row.lotId}, `;
  return `${name}${scope}. ${who} (${reportPhrase(row.reports)}).`;
}

function shownScope(row: RequiredLot): string {
  const units = row.units === null ? '' : `, ${unitPhrase(row.units)}`;
  if (row.whole) return `whole lot${units}`;
  if (row.fromSerial && row.toSerial) return `serials ${digitLabel(row.fromSerial)}-${digitLabel(row.toSerial)}${units}`;
  if (row.beforeSerial) return `units before ${row.beforeSerial}`;
  return `part of the lot${units}`;
}

function hiddenScope(row: RequiredLot): string {
  const units = row.units === null ? '' : `, ${unitPhrase(row.units)}`;
  if (row.whole) return `whole lot${units}`;
  return `part of the lot${units}`;
}

function describeHeld(ranges: readonly HoldRange[], countsOnly: boolean): string[] {
  return ranges.map((range) => {
    if (countsOnly) return range.fromSerial && range.toSerial ? 'Part of a lot' : 'Whole lot';
    if (!range.fromSerial || !range.toSerial) return `${range.lotId}, whole lot`;
    return `${range.lotId} serials ${digitLabel(range.fromSerial)}-${digitLabel(range.toSerial)}`;
  });
}

function redactFix(note: string): string {
  return note.replace(/The fix from .+? did not hold/, 'The fix did not hold');
}

function requirementFor(lot: Lot, cutIn: string | undefined, reports: number, witness: string): RequiredLot | undefined {
  const base = { lotId: lot.lotId, witness, reports };
  if (!cutIn) return { ...base, whole: true, units: lot.shippedUnits };
  const pred = predecessor(cutIn);
  if (lot.serialFrom && lot.serialTo && pred) {
    const span = comparableSpan([lot.serialFrom, lot.serialTo, pred]);
    if (span) {
      const start = span.digits[0]!;
      const end = span.digits[1]!;
      const predN = span.digits[2]!;
      if (predN < start) return undefined;
      if (predN >= end) return { ...base, whole: true, units: lot.shippedUnits };
      return {
        ...base,
        whole: false,
        fromSerial: lot.serialFrom,
        toSerial: pred,
        units: spanUnits(lot, lot.serialFrom, pred),
      };
    }
  }
  if (pred && lot.serialPrefix && cutIn.startsWith(lot.serialPrefix.toUpperCase())) {
    return { ...base, whole: false, beforeSerial: cutIn, units: null };
  }
  return { ...base, whole: true, units: lot.shippedUnits };
}

function gapFor(row: RequiredLot, lot: Lot, held: readonly HoldRange[], units: readonly Unit[], family: string): Gap | null {
  const reported = lotReports(units, row.lotId).serials;
  if (row.whole) {
    if (held.some((range) => !range.fromSerial || !range.toSerial)) return null;
    if (lot.serialFrom && lot.serialTo) {
      const holes = holesIn(lot.serialFrom, lot.serialTo, held);
      if (holes.length === 0) return null;
      return holeGap(row, lot, held, holes, reported);
    }
    if (held.length === 0) return missingGap(row, lot, family, reported);
    const labels = [...held]
      .sort((a, b) => (a.fromSerial ?? '').localeCompare(b.fromSerial ?? ''))
      .map(rangeLabel)
      .join(' and ');
    const serials = reported.filter((serial) => !held.some((range) => serialInside(serial, range)));
    const sentence = `Gap: ${row.lotId} outside ${labels} is not held.${serialTail(serials)}`;
    return {
      lotId: row.lotId,
      sentence,
      hiddenSentence: 'Gap: part of a lot is not held.',
      serials,
      units: null,
    };
  }
  if (row.beforeSerial) {
    if (held.some((range) => !range.fromSerial || !range.toSerial)) return null;
    const serials = reported.filter((serial) => !held.some((range) => serialInside(serial, range)));
    return {
      lotId: row.lotId,
      sentence: `Gap: ${row.lotId} before ${row.beforeSerial} is not held.${serialTail(serials)}`,
      hiddenSentence: 'Gap: part of a lot is not held.',
      serials,
      units: null,
    };
  }
  if (!row.fromSerial || !row.toSerial) return missingGap(row, lot, family, reported);
  if (held.some((range) => !range.fromSerial || !range.toSerial)) return null;
  const holes = holesIn(row.fromSerial, row.toSerial, held);
  if (holes.length === 0) return null;
  return holeGap(row, lot, held, holes, reported);
}

function missingGap(row: RequiredLot, lot: Lot, family: string, serials: string[]): Gap {
  const reports = reportPhrase(row.reports);
  const units = lot.shippedUnits;
  const shared = row.witness.startsWith('shares part batch ');
  const batch = shared ? row.witness.slice('shares part batch '.length).split(' from ')[0] : '';
  const sentence = shared
    ? `Gap: ${row.lotId} is not held. Its ${units} units carry the same ${family} batch ${batch} (${reports}).`
    : `Gap: ${row.lotId} is not held. Its ${units} units are the suspected lot (${reports}).`;
  const hidden = shared
    ? `Gap: one lot is not held. Its ${units} units carry the same ${family} batch ${batch} (${reports}).`
    : `Gap: one lot is not held. Its ${units} units are the suspected lot (${reports}).`;
  return { lotId: row.lotId, sentence, hiddenSentence: hidden, serials, units };
}

function holeGap(row: RequiredLot, lot: Lot, held: readonly HoldRange[], holes: Span[], reported: string[]): Gap {
  const labels = holes.map((hole) => `${formatDigits(row.fromSerial ?? lot.serialFrom ?? '', hole.from)}-${formatDigits(row.fromSerial ?? lot.serialFrom ?? '', hole.to)}`).join(' and ');
  const serials = reported.filter((serial) => holes.some((hole) => serialDigitsIn(serial, row.fromSerial ?? lot.serialFrom ?? '', hole)));
  const units = countable(lot) ? holeCount(holes) : null;
  const count = units === null ? '' : ` (${unitPhrase(units)})`;
  return {
    lotId: row.lotId,
    sentence: `Gap: ${row.lotId} serials ${labels} are not held${count}.${serialTail(serials)}`,
    hiddenSentence: units === null ? 'Gap: part of a lot is not held.' : `Gap: part of a lot is not held. Its ${unitPhrase(units)} are not held.`,
    serials,
    units,
  };
}

function overHold(lotId: string, reason: OverHold['reason'], sentence: string, hiddenSentence: string): OverHold {
  return { lotId, reason, sentence, hiddenSentence };
}

function heldPastCutIn(range: HoldRange, cutIn: string): boolean {
  if (!range.fromSerial || !range.toSerial) return true;
  const span = comparableSpan([cutIn, range.toSerial]);
  if (!span) return false;
  return span.digits[1]! >= span.digits[0]!;
}

function holesIn(fromSerial: string, toSerial: string, held: readonly HoldRange[]): Span[] {
  const base = intervalOf(fromSerial, toSerial);
  if (!base) return [];
  const covered: Span[] = [];
  for (const range of held) {
    if (!range.fromSerial || !range.toSerial) return [];
    const span = comparableSpan([fromSerial, toSerial, range.fromSerial, range.toSerial]);
    if (!span) continue;
    covered.push({ from: span.digits[2]!, to: span.digits[3]! });
  }
  return subtract(base, covered);
}

function subtract(base: Span, covered: Span[]): Span[] {
  let pieces = [base];
  for (const cut of merge(covered)) {
    const next: Span[] = [];
    for (const piece of pieces) {
      if (cut.to < piece.from || cut.from > piece.to) {
        next.push(piece);
        continue;
      }
      if (cut.from > piece.from) next.push({ from: piece.from, to: cut.from - 1n });
      if (cut.to < piece.to) next.push({ from: cut.to + 1n, to: piece.to });
    }
    pieces = next;
  }
  return pieces;
}

function merge(parts: Span[]): Span[] {
  const sorted = parts.filter((part) => part.from <= part.to).sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : 0));
  const out: Span[] = [];
  for (const part of sorted) {
    const last = out[out.length - 1];
    if (!last || part.from > last.to + 1n) out.push({ from: part.from, to: part.to });
    else if (part.to > last.to) last.to = part.to;
  }
  return out;
}

function heldCount(ranges: readonly HoldRange[], lotById: Map<string, Lot>): number | null {
  if (ranges.length === 0) return 0;
  let total = 0;
  for (const [lotId, group] of groupRanges(ranges)) {
    const lot = lotById.get(lotId);
    if (!lot) return null;
    const count = countHeld(lot, group);
    if (count === null) return null;
    total += count;
  }
  return total;
}

function countHeld(lot: Lot, ranges: readonly HoldRange[]): number | null {
  if (ranges.some((range) => !range.fromSerial || !range.toSerial)) return lot.shippedUnits;
  if (!lot.serialFrom || !lot.serialTo || !countable(lot)) return null;
  const holes = holesIn(lot.serialFrom, lot.serialTo, ranges);
  const full = intervalOf(lot.serialFrom, lot.serialTo);
  if (!full) return null;
  const covered = (full.to - full.from + 1n) - holeTotal(holes);
  if (covered < 0n || covered > BigInt(Number.MAX_SAFE_INTEGER)) return null;
  return Number(covered);
}

function countable(lot: Lot): boolean {
  if (!lot.serialFrom || !lot.serialTo) return false;
  const span = comparableSpan([lot.serialFrom, lot.serialTo]);
  if (!span) return false;
  return span.digits[1]! - span.digits[0]! + 1n === BigInt(lot.shippedUnits);
}

// ponytail: a partial count is the serial span only when that span is the whole shipment
function spanUnits(lot: Lot, from: string, to: string): number | null {
  if (!countable(lot)) return null;
  const span = comparableSpan([from, to]);
  if (!span) return null;
  const count = span.digits[1]! - span.digits[0]! + 1n;
  if (count < 0n || count > BigInt(Number.MAX_SAFE_INTEGER)) return null;
  return Number(count);
}

function holeCount(holes: Span[]): number | null {
  const count = holeTotal(holes);
  if (count > BigInt(Number.MAX_SAFE_INTEGER)) return null;
  return Number(count);
}

function holeTotal(holes: Span[]): bigint {
  return holes.reduce((sum, hole) => sum + (hole.to - hole.from + 1n), 0n);
}

function sumUnits(values: (number | null)[]): number | null {
  if (values.some((value) => value === null)) return null;
  return values.reduce<number>((sum, value) => sum + (value ?? 0), 0);
}

function groupRanges(ranges: readonly HoldRange[]): Map<string, HoldRange[]> {
  const grouped = new Map<string, HoldRange[]>();
  for (const range of ranges) {
    const list = grouped.get(range.lotId);
    if (list) list.push(range);
    else grouped.set(range.lotId, [range]);
  }
  return grouped;
}

function lotReports(units: readonly Unit[], lotId: string): { reports: number; serials: string[] } {
  let reports = 0;
  const serials: string[] = [];
  for (const unit of units) {
    if (unit.lot.status !== 'RESOLVED' || unit.lot.lotId !== lotId) continue;
    if (unit.issueIds.length === 0) continue;
    reports += 1; // one per reported unit, matching the signal count (a repeat request on a serial is not a second unit)
    serials.push(unit.serial);
  }
  serials.sort();
  return { reports, serials };
}

function serialInside(serial: string, range: HoldRange): boolean {
  if (!range.fromSerial || !range.toSerial) return true;
  const span = comparableSpan([range.fromSerial, range.toSerial, serial]);
  if (!span) return false;
  return span.digits[2]! >= span.digits[0]! && span.digits[2]! <= span.digits[1]!;
}

function serialDigitsIn(serial: string, sample: string, hole: Span): boolean {
  const span = comparableSpan([sample, serial]);
  if (!span) return false;
  const value = span.digits[1]!;
  return value >= hole.from && value <= hole.to;
}

function serialTail(serials: string[]): string {
  if (serials.length === 0) return '';
  return ` Reports on ${serials.join(', ')}.`;
}

function rangeLabel(range: HoldRange): string {
  if (!range.fromSerial || !range.toSerial) return 'the whole lot';
  return `${digitLabel(range.fromSerial)}-${digitLabel(range.toSerial)}`;
}

function digitLabel(serial: string): string {
  const parts = splitTrailingDigits(serial);
  if (!parts) return serial;
  const width = serial.length - parts.prefix.length;
  return parts.digits.toString().padStart(width, '0');
}

function formatDigits(sample: string, digits: bigint): string {
  const parts = splitTrailingDigits(sample);
  if (!parts) return digits.toString();
  const width = sample.length - parts.prefix.length;
  return digits.toString().padStart(width, '0');
}

function intervalOf(from: string, to: string): Span | null {
  const span = comparableSpan([from, to]);
  if (!span) return null;
  return { from: span.digits[0]!, to: span.digits[1]! };
}

function predecessor(serial: string): string | null {
  const parts = splitTrailingDigits(serial);
  if (!parts || parts.digits <= 0n) return null;
  const width = serial.length - parts.prefix.length;
  const next = (parts.digits - 1n).toString().padStart(width, '0');
  if (next.length !== width) return null;
  return parts.prefix + next;
}

function cutInMatches(lot: Lot, cutIn: string): boolean {
  if (lot.serialFrom && lot.serialTo) return comparableSpan([lot.serialFrom, lot.serialTo, cutIn]) !== null;
  if (lot.serialPrefix) return cutIn.startsWith(lot.serialPrefix.toUpperCase());
  return splitTrailingDigits(cutIn) !== null;
}

function familyWord(family: string | undefined): string {
  const word = (family ?? '').split('-')[0]?.trim().toLowerCase() ?? '';
  return word || 'part';
}

function reportPhrase(count: number): string {
  return count === 1 ? '1 report' : `${count} reports`;
}

function unitPhrase(count: number): string {
  return count === 1 ? '1 unit' : `${count} units`;
}

function acceptedRange(raw: unknown, lots: readonly Lot[]): HoldRange | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const body = raw as Record<string, unknown>;
  const lotId = typeof body.lotId === 'string' ? body.lotId.trim() : '';
  const lot = lots.find((item) => item.lotId === lotId);
  if (!lot) return undefined;
  const hasFrom = body.fromSerial !== undefined && body.fromSerial !== null && body.fromSerial !== '';
  const hasTo = body.toSerial !== undefined && body.toSerial !== null && body.toSerial !== '';
  if (!hasFrom && !hasTo) return { lotId };
  if (hasFrom !== hasTo) return undefined;
  const fromSerial = normalizeSerial(body.fromSerial);
  const toSerial = normalizeSerial(body.toSerial);
  if (!fromSerial || !toSerial) return undefined;
  if (!endsMatch(lot, fromSerial, toSerial)) return undefined;
  return { lotId, fromSerial, toSerial };
}

function endsMatch(lot: Lot, fromSerial: string, toSerial: string): boolean {
  const pair = comparableSpan([fromSerial, toSerial]);
  if (!pair || pair.digits[0]! > pair.digits[1]!) return false;
  if (lot.serialFrom && lot.serialTo) return comparableSpan([lot.serialFrom, lot.serialTo, fromSerial, toSerial]) !== null;
  if (lot.serialPrefix) {
    const prefix = lot.serialPrefix.toUpperCase();
    return fromSerial.startsWith(prefix) && toSerial.startsWith(prefix);
  }
  return true;
}

function byLotId(a: { lotId: string }, b: { lotId: string }): number {
  return a.lotId < b.lotId ? -1 : a.lotId > b.lotId ? 1 : 0;
}

function splitSerialPair(rest: string): { from: string; to: string } | null {
  if (rest.length < 3 || rest.length % 2 === 0) return null;
  const mid = (rest.length - 1) / 2;
  if (rest[mid] !== '-') return null;
  return { from: rest.slice(0, mid), to: rest.slice(mid + 1) };
}
