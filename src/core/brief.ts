import cpscRecalls from '../data/cpsc-recalls.json';
import { EVIDENCE_LABEL, STATE_TEXT } from './explain';
import { precedentKind, precedentParagraph, recallPrecedent } from './precedent';
import type { EvidenceKey, Lot, Policy, SignalCalculation, Unit, UnitDecision, UnitState } from './types';

export interface BriefFacts {
  lotId: string;
  product: string;
  componentFamily: string;
  countRuleKey: string;
  n: number;
  shippedUnits: number;
  expectedCount: number | null;
  multiplier: number | null;
  baselineRatePerWindow: number;
  windowDays: number;
  firstReportAt?: string;
  thresholdCrossedAt?: string;
  /** Whole days from the first report to the threshold, floored. Null if either instant is missing. */
  daysToDetection: number | null;
  shipStart: string;
  shipEnd?: string;
  /** `serialFrom–serialTo`, otherwise `serialPrefix*`. Absent when the lot has neither. */
  serialRange?: string;
  checkedAt: string;
  /** Count of issue ids on counted units, duplicates included. */
  requests: number;
  /** Every counted unit, sorted by serial. Excluded units stay in scope. */
  unitsInScope: { serial: string; state: UnitState }[];
  /** Same units as unitsInScope, with evidence gaps and ticket keys. */
  units: { serial: string; state: UnitState; missing: EvidenceKey[]; ticketKeys: string[] }[];
  siblings: { lotId: string; n: number; shippedUnits: number; multiplier: number | null; status: string }[];
  /** Set when this lot sits in a suspected shared part batch. */
  sharedPart?: { supplier: string; componentLot: string };
  stateCounts: Record<UnitState, number>;
  policy?: { title: string; revision: string; safetyRelevant: boolean; kitSku: string };
}

const DAY_MS = 86_400_000;

const UNIT_STATES: readonly UnitState[] = ['ELIGIBLE', 'EXCLUDED', 'NOT_COVERED', 'NEEDS_EVIDENCE'];

export function buildBriefFacts(
  lot: Lot,
  signal: SignalCalculation,
  units: readonly Unit[],
  decisions: readonly UnitDecision[],
  policy?: Policy,
  siblings: readonly BriefFacts['siblings'][number][] = [],
  sharedPart?: BriefFacts['sharedPart'],
): BriefFacts {
  const unitById = indexBy(units, unit => unit.unitId);
  const decisionById = indexBy(decisions, decision => decision.unitId);
  const counted = signal.countedUnitIds.flatMap(unitId => {
    const unit = unitById.get(unitId);
    return unit ? [unit] : [];
  });

  const scoped = counted
    .map(unit => {
      const decision = decisionById.get(unit.unitId);
      return {
        serial: unit.serial,
        state: decision?.state ?? 'NEEDS_EVIDENCE',
        missing: [...(decision?.missingKeys ?? [])],
        ticketKeys: [...unit.ticketKeys],
      };
    })
    .sort((a, b) => (a.serial < b.serial ? -1 : a.serial > b.serial ? 1 : 0));
  const unitsInScope = scoped.map(unit => ({ serial: unit.serial, state: unit.state }));

  const stateCounts = emptyStateCounts();
  for (const unit of unitsInScope) stateCounts[unit.state] += 1;

  let requests = 0;
  for (const unit of counted) requests += unit.issueIds.length;

  const facts: BriefFacts = {
    lotId: lot.lotId,
    product: lot.product,
    componentFamily: lot.componentFamily,
    countRuleKey: signal.countRuleKey,
    n: signal.n,
    shippedUnits: signal.shippedUnits,
    expectedCount: signal.expectedCount,
    multiplier: signal.multiplier,
    baselineRatePerWindow: lot.baselineRatePerWindow,
    windowDays: lot.windowDays,
    daysToDetection: daysBetween(signal.firstReportAt, signal.thresholdCrossedAt),
    shipStart: lot.shipStart,
    checkedAt: signal.checkedAt,
    requests,
    unitsInScope,
    units: scoped,
    siblings: siblings.slice().sort((a, b) => (a.lotId < b.lotId ? -1 : a.lotId > b.lotId ? 1 : 0)),
    stateCounts,
  };
  if (lot.shipEnd !== undefined) facts.shipEnd = lot.shipEnd;
  const range = serialRangeOf(lot);
  if (range !== undefined) facts.serialRange = range;
  if (signal.firstReportAt !== undefined) facts.firstReportAt = signal.firstReportAt;
  if (signal.thresholdCrossedAt !== undefined) facts.thresholdCrossedAt = signal.thresholdCrossedAt;
  if (policy) {
    facts.policy = {
      title: policy.sopTitle,
      revision: policy.revision,
      safetyRelevant: policy.safetyRelevant,
      kitSku: policy.remedy.kitSku,
    };
  }
  if (sharedPart) facts.sharedPart = sharedPart;
  return facts;
}

