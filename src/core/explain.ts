import { hashId } from './identity';
import type {
  EvidenceItem,
  EvidenceKey,
  EvidenceValue,
  Id,
  Lot,
  Policy,
  EvidenceSource,
  ReasonCode,
  Unit,
  UnitDecision,
  UnitState,
} from './types';

export const EVIDENCE_LABEL: Record<EvidenceKey, string> = {
  SERIAL: 'serial number',
  FAULT_CODE: 'fault code',
  INSTALLER_CERTIFIED: 'installer certificate',
  PHYSICAL_DAMAGE: 'physical damage check',
  REPLACEMENT_SHIPPED: 'replacement already shipped check',
};

export const STATE_TEXT: Record<UnitState, string> = {
  ELIGIBLE: 'eligible for field repair',
  EXCLUDED: 'excluded from kit routing (stays in safety scope)',
  NOT_COVERED: 'not covered',
  NEEDS_EVIDENCE: 'needs evidence',
};

export const SOURCE_TEXT: Record<EvidenceSource, string> = {
  REQUEST_FORM: 'request form',
  CUSTOMER_TEXT: 'customer text',
  DEVICE_LOG: 'device log',
  AGENT_CONFIRMED: 'agent confirmed',
  TECH_INSPECTION: 'tech inspection',
};

const EVIDENCE_STATUS_TEXT = {
  CONFIRMED: 'confirmed',
  UNCONFIRMED: 'unconfirmed',
  MISSING: 'missing',
  CONFLICT: 'conflict',
} as const;

/** Plain words for an evidence status. Unknown values stay words, never the raw code. */
export function evidenceStatusText(status: string): string {
  if (status in EVIDENCE_STATUS_TEXT) return EVIDENCE_STATUS_TEXT[status as keyof typeof EVIDENCE_STATUS_TEXT];
  return 'unknown';
}

/** Plain words for an evidence source. Unknown values stay words, never the raw code. */
export function evidenceSourceText(source: string): string {
  if (source in SOURCE_TEXT) return SOURCE_TEXT[source as keyof typeof SOURCE_TEXT];
  return 'other';
}

const RULE_TEXT: Record<ReasonCode, string> = {
  CONFLICT: 'confirmed values disagree',
  EXCLUDED_BY_RULE: 'a policy exclusion applies',
  ALREADY_REPLACED: 'a replacement was already shipped',
  WRONG_COMPONENT: 'the component is not covered by the policy',
  FAULT_NOT_COVERED: 'the fault code is not covered by the policy',
  OUT_OF_WARRANTY: 'out of warranty',
  POLICY_MISSING: 'no active policy',
  POLICY_RETIRED: 'the policy is retired',
  POLICY_REVIEW_DUE: 'the policy is past its review date',
  EVIDENCE_REQUIRED: 'required evidence is missing or unconfirmed',
  ALL_EVIDENCE_CONFIRMED: 'all required evidence is confirmed',
  BUILT_AFTER_FIX: 'built after the fix — the fix may not have worked',
};

const ASK_LINE: Partial<Record<EvidenceKey, string>> = {
  SERIAL: 'the serial number from the label on the unit (a photo of the label is fine)',
  FAULT_CODE: 'the fault code shown on the display',
  INSTALLER_CERTIFIED: "a copy of the electrician's or installer's certificate for this installation",
  PHYSICAL_DAMAGE: 'a photo of the unit showing whether there is any visible damage',
};

export interface ChaseFacts {
  unitId: Id;
  serial: string;
  product: string;
  lotId: Id;
  ask: EvidenceKey[];
  internalChecks: EvidenceKey[];
  chaseId: Id;
}

export interface UnitExplanation {
  serial: string;
  state: UnitState;
  stateText: string;
  rules: { code: ReasonCode; text: string }[];
  exclusion?: string;
  missing: { key: EvidenceKey; label: string }[];
  evidence: {
    key: EvidenceKey;
    label: string;
    status: Unit['effectiveEvidence'][number]['status'];
    value: string | null;
    source: string | null;
    sourceRef: string | null;
    confirmed: boolean;
    ticketKey: string | null;
  }[];
  tickets: string[];
  policy: string | null;
}

