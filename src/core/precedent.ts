import type { Lot } from './types';

export type PrecedentKind = 'power bank' | 'charger or power supply';

export interface CpscRecall {
  recallNumber: string;
  recallDate: string;
  title: string;
  url: string;
  incidents: number | null;
  kind: string;
}

export interface CpscSnapshot {
  fetchedAt: string;
  recalls: readonly CpscRecall[];
}

export interface RecallPrecedent {
  kind: PrecedentKind;
  /** Recalls of this kind, including notices with no report count. */
  recallCount: number;
  /** Recalls whose notice states how many reports the firm had received. */
  countedRecalls: number;
  sinceYear: number;
  median: number;
  q1: number;
  q3: number;
  lotReports: number;
  position: 'above' | 'at' | 'below';
  closest: {
    recallNumber: string;
    recallDate: string;
    title: string;
    url: string;
    incidents: number;
  }[];
  fetchedAt: string;
}

export interface PrecedentCopy {
  headline: string;
  position: string;
  closest: { date: string; title: string; url: string }[];
  disclaimer: string;
  source: string;
}

export const PRECEDENT_DISCLAIMER =
  'Precedent from public recall notices, not legal advice and not a filing. Recall counts cover a whole product; this lot\'s count covers one lot.';

const POWER_BANK = /power bank|portable charger|battery pack/i;
const CHARGER = /charger|power supply|adapter|psu|evse/i;

// ponytail: keyword match; upgrade path is a per-policy precedent category setting.
export function precedentKind(lot: Pick<Lot, 'product' | 'componentFamily'>): PrecedentKind | null {
  const fields = [lot.product, lot.componentFamily];
  if (fields.some((field) => POWER_BANK.test(field))) return 'power bank';
  if (fields.some((field) => CHARGER.test(field))) return 'charger or power supply';
  return null;
}

/**
 * Nearest-rank quartile. Sort the sample ascending. The rank is the integer
 * nearest to p * (n + 1), and a half rounds away from zero. Clamp the rank to
 * 1..n and take that observation. Q1 is p = 0.25, the median is p = 0.5, and
 * Q3 is p = 0.75. There is no interpolation between observations.
 */
export function nearestRank(sortedAscending: readonly number[], p: number): number {
  const n = sortedAscending.length;
  const rank = Math.min(n, Math.max(1, Math.round(p * (n + 1))));
  const value = sortedAscending[rank - 1];
  if (value === undefined) throw new Error('nearest rank needs a sample');
  return value;
}

export function recallPrecedent(
  records: CpscSnapshot,
  kind: PrecedentKind | null,
  lotReports: number,
): RecallPrecedent | null {
  if (kind === null || !Number.isFinite(lotReports)) return null;
  const matched = records.recalls.filter((recall) => recall.kind === kind);
  const counted = matched.filter((recall): recall is CpscRecall & { incidents: number } =>
    typeof recall.incidents === 'number' && Number.isFinite(recall.incidents),
  );
  if (counted.length < 5) return null;
  const counts = counted.map((recall) => recall.incidents).sort((a, b) => a - b);
  const median = nearestRank(counts, 0.5);
  let sinceYear = Number.POSITIVE_INFINITY;
  for (const recall of counted) {
    const year = yearOf(recall.recallDate);
    if (year !== undefined && year < sinceYear) sinceYear = year;
  }
  if (!Number.isFinite(sinceYear)) return null;
  const closest = counted
    .slice()
    .sort((a, b) => {
      const distance = Math.abs(a.incidents - lotReports) - Math.abs(b.incidents - lotReports);
      if (distance !== 0) return distance;
      if (a.recallDate !== b.recallDate) return a.recallDate < b.recallDate ? 1 : -1;
      return a.recallNumber < b.recallNumber ? 1 : -1;
    })
    .slice(0, 3)
    .map((recall) => ({
      recallNumber: recall.recallNumber,
      recallDate: recall.recallDate,
      title: recall.title,
      url: recall.url,
      incidents: recall.incidents,
    }));
  return {
    kind,
    recallCount: matched.length,
    countedRecalls: counted.length,
    sinceYear,
    median,
    q1: nearestRank(counts, 0.25),
    q3: nearestRank(counts, 0.75),
    lotReports,
    position: lotReports > median ? 'above' : lotReports < median ? 'below' : 'at',
    closest,
    fetchedAt: records.fetchedAt,
  };
}

export function precedentCopy(stats: RecallPrecedent): PrecedentCopy {
  const headline = `Recall precedent: ${countText(stats.countedRecalls)} CPSC recalls of ${kindLabel(stats.kind)} for fire, burn or shock hazards since ${stats.sinceYear}.`;
  const position = `The median firm had received ${reports(stats.median)} when it recalled (middle half: ${countText(stats.q1)} to ${countText(stats.q3)}). This lot has ${reports(stats.lotReports)}.`;
  return {
    headline,
    position,
    closest: stats.closest.map((recall) => ({
      date: formatSnapshotDate(recall.recallDate),
      title: recall.title,
      url: recall.url,
    })),
    disclaimer: PRECEDENT_DISCLAIMER,
    source: `Source: CPSC recall notices, snapshot ${formatSnapshotDate(stats.fetchedAt)}.`,
  };
}

/** Headline, where this lot sits against the median, and the disclaimer. */
export function precedentParagraph(stats: RecallPrecedent): string {
  const copy = precedentCopy(stats);
  return `${copy.headline} ${copy.position} ${copy.disclaimer}`;
}

function kindLabel(kind: PrecedentKind): string {
  return kind === 'power bank' ? 'power banks' : 'chargers and power supplies';
}

function reports(count: number): string {
  return `${countText(count)} ${count === 1 ? 'report' : 'reports'}`;
}

function countText(count: number): string {
  return count.toLocaleString('en-US');
}

function yearOf(date: string): number | undefined {
  const match = /^(\d{4})-\d{2}-\d{2}/.exec(date);
  if (!match) return undefined;
  const year = Number(match[1]);
  return Number.isInteger(year) ? year : undefined;
}

function formatSnapshotDate(iso: string): string {
  const day = iso.slice(0, 10);
  const ms = Date.parse(`${day}T00:00:00Z`);
  if (!Number.isFinite(ms)) return iso;
  return new Date(ms).toLocaleString('en-US', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });
}
