import { describe, expect, it } from 'vitest';
import {
  EVIDENCE_KEYS,
  decideUnit,
  type EffectiveEvidence,
  type EvidenceKey,
  type EvidenceValue,
  type Lot,
  type Policy,
  type Unit,
  type UnitConflict,
} from '../../src/core/index';

const T = '2026-12-17T12:00:00.000Z';
const FUTURE = '2027-06-01T00:00:00.000Z';

const effects = (
  values: Partial<Record<EvidenceKey, { status: EffectiveEvidence['status']; value?: EvidenceValue }>>,
): EffectiveEvidence[] =>
  EVIDENCE_KEYS.map(key => {
    const row = values[key];
    const status = row?.status ?? 'CONFIRMED';
    const value = row?.value ?? (key === 'INSTALLER_CERTIFIED' ? true : key === 'PHYSICAL_DAMAGE' || key === 'REPLACEMENT_SHIPPED' ? false : key === 'FAULT_CODE' ? 'E-RLY-07' : 'SN-1');
    const result: EffectiveEvidence = {
      key,
      status,
      evidenceIds: status === 'MISSING' || status === 'CONFLICT' ? (status === 'CONFLICT' ? [`e-${key}`] : []) : [`e-${key}`],
      issueIds: status === 'MISSING' ? [] : ['1'],
    };
    if ((status === 'CONFIRMED' || status === 'UNCONFIRMED') && row?.value !== undefined) result.value = row.value;
    else if ((status === 'CONFIRMED' || status === 'UNCONFIRMED') && row === undefined) result.value = value;
    return result;
  });

const ready = effects({});

const lot = (over: Partial<Lot> = {}): Lot => ({
  lotId: 'B26-09',
  revision: 'r1',
  product: 'Charger',
  componentFamily: 'relay-module',
  shippedUnits: 10,
  shipStart: T,
  baselineRatePerWindow: 0.5,
  windowDays: 90,
  countRule: { all: true },
  unitReplacementCents: 1,
  fieldKitCents: 1,
  source: 'test',
  effectiveDate: T,
  importedBy: 'admin',
  importedAt: T,
  ...over,
});

const policy = (over: Partial<Policy> = {}): Policy => ({
  policyId: 'relay',
  revision: '2.1',
  contentHash: 'h',
  status: 'ACTIVE',
  reviewDueAt: FUTURE,
  sopTitle: 'Relay Fault Field Repair 2.1',
  componentFamily: 'relay-module',
  coveredFaultCodes: ['E-RLY-07'],
  requiredEvidence: [...EVIDENCE_KEYS],
  exclusions: [
    { ruleId: 'EXCL-INSTALLER', key: 'INSTALLER_CERTIFIED', value: false, label: 'Installer not certified' },
    { ruleId: 'EXCL-DAMAGE', key: 'PHYSICAL_DAMAGE', value: true, label: 'Physical damage' },
  ],
  safetyRelevant: true,
  remedy: { kitSku: 'KIT-RLY-26', actor: 'AUTHORISED_TECH', summary: 'Replace relay module' },
  investigationOwnerAccountId: 'admin',
  safetyReviewerAccountId: 'admin',
  approverAccountId: 'admin',
  approvedBy: 'admin',
  approvedAt: T,
  ...over,
});

const conflict = (kind: UnitConflict['kind'], key?: EvidenceKey): UnitConflict => ({
  kind,
  ...(key ? { key } : {}),
  evidenceIds: ['e1'],
  reason: kind,
});

const sample = (over: Partial<Unit> = {}): Unit => ({
  unitId: 'u1',
  serial: 'SN-1',
  lot: { status: 'RESOLVED', lotId: 'B26-09', method: 'BATCH' },
  observedAt: T,
  issueIds: ['1'],
  ticketKeys: ['R-1'],
  canonicalIssueId: '1',
  evidenceIds: [],
  effectiveEvidence: ready,
  conflicts: [],
  ...over,
});

