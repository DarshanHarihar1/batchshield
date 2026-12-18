import { computeSignal, stableRatio } from './signal';
import type { ISODateTime, Lot, SignalCalculation, Unit } from './types';

export interface ComponentMember {
  lotId: string;
  n: number;
  expectedCount: number | null;
  status: SignalCalculation['status'];
}

export interface ComponentSignal {
  supplier: string;
  componentLot: string;
  lotIds: string[];
  members: ComponentMember[];
  n: number;
  expectedCount: number | null;
  multiplier: number | null;
  status: SignalCalculation['status'];
  /** Member lots whose own signal is not suspected. Sorted. */
  atRiskLotIds: string[];
}

function partKey(lot: Lot): string | undefined {
  const supplier = lot.supplier?.trim();
  const componentLot = lot.componentLot?.trim();
  if (!supplier || !componentLot) return undefined;
  return `${supplier.toLowerCase()}\0${componentLot.toLowerCase()}`;
}

function byLotId(a: { lotId: string }, b: { lotId: string }): number {
  return a.lotId < b.lotId ? -1 : a.lotId > b.lotId ? 1 : 0;
}

/**
 * Lots that share one supplier component batch.
 * ponytail: display-only. A shared part batch does not open an investigation or a Jira issue.
 * The upgrade path is a supplier investigation.
 */
export function componentSignals(
  lots: readonly Lot[],
  units: readonly Unit[],
  now: ISODateTime,
): ComponentSignal[] {
  const groups = new Map<string, Lot[]>();
  for (const lot of lots) {
    const key = partKey(lot);
    if (!key) continue;
    const list = groups.get(key);
    if (list) list.push(lot);
    else groups.set(key, [lot]);
  }

  const signals: ComponentSignal[] = [];
  for (const members of groups.values()) {
    if (members.length < 2) continue;
    const ordered = members.slice().sort(byLotId);
    const first = ordered[0];
    if (!first) continue;
    const rows: ComponentMember[] = ordered.map((lot) => {
      const signal = computeSignal(lot, units, now);
      return {
        lotId: signal.lotId,
        n: signal.n,
        expectedCount: signal.expectedCount,
        status: signal.status,
      };
    });
    const usable = rows.filter((row) => row.status !== 'INSUFFICIENT_DATA' && row.expectedCount !== null);
    // Count and baseline come from the same lots, so a lot without a baseline cannot inflate the ratio.
    const n = usable.reduce((sum, row) => sum + row.n, 0);
    const expected = usable.length === 0 ? null : usable.reduce((sum, row) => sum + (row.expectedCount ?? 0), 0);
    const insufficient = expected === null || !(expected > 0);
    const multiplier = insufficient ? null : stableRatio(n, expected);
    const status: SignalCalculation['status'] = insufficient
      ? 'INSUFFICIENT_DATA'
      : n >= 3 && multiplier !== null && multiplier >= 3
        ? 'SUSPECTED'
        : 'NORMAL';
    signals.push({
      supplier: first.supplier?.trim() ?? '',
      componentLot: first.componentLot?.trim() ?? '',
      lotIds: ordered.map((lot) => lot.lotId),
      members: rows,
      n,
      expectedCount: insufficient ? null : expected,
      multiplier: status === 'INSUFFICIENT_DATA' ? null : multiplier,
      status,
      atRiskLotIds: rows.filter((row) => row.status !== 'SUSPECTED').map((row) => row.lotId).sort(),
    });
  }
  signals.sort((a, b) => (a.lotIds[0] ?? '').localeCompare(b.lotIds[0] ?? ''));
  return signals;
}

/** Whole numbers stay whole. Other values drop trailing zeros, to four places. */
export function formatSignalNumber(value: number): string {
  if (!Number.isFinite(value)) return '0';
  const nearest = Math.round(value);
  if (Math.abs(value - nearest) <= 1e-9 * Math.max(1, Math.abs(nearest))) return String(nearest);
  return value.toFixed(4).replace(/0+$/, '').replace(/\.$/, '');
}

/** Panel card. Lot ids are omitted when the viewer cannot see every member lot. */
export function panelSharedSentence(group: ComponentSignal, lotId: string, countsOnly: boolean): string {
  const expected = group.expectedCount === null ? '0' : formatSignalNumber(group.expectedCount);
  const times = group.multiplier === null || !Number.isFinite(group.multiplier) ? '0' : (Math.round(group.multiplier * 10) / 10).toString();
  const reports = group.n === 1 ? '1 report' : `${group.n} reports`;
  const head = countsOnly
    ? `Shared part batch: ${group.componentLot} from ${group.supplier}.`
    : `Shared part batch: ${group.componentLot} from ${group.supplier} is in lots ${group.lotIds.join(', ')}.`;
  let sentence = `${head} ${reports} against ${expected} expected (${times}×), suspected signal.`;
  if (group.atRiskLotIds.includes(lotId)) sentence += ' This lot is not suspicious on its own.';
  return sentence;
}

/** Lot-status sentence. Same counts, with the agent’s × style. */
export function agentSharedSentence(group: ComponentSignal, countsOnly: boolean): string {
  const expected = group.expectedCount === null ? '0' : formatSignalNumber(group.expectedCount);
  const times = group.multiplier === null || !Number.isFinite(group.multiplier) ? 'n/a' : `${group.multiplier.toFixed(1)}×`;
  const reports = group.n === 1 ? '1 report' : `${group.n} reports`;
  const head = countsOnly
    ? `Shared part batch ${group.componentLot} from ${group.supplier}`
    : `Shared part batch ${group.componentLot} from ${group.supplier} is in lots ${group.lotIds.join(', ')}`;
  return `${head}: ${reports} against ${expected} expected, ${times}, suspected signal.`;
}