export function chaseFacts(
  unit: Unit,
  decision: UnitDecision,
  lot: Lot,
  evidence: readonly EvidenceItem[],
): ChaseFacts | null {
  if (decision.state !== 'NEEDS_EVIDENCE') return null;
  const ask = decision.missingKeys.filter(key => key !== 'REPLACEMENT_SHIPPED');
  if (ask.length === 0) return null;
  const internalChecks = decision.missingKeys.filter(key => key === 'REPLACEMENT_SHIPPED');
  // chaseId = hashId('chase', unitId, [key, cycle] per asked key). cycle counts that key's items on this unit that are retracted or superseded, so the same gap keeps one id and a gap that returns gets a new one.
  const chaseId = hashId(
    'chase',
    unit.unitId,
    ask.map(key => [key, cycleOf(unit, evidence, key)]),
  );
  return {
    unitId: unit.unitId,
    serial: unit.serial,
    product: lot.product,
    lotId: lot.lotId,
    ask,
    internalChecks,
    chaseId,
  };
}

export function templateEvidenceRequest(facts: ChaseFacts): string {
  const subject = facts.serial ? `your ${facts.product}, serial ${facts.serial}` : `your ${facts.product}`;
  const lines = [
    'Hello,',
    '',
    `Thank you for the information about ${subject}.`,
    'To continue the repair review, please send:',
  ];
  for (const key of facts.ask) {
    const line = ASK_LINE[key];
    if (line) lines.push(`- ${line}`);
  }
  lines.push('', 'A reply on this request is enough. Please do not try to repair the unit yourself.');
  return lines.join('\n');
}

export function explainUnit(
  unit: Unit,
  decision: UnitDecision,
  policy: Policy | undefined,
  evidence: readonly EvidenceItem[],
): UnitExplanation {
  const explanation: UnitExplanation = {
    serial: unit.serial,
    state: decision.state,
    stateText: STATE_TEXT[decision.state],
    rules: decision.reasonCodes.map(code => ({ code, text: ruleText(code, decision) })),
    missing: decision.missingKeys.map(key => ({ key, label: EVIDENCE_LABEL[key] })),
    evidence: unit.effectiveEvidence.map(effect => {
      const item = newestCited(effect.evidenceIds, evidence);
      return {
        key: effect.key,
        label: EVIDENCE_LABEL[effect.key],
        status: effect.status,
        value: formatEvidenceValue(effect.value),
        source: item?.source ?? null,
        sourceRef: item?.sourceRef ?? null,
        confirmed: item?.confirmed ?? false,
        ticketKey: item?.ticketKey ?? null,
      };
    }),
    tickets: [...unit.ticketKeys],
    policy: policy ? `${policy.sopTitle} (revision ${policy.revision})` : null,
  };
  if (decision.exclusion) explanation.exclusion = decision.exclusion.label;
  return explanation;
}

function ruleText(code: ReasonCode, decision: UnitDecision): string {
  if (code === 'EXCLUDED_BY_RULE' && decision.exclusion?.label) {
    return `a policy exclusion applies: ${decision.exclusion.label}`;
  }
  return RULE_TEXT[code];
}

function formatEvidenceValue(value: EvidenceValue | undefined): string | null {
  if (value === undefined) return null;
  if (value === true) return 'yes';
  if (value === false) return 'no';
  if (value === 'unknown') return 'unknown';
  return value;
}

/** Newest non-retracted item whose id is in `ids`. Later observedAt wins; a tie keeps the later array entry. */
function newestCited(ids: readonly Id[], evidence: readonly EvidenceItem[]): EvidenceItem | undefined {
  const wanted = new Set(ids);
  let best: EvidenceItem | undefined;
  let bestAt = Number.NEGATIVE_INFINITY;
  let bestIndex = -1;
  for (let index = 0; index < evidence.length; index += 1) {
    const item = evidence[index];
    if (!item || !wanted.has(item.evidenceId) || item.retractedAt !== undefined) continue;
    const parsed = Date.parse(item.observedAt);
    const at = Number.isFinite(parsed) ? parsed : Number.NEGATIVE_INFINITY;
    if (!best || at > bestAt || (at === bestAt && index > bestIndex)) {
      best = item;
      bestAt = at;
      bestIndex = index;
    }
  }
  return best;
}

function cycleOf(unit: Unit, evidence: readonly EvidenceItem[], key: EvidenceKey): number {
  const issues = new Set(unit.issueIds);
  const seen = new Set<string>();
  const mine: EvidenceItem[] = [];
  const superseded = new Set<string>();
  for (const item of evidence) {
    if (!issues.has(item.issueId) || seen.has(item.evidenceId)) continue;
    seen.add(item.evidenceId);
    for (const id of item.supersedes) superseded.add(id);
    if (item.key === key) mine.push(item);
  }
  let cycle = 0;
  for (const item of mine) {
    if (item.retractedAt !== undefined || superseded.has(item.evidenceId)) cycle += 1;
  }
  return cycle;
}
