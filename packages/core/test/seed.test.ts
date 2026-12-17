// Reviewer-written acceptance test: PLAN.md §12 seed numbers. Do not edit to make it pass.
import { describe, expect, it } from 'vitest';
import {
  buildUnits,
  computeSignal,
  decideUnit,
  hashId,
  type EvidenceItem,
  type EvidenceKey,
  type FieldMapping,
  type Lot,
  type NormalizedTicket,
  type Policy,
  type RawTicket,
  type Unit,
  normalizeIntake,
} from '../src/index';

const T = '2026-12-17T12:00:00.000Z';
const DAY = 86_400_000;
const at = (days: number) => new Date(Date.parse(T) + days * DAY).toISOString();
const INSTALL = 'install-1';

const mapping: FieldMapping = {
  projectIds: ['10202'],
  fields: { serial: 'cf_s', batch: 'cf_b', faultCode: 'cf_f', installerCertified: 'cf_i', reportedAt: 'cf_r' },
};

const lot = (over: Partial<Lot>): Lot => ({
  lotId: 'B26-09',
  revision: 'r1',
  product: 'VoltHome Charger Gen-3',
  componentFamily: 'relay-module',
  serialPrefix: 'VH3-B2609-',
  shippedUnits: 120,
  shipStart: at(-110),
  shipEnd: at(-90),
  baselineRatePerWindow: 0.005,
  windowDays: 90,
  countRule: { faultCodes: ['E-RLY-07'] },
  unitReplacementCents: 120000,
  fieldKitCents: 9000,
  source: 'seed',
  effectiveDate: at(-110),
  importedBy: 'admin',
  importedAt: T,
  ...over,
});
const LOTS: Lot[] = [
  lot({}),
  lot({ lotId: 'B25-11', serialPrefix: 'VH3-B2511-', shippedUnits: 250, shipStart: at(-200), shipEnd: at(-180) }),
];

const policy: Policy = {
  policyId: 'relay-fault-field-repair',
  revision: '2.1',
  contentHash: 'h',
  status: 'ACTIVE',
  reviewDueAt: at(120),
  sopTitle: 'Relay Fault Field Repair 2.1',
  componentFamily: 'relay-module',
  coveredFaultCodes: ['E-RLY-07'],
  requiredEvidence: ['SERIAL', 'FAULT_CODE', 'INSTALLER_CERTIFIED', 'PHYSICAL_DAMAGE', 'REPLACEMENT_SHIPPED'],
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
};

const raw = (n: number, days: number, f: Record<string, unknown>): RawTicket => ({
  issueId: String(20000 + n),
  key: `RMA-${n}`,
  projectId: '10202',
  created: T, // seeded history: real creation is "now", Reported at carries the history
  fields: { cf_r: at(days), ...f },
});

const S = (s: string) => `VH3-B2609-${s}`;
const RAWS: RawTicket[] = [
  raw(1, -19, { cf_s: S('00412'), cf_b: 'B26-09', cf_f: { value: 'E-RLY-07' }, cf_i: { value: 'Yes' } }),
  raw(2, -14, { cf_s: S('00415'), cf_b: 'B26-09', cf_f: { value: 'E-RLY-07' }, cf_i: { value: 'Yes' } }),
  raw(3, -9, { cf_s: S('00417'), cf_b: 'B26-09', cf_f: { value: 'E-RLY-07' }, cf_i: { value: 'Yes' } }),
  raw(4, -4, { cf_s: S('00418'), cf_b: 'B26-09', cf_f: { value: 'E-RLY-07' }, cf_i: { value: 'Unknown' } }),
  raw(5, 0, { cf_s: S('00421'), cf_b: 'B26-09', cf_f: { value: 'E-RLY-07' }, cf_i: { value: 'No' } }),
  raw(6, -2, { cf_s: `  ${S('00412').toLowerCase()} `, cf_b: 'b26-09', cf_f: { value: 'E-RLY-07' } }), // duplicate of unit 1
  raw(7, -7, { cf_s: 'VH3-B2511-01133', cf_b: 'B25-11', cf_f: { value: 'E-RLY-07' } }),
  raw(8, -1, { cf_b: 'B26-09', cf_f: { value: 'E-RLY-07' } }), // batch only, no serial
];

