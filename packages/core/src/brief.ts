import type { Lot, Policy, SignalCalculation, Unit, UnitDecision, UnitState } from './types';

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
  checkedAt: string;
  /** Count of issue ids on counted units, duplicates included. */
  requests: number;
  /** Every counted unit, sorted by serial. Excluded units stay in scope. */
  unitsInScope: { serial: string; state: UnitState }[];
  stateCounts: Record<UnitState, number>;
  policy?: { title: string; revision: string; safetyRelevant: boolean; kitSku: string };
}

const UNIT_STATES: readonly UnitState[] = ['ELIGIBLE', 'EXCLUDED', 'NOT_COVERED', 'NEEDS_EVIDENCE'];

export function buildBriefFacts(
  lot: Lot,
  signal: SignalCalculation,
  units: readonly Unit[],
  decisions: readonly UnitDecision[],
  policy?: Policy,
): BriefFacts {
  const unitById = indexBy(units, unit => unit.unitId);
  const decisionById = indexBy(decisions, decision => decision.unitId);
  const counted = signal.countedUnitIds.flatMap(unitId => {
    const unit = unitById.get(unitId);
    return unit ? [unit] : [];
  });

  const unitsInScope = counted
    .map(unit => ({
      serial: unit.serial,
      state: decisionById.get(unit.unitId)?.state ?? 'NEEDS_EVIDENCE',
    }))
    .sort((a, b) => (a.serial < b.serial ? -1 : a.serial > b.serial ? 1 : 0));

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
    checkedAt: signal.checkedAt,
    requests,
    unitsInScope,
    stateCounts,
  };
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
  return facts;
}

export function templateBrief(actionId: string, facts: BriefFacts): string {
  const multiplier = facts.multiplier === null ? 'n/a' : facts.multiplier.toFixed(1);
  const expected = facts.expectedCount === null ? 'n/a' : facts.expectedCount.toFixed(2);
  const scope = facts.unitsInScope.map(unit => `${unit.serial} (${unit.state})`).join(', ');
  const count = facts.unitsInScope.length;
  const policyLine = facts.policy
    ? `Policy: ${facts.policy.title} (revision ${facts.policy.revision}) · remedy kit ${facts.policy.kitSku} · routing notes need approval in BatchShield.`
    : 'No active policy for this component.';
  return [
    `BatchShield brief [BS:${actionId}]`,
    'Suspected lot signal — not a confirmed defect.',
    `Lot ${facts.lotId} · ${facts.product} · ${facts.componentFamily}`,
    `${facts.n} units reported ${facts.countRuleKey} · ${facts.shippedUnits} shipped · ${multiplier}× expected (expected ${expected} in ${facts.windowDays} days, baseline ${formatBaseline(facts.baselineRatePerWindow)})`,
    `${facts.requests} requests · first report ${formatYmd(facts.firstReportAt)} · threshold crossed by the report on ${formatYmd(facts.thresholdCrossedAt)}`,
    `Units in safety scope (${count}): ${scope}`,
    `All ${count} units remain in safety scope, including excluded units.`,
    policyLine,
    `Facts from BatchShield's rules engine, checked ${formatYmdHm(facts.checkedAt)} UTC.`,
  ].join('\n');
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
