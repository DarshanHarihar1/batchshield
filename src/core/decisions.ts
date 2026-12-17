import {
  EVIDENCE_KEYS,
  type EffectiveEvidence,
  type EvidenceKey,
  type EvidenceValue,
  type ISODateTime,
  type Lot,
  type Policy,
  type Unit,
  type UnitDecision,
} from './types';

export function decideUnit(unit: Unit, lot: Lot | undefined, policy: Policy | undefined, now: ISODateTime): UnitDecision {
  const revision = policy ? { policyRevision: policy.revision } : {};
  const base = { unitId: unit.unitId, missingKeys: [] as EvidenceKey[], ...revision };
  const evidence = (key: EvidenceKey) => unit.effectiveEvidence.find(item => item.key === key);

  if (unit.conflicts.length > 0) {
    return { ...base, state: 'NEEDS_EVIDENCE', reasonCodes: ['CONFLICT'] };
  }

  if (policy) {
    for (const rule of policy.exclusions) {
      const item = evidence(rule.key);
      if (item?.status === 'CONFIRMED' && item.value === rule.value) {
        return {
          ...base,
          state: 'EXCLUDED',
          reasonCodes: ['EXCLUDED_BY_RULE'],
          exclusion: { ruleId: rule.ruleId, label: rule.label },
        };
      }
    }
  }

  const replacement = evidence('REPLACEMENT_SHIPPED');
  if (replacement?.status === 'CONFIRMED' && replacement.value === true) {
    return { ...base, state: 'NOT_COVERED', reasonCodes: ['ALREADY_REPLACED'] };
  }

  if (policy) {
    if (lot && lot.componentFamily !== policy.componentFamily) {
      return { ...base, state: 'NOT_COVERED', reasonCodes: ['WRONG_COMPONENT'] };
    }
    const fault = evidence('FAULT_CODE');
    if (fault?.status === 'CONFIRMED' && !covered(fault.value, policy.coveredFaultCodes)) {
      return { ...base, state: 'NOT_COVERED', reasonCodes: ['FAULT_NOT_COVERED'] };
    }
  }

  // Warranty comes from the request (an agent can correct the field). Unknown does not block. Goodwill is off unless the policy says so.
  if (unit.inWarranty === false && policy?.allowGoodwill !== true) {
    return { ...base, state: 'NOT_COVERED', reasonCodes: ['OUT_OF_WARRANTY'] };
  }

  if (!policy) return { ...base, state: 'NEEDS_EVIDENCE', reasonCodes: ['POLICY_MISSING'] };
  if (policy.status === 'RETIRED') return { ...base, state: 'NEEDS_EVIDENCE', reasonCodes: ['POLICY_RETIRED'] };
  const due = Date.parse(policy.reviewDueAt);
  const at = Date.parse(now);
  if (Number.isFinite(due) && Number.isFinite(at) && due <= at) {
    return { ...base, state: 'NEEDS_EVIDENCE', reasonCodes: ['POLICY_REVIEW_DUE'] };
  }

  const required = new Set(policy.requiredEvidence);
  const missingKeys = EVIDENCE_KEYS.filter(key => required.has(key) && !qualifies(key, evidence(key)));
  if (missingKeys.length > 0) {
    return { ...base, state: 'NEEDS_EVIDENCE', reasonCodes: ['EVIDENCE_REQUIRED'], missingKeys };
  }
  return { ...base, state: 'ELIGIBLE', reasonCodes: ['ALL_EVIDENCE_CONFIRMED'] };
}

function covered(value: EvidenceValue | undefined, codes: readonly string[]): boolean {
  return value !== undefined && codes.some(code => code === value);
}

function qualifies(key: EvidenceKey, item: EffectiveEvidence | undefined): boolean {
  if (!item || item.status !== 'CONFIRMED' || item.value === undefined) return false;
  switch (key) {
    case 'SERIAL':
    case 'FAULT_CODE':
      return true;
    case 'INSTALLER_CERTIFIED':
      return item.value === true;
    case 'PHYSICAL_DAMAGE':
      return item.value === false;
    case 'REPLACEMENT_SHIPPED':
      return item.value === false;
  }
}