const normalize = (r: RawTicket): NormalizedTicket => {
  const res = normalizeIntake(r, mapping);
  if (!res.accepted) throw new Error(`rejected ${r.key}`);
  return res.ticket;
};

let seq = 0;
const confirm = (issue: number, key: EvidenceKey, value: string | boolean): EvidenceItem => ({
  evidenceId: `conf-${++seq}`,
  key,
  value,
  issueId: String(20000 + issue),
  ticketKey: `RMA-${issue}`,
  source: key === 'FAULT_CODE' ? 'DEVICE_LOG' : 'AGENT_CONFIRMED',
  sourceVersion: 'v1',
  observedAt: T,
  confirmed: true,
  confirmedBy: 'admin',
  confirmedAt: T,
  supersedes: [],
});
const allConfirmed = (issue: number, serial: string, installer: boolean | null): EvidenceItem[] => [
  confirm(issue, 'SERIAL', serial),
  confirm(issue, 'FAULT_CODE', 'E-RLY-07'),
  ...(installer === null ? [] : [confirm(issue, 'INSTALLER_CERTIFIED', installer)]),
  confirm(issue, 'PHYSICAL_DAMAGE', false),
  confirm(issue, 'REPLACEMENT_SHIPPED', false),
];
const CONFIRMATIONS: EvidenceItem[] = [
  ...allConfirmed(1, S('00412'), true),
  ...allConfirmed(2, S('00415'), true),
  ...allConfirmed(3, S('00417'), true),
  ...allConfirmed(4, S('00418'), null), // "an electrician put it in"
  ...allConfirmed(5, S('00421'), false), // installer not certified, confirmed
  confirm(7, 'SERIAL', 'VH3-B2511-01133'),
  confirm(7, 'FAULT_CODE', 'E-RLY-07'),
];

const run = (raws: RawTicket[], extra: EvidenceItem[], now = T) => {
  const { units, unresolved } = buildUnits(raws.map(normalize), extra, LOTS, INSTALL);
  const bySerial = (s: string): Unit => {
    const u = units.find((x) => x.serial === s);
    if (!u) throw new Error(`no unit ${s}`);
    return u;
  };
  const decide = (s: string) => decideUnit(bySerial(s), LOTS[0], policy, now);
  const signal = computeSignal(LOTS[0]!, units, now);
  const sibling = computeSignal(LOTS[1]!, units, now);
  return { units, unresolved, bySerial, decide, signal, sibling };
};