describe('decisions', () => {
  const active = policy();
  const family = lot();

  it('row 1: any conflict needs evidence and beats an exclusion', () => {
    const decision = decideUnit(sample({ conflicts: [conflict('EVIDENCE', 'PHYSICAL_DAMAGE')] }), family, active, T);
    expect(decision).toMatchObject({
      state: 'NEEDS_EVIDENCE',
      reasonCodes: ['CONFLICT'],
      missingKeys: [],
      policyRevision: '2.1',
    });
    expect(decision.exclusion).toBeUndefined();
    const beaten = decideUnit(
      sample({
        conflicts: [conflict('LOT')],
        effectiveEvidence: effects({ INSTALLER_CERTIFIED: { status: 'CONFIRMED', value: false } }),
      }),
      family,
      active,
      T,
    );
    expect(beaten.reasonCodes).toEqual(['CONFLICT']);
    expect(decideUnit(sample({ conflicts: [conflict('IDENTITY')] }), family, undefined, T).policyRevision).toBeUndefined();
  });

  it('row 2: the first confirmed exclusion wins, on any policy status', () => {
    const excluded = decideUnit(
      sample({ effectiveEvidence: effects({ INSTALLER_CERTIFIED: { status: 'CONFIRMED', value: false } }) }),
      family,
      active,
      T,
    );
    expect(excluded).toMatchObject({
      state: 'EXCLUDED',
      reasonCodes: ['EXCLUDED_BY_RULE'],
      missingKeys: [],
      exclusion: { ruleId: 'EXCL-INSTALLER', label: 'Installer not certified' },
      policyRevision: '2.1',
    });
    const damage = decideUnit(
      sample({
        effectiveEvidence: effects({
          INSTALLER_CERTIFIED: { status: 'CONFIRMED', value: true },
          PHYSICAL_DAMAGE: { status: 'CONFIRMED', value: true },
          REPLACEMENT_SHIPPED: { status: 'CONFIRMED', value: true },
        }),
      }),
      family,
      policy({ status: 'RETIRED', reviewDueAt: T }),
      T,
    );
    expect(damage.exclusion?.ruleId).toBe('EXCL-DAMAGE');
    expect(damage.reasonCodes).toEqual(['EXCLUDED_BY_RULE']);

    const unconfirmed = decideUnit(
      sample({ effectiveEvidence: effects({ INSTALLER_CERTIFIED: { status: 'UNCONFIRMED', value: false } }) }),
      family,
      active,
      T,
    );
    expect(unconfirmed.reasonCodes).toEqual(['EVIDENCE_REQUIRED']);
    const stringFalse = decideUnit(
      sample({ effectiveEvidence: effects({ INSTALLER_CERTIFIED: { status: 'CONFIRMED', value: 'false' } }) }),
      family,
      active,
      T,
    );
    expect(stringFalse.state).not.toBe('EXCLUDED');
  });

  it('row 3: confirmed replacement shipped is not covered, before component and policy checks', () => {
    const replaced = decideUnit(
      sample({ effectiveEvidence: effects({ REPLACEMENT_SHIPPED: { status: 'CONFIRMED', value: true }, FAULT_CODE: { status: 'CONFIRMED', value: 'OTHER' } }) }),
      lot({ componentFamily: 'other-family' }),
      undefined,
      T,
    );
    expect(replaced).toMatchObject({ state: 'NOT_COVERED', reasonCodes: ['ALREADY_REPLACED'], missingKeys: [] });
    expect(replaced.policyRevision).toBeUndefined();
    expect(replaced.exclusion).toBeUndefined();
  });

  it('row 4: wrong component wins over an uncovered fault; an unconfirmed fault does not', () => {
    const wrong = decideUnit(
      sample({ effectiveEvidence: effects({ FAULT_CODE: { status: 'CONFIRMED', value: 'OTHER' } }) }),
      lot({ componentFamily: 'contactor' }),
      active,
      T,
    );
    expect(wrong).toMatchObject({ state: 'NOT_COVERED', reasonCodes: ['WRONG_COMPONENT'], missingKeys: [], policyRevision: '2.1' });

    const uncovered = decideUnit(
      sample({ effectiveEvidence: effects({ FAULT_CODE: { status: 'CONFIRMED', value: 'OTHER' }, SERIAL: { status: 'MISSING' } }) }),
      undefined,
      active,
      T,
    );
    expect(uncovered).toMatchObject({ state: 'NOT_COVERED', reasonCodes: ['FAULT_NOT_COVERED'], missingKeys: [] });

    const openFault = decideUnit(
      sample({ effectiveEvidence: effects({ FAULT_CODE: { status: 'UNCONFIRMED', value: 'OTHER' } }) }),
      family,
      active,
      T,
    );
    expect(openFault).toMatchObject({ state: 'NEEDS_EVIDENCE', reasonCodes: ['EVIDENCE_REQUIRED'], missingKeys: ['FAULT_CODE'] });
  });

  it('row 5: missing, retired, and due policies need evidence, in that order', () => {
    expect(decideUnit(sample(), family, undefined, T)).toEqual({
      unitId: 'u1',
      state: 'NEEDS_EVIDENCE',
      reasonCodes: ['POLICY_MISSING'],
      missingKeys: [],
    });
    const retired = decideUnit(sample(), family, policy({ status: 'RETIRED', reviewDueAt: T }), T);
    expect(retired).toMatchObject({ state: 'NEEDS_EVIDENCE', reasonCodes: ['POLICY_RETIRED'], missingKeys: [], policyRevision: '2.1' });
    const due = decideUnit(sample(), family, policy({ reviewDueAt: T }), T);
    expect(due.reasonCodes).toEqual(['POLICY_REVIEW_DUE']);
    const justDue = decideUnit(sample(), family, policy({ reviewDueAt: T }), T);
    expect(justDue.state).toBe('NEEDS_EVIDENCE');
    const stillGood = decideUnit(sample(), family, policy({ reviewDueAt: new Date(Date.parse(T) + 1).toISOString() }), T);
    expect(stillGood.state).toBe('ELIGIBLE');
  });

  it('row 6: lists non-qualifying required keys in evidence-key order', () => {
    const decision = decideUnit(
      sample({
        effectiveEvidence: effects({
          SERIAL: { status: 'UNCONFIRMED', value: 'SN-1' },
          FAULT_CODE: { status: 'CONFIRMED', value: 'E-RLY-07' },
          INSTALLER_CERTIFIED: { status: 'MISSING' },
          PHYSICAL_DAMAGE: { status: 'CONFIRMED', value: true },
          REPLACEMENT_SHIPPED: { status: 'CONFIRMED', value: false },
        }),
      }),
      family,
      policy({
        exclusions: [],
        requiredEvidence: ['PHYSICAL_DAMAGE', 'SERIAL', 'INSTALLER_CERTIFIED', 'REPLACEMENT_SHIPPED'],
      }),
      T,
    );
    expect(decision).toMatchObject({
      state: 'NEEDS_EVIDENCE',
      reasonCodes: ['EVIDENCE_REQUIRED'],
      missingKeys: ['SERIAL', 'INSTALLER_CERTIFIED', 'PHYSICAL_DAMAGE'],
    });

    const installerFalse = decideUnit(
      sample({ effectiveEvidence: effects({ INSTALLER_CERTIFIED: { status: 'CONFIRMED', value: false } }) }),
      family,
      policy({ exclusions: [] }),
      T,
    );
    expect(installerFalse.missingKeys).toEqual(['INSTALLER_CERTIFIED']);

    const anySerial = decideUnit(
      sample({ effectiveEvidence: effects({ SERIAL: { status: 'CONFIRMED', value: 'NOT-THE-UNIT-SERIAL' } }) }),
      family,
      active,
      T,
    );
    expect(anySerial.state).toBe('ELIGIBLE');
  });

  it('row 7: all qualifying confirmations are eligible', () => {
    const decision = decideUnit(sample(), undefined, active, T);
    expect(decision).toEqual({
      unitId: 'u1',
      state: 'ELIGIBLE',
      reasonCodes: ['ALL_EVIDENCE_CONFIRMED'],
      missingKeys: [],
      policyRevision: '2.1',
    });
    const partialPolicy = decideUnit(
      sample({ effectiveEvidence: effects({ INSTALLER_CERTIFIED: { status: 'MISSING' }, PHYSICAL_DAMAGE: { status: 'MISSING' } }) }),
      family,
      policy({ requiredEvidence: ['SERIAL', 'FAULT_CODE'] }),
      T,
    );
    expect(partialPolicy.state).toBe('ELIGIBLE');
    expect(partialPolicy.missingKeys).toEqual([]);
  });

  it('treats a confirmed out-of-warranty unit as not covered unless goodwill is allowed', () => {
    const out = decideUnit(sample({ inWarranty: false }), family, active, T);
    expect(out).toMatchObject({ state: 'NOT_COVERED', reasonCodes: ['OUT_OF_WARRANTY'], missingKeys: [] });

    expect(decideUnit(sample(), family, active, T).state).toBe('ELIGIBLE');
    expect(decideUnit(sample({ inWarranty: 'unknown' }), family, active, T).state).toBe('ELIGIBLE');
    expect(decideUnit(sample({ inWarranty: true }), family, active, T).state).toBe('ELIGIBLE');
    expect(decideUnit(sample({ inWarranty: false }), family, policy({ allowGoodwill: true }), T).state).toBe('ELIGIBLE');

    const excluded = decideUnit(
      sample({
        inWarranty: false,
        effectiveEvidence: effects({ PHYSICAL_DAMAGE: { status: 'CONFIRMED', value: true } }),
      }),
      family,
      active,
      T,
    );
    expect(excluded.reasonCodes).toEqual(['EXCLUDED_BY_RULE']);

    const replaced = decideUnit(
      sample({
        inWarranty: false,
        effectiveEvidence: effects({ REPLACEMENT_SHIPPED: { status: 'CONFIRMED', value: true } }),
      }),
      family,
      active,
      T,
    );
    expect(replaced.reasonCodes).toEqual(['ALREADY_REPLACED']);

    const uncovered = decideUnit(
      sample({
        inWarranty: false,
        effectiveEvidence: effects({ FAULT_CODE: { status: 'CONFIRMED', value: 'E-OTHER' } }),
      }),
      family,
      active,
      T,
    );
    expect(uncovered.reasonCodes).toEqual(['FAULT_NOT_COVERED']);

    expect(decideUnit(sample({ inWarranty: false }), family, undefined, T)).toMatchObject({
      state: 'NOT_COVERED',
      reasonCodes: ['OUT_OF_WARRANTY'],
    });
  });
});