export function templateBrief(actionId: string, facts: BriefFacts): string {
  const multiplier = facts.multiplier === null ? 'n/a' : facts.multiplier.toFixed(1);
  const expected = facts.expectedCount === null ? 'n/a' : facts.expectedCount.toFixed(2);
  const scope = facts.unitsInScope.map(unit => `${unit.serial} (${STATE_TEXT[unit.state]})`).join(', ');
  const count = facts.unitsInScope.length;
  const noun = count === 1 ? 'unit' : 'units';
  const policyLine = facts.policy
    ? `Policy: ${facts.policy.title} (revision ${facts.policy.revision}) · remedy kit ${facts.policy.kitSku} · routing notes need approval in BatchShield.`
    : 'No active policy for this component.';
  const detection =
    facts.daysToDetection === null
      ? 'Days to detection: n/a.'
      : `Detected ${facts.daysToDetection} days after the first report.`;
  const shipEnd = facts.shipEnd ? ` to ${formatYmd(facts.shipEnd)}` : '';
  const lines = [
    `BatchShield brief [BS:${actionId}]`,
    'Suspected lot signal — not a confirmed defect.',
    ...(facts.sharedPart
      ? [`Shared part batch ${facts.sharedPart.componentLot} from ${facts.sharedPart.supplier}. Suspected signal, not a confirmed defect.`]
      : []),
    `Lot ${facts.lotId} · ${facts.product} · ${facts.componentFamily}`,
    `${facts.n === 1 ? '1 unit' : `${facts.n} units`} reported ${facts.countRuleKey} · ${facts.shippedUnits} shipped · ${multiplier}× expected (expected ${expected} in ${facts.windowDays} days, baseline ${formatBaseline(facts.baselineRatePerWindow)})`,
    `${facts.requests} requests · first report ${formatYmd(facts.firstReportAt)} · threshold crossed by the report on ${formatYmd(facts.thresholdCrossedAt)}`,
    detection,
    `Ship range: ${formatYmd(facts.shipStart)}${shipEnd}`,
  ];
  if (facts.serialRange) lines.push(`Serial range: ${facts.serialRange}`);
  lines.push(
    `${count === 1 ? 'Unit' : 'Units'} in safety scope (${count}): ${scope}`,
    `All ${count} ${noun} ${count === 1 ? 'remains' : 'remain'} in safety scope, including excluded units.`,
  );
  for (const unit of facts.units) {
    const missing = unit.missing.map(key => EVIDENCE_LABEL[key]).join(', ');
    lines.push(`${unit.serial} · ${STATE_TEXT[unit.state]} · missing: ${missing || 'none'}`);
  }
  for (const sibling of facts.siblings) {
    const times = sibling.multiplier === null ? 'n/a' : sibling.multiplier.toFixed(1);
    lines.push(`Lot ${sibling.lotId}: ${sibling.n} of ${sibling.shippedUnits} · ${times}× · ${plainStatus(sibling.status)}`);
  }
  lines.push(policyLine, `Facts from BatchShield's rules engine, checked ${formatYmdHm(facts.checkedAt)} UTC.`);
  const precedent = precedentLine(facts);
  if (precedent) lines.push(precedent);
  return lines.join('\n');
}

function precedentLine(facts: Pick<BriefFacts, 'product' | 'componentFamily' | 'n'>): string | undefined {
  const stats = recallPrecedent(
    cpscRecalls,
    precedentKind({ product: facts.product, componentFamily: facts.componentFamily }),
    facts.n,
  );
  return stats ? precedentParagraph(stats) : undefined;
}

function daysBetween(from: string | undefined, to: string | undefined): number | null {
  if (!from || !to) return null;
  const start = Date.parse(from);
  const end = Date.parse(to);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
  return Math.floor((end - start) / DAY_MS);
}

function serialRangeOf(lot: Lot): string | undefined {
  if (lot.serialFrom && lot.serialTo) return `${lot.serialFrom}\u2013${lot.serialTo}`;
  if (lot.serialPrefix) return `${lot.serialPrefix}*`;
  return undefined;
}

function plainStatus(status: string): string {
  return status.replaceAll('_', ' ').toLowerCase();
}

function emptyStateCounts(): Record<UnitState, number> {
  const counts = {} as Record<UnitState, number>;
  for (const state of UNIT_STATES) counts[state] = 0;
  return counts;
}

function indexBy<T>(items: readonly T[], id: (item: T) => string): Map<string, T> {
  const map = new Map<string, T>();
  for (const item of items) {
    const key = id(item);
    if (!map.has(key)) map.set(key, item);
  }
  return map;
}

function formatBaseline(rate: number): string {
  const text = (rate * 100).toFixed(4).replace(/0+$/, '').replace(/\.$/, '');
  return `${text}%`;
}

function formatYmd(iso: string | undefined): string {
  if (!iso) return 'n/a';
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return 'n/a';
  const date = new Date(ms);
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
}

function formatYmdHm(iso: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return 'n/a';
  const date = new Date(ms);
  return `${formatYmd(iso)} ${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}`;
}

function pad(value: number): string {
  return String(value).padStart(2, '0');
}