describe('seed fixture (PLAN §12)', () => {
  const s = run(RAWS, CONFIRMATIONS);

  it('builds 6 units; the duplicate folds into unit 1', () => {
    expect(s.units).toHaveLength(6);
    const u1 = s.bySerial(S('00412'));
    expect(u1.issueIds).toEqual(['20001', '20006']);
    expect(u1.observedAt).toBe(at(-19)); // later duplicate does not refresh it
    expect(u1.canonicalIssueId).toBe('20001');
    expect(u1.unitId).toBe(hashId(INSTALL, S('00412')));
    expect(u1.lot).toEqual({ status: 'RESOLVED', lotId: 'B26-09', method: 'BATCH' });
  });

  it('signal: 5 units / 120 shipped, 8.3x expected, 6 requests', () => {
    expect(s.signal.status).toBe('SUSPECTED');
    expect(s.signal.n).toBe(5);
    expect(s.signal.shippedUnits).toBe(120);
    expect(s.signal.expectedCount).toBeCloseTo(0.6, 10);
    expect(s.signal.multiplier!.toFixed(1)).toBe('8.3');
    const requests = s.signal.countedUnitIds
      .map((id) => s.units.find((u) => u.unitId === id)!.issueIds.length)
      .reduce((a, b) => a + b, 0);
    expect(requests).toBe(6);
    expect(s.signal.firstReportAt).toBe(at(-19));
    expect(s.signal.thresholdCrossedAt).toBe(at(-9)); // 3rd unit: 3 / 0.6 = 5x
    expect(s.signal.countRuleKey).toBe('E-RLY-07');
  });

  it('sibling lot B25-11: 1 of 250, expected 1.25, 0.8x, threshold not met', () => {
    expect(s.sibling.status).toBe('NORMAL');
    expect(s.sibling.n).toBe(1);
    expect(s.sibling.expectedCount).toBeCloseTo(1.25, 10);
    expect(s.sibling.multiplier).toBeCloseTo(0.8, 10);
  });

  it('decisions: 3 eligible, 1 needs evidence, 1 excluded', () => {
    for (const x of ['00412', '00415', '00417']) expect(s.decide(S(x)).state).toBe('ELIGIBLE');
    const d418 = s.decide(S('00418'));
    expect(d418.state).toBe('NEEDS_EVIDENCE');
    expect(d418.missingKeys).toEqual(['INSTALLER_CERTIFIED']);
    const d421 = s.decide(S('00421'));
    expect(d421.state).toBe('EXCLUDED');
    expect(d421.exclusion?.ruleId).toBe('EXCL-INSTALLER');
    expect(s.signal.countedUnitIds).toContain(s.bySerial(S('00421')).unitId); // still in safety scope
  });

  it('batch-only request is associated but unresolved and not counted', () => {
    expect(s.unresolved).toContainEqual(
      expect.objectContaining({ issueId: '20008', reason: 'SERIAL_MISSING', lotId: 'B26-09' }),
    );
  });

  it('replaying the same events adds nothing', () => {
    const again = run([...RAWS, ...RAWS], [...CONFIRMATIONS, ...CONFIRMATIONS]);
    expect(again.units).toEqual(s.units);
    expect(again.signal).toEqual(s.signal);
  });

  it('confirming the 00418 installer certificate: 4 eligible, signal unchanged', () => {
    const r = run(RAWS, [...CONFIRMATIONS, confirm(4, 'INSTALLER_CERTIFIED', true)]);
    expect(r.decide(S('00418')).state).toBe('ELIGIBLE');
    expect(r.signal.n).toBe(5);
  });

  it('damage confirmed on 00415: excluded but still counted', () => {
    const r = run(RAWS, [...CONFIRMATIONS, confirm(2, 'PHYSICAL_DAMAGE', true)]);
    // the earlier PHYSICAL_DAMAGE=false confirmation must be explicitly superseded
    const prev = CONFIRMATIONS.find((c) => c.issueId === '20002' && c.key === 'PHYSICAL_DAMAGE')!;
    const corrected = { ...confirm(2, 'PHYSICAL_DAMAGE', true), supersedes: [prev.evidenceId] };
    const r2 = run(RAWS, [...CONFIRMATIONS, corrected]);
    expect(r.decide(S('00415')).state).toBe('NEEDS_EVIDENCE'); // two active confirmations disagree: fail closed
    expect(r2.decide(S('00415')).state).toBe('EXCLUDED');
    expect(r2.decide(S('00415')).exclusion?.ruleId).toBe('EXCL-DAMAGE');
    expect(r2.signal.n).toBe(5);
  });

  it('new hand-typed RMA 00430 with confirmed evidence: 6 units, 10x', () => {
    const r = run(
      [...RAWS, raw(9, 0, { cf_s: S('00430'), cf_b: 'B26-09', cf_f: { value: 'E-RLY-07' } })],
      [...CONFIRMATIONS, ...allConfirmed(9, S('00430'), true)],
    );
    expect(r.signal.n).toBe(6);
    expect(r.signal.multiplier).toBeCloseTo(10, 10);
    expect(r.decide(S('00430')).state).toBe('ELIGIBLE');
  });
});
