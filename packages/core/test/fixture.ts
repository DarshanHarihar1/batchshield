// Shared PLAN.md §12 seed fixture (reviewer-written). Used by seed.test.ts and plans.seed.test.ts.
import {
  buildUnits,
  computeSignal,
  decideUnit,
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

export const T = '2026-12-17T12:00:00.000Z';
export const DAY = 86_400_000;
export const at = (days: number) => new Date(Date.parse(T) + days * DAY).toISOString();
export const INSTALL = 'install-1';

export const mapping: FieldMapping = {
  projectIds: ['10202'],
  fields: { serial: 'cf_s', batch: 'cf_b', faultCode: 'cf_f', installerCertified: 'cf_i', reportedAt: 'cf_r' },
};

export const lot = (over: Partial<Lot>): Lot => ({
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
export const LOTS: Lot[] = [
  lot({}),
  lot({ lotId: 'B25-11', serialPrefix: 'VH3-B2511-', shippedUnits: 250, shipStart: at(-200), shipEnd: at(-180) }),
];

export const policy: Policy = {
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

export const raw = (n: number, days: number, f: Record<string, unknown>): RawTicket => ({
  issueId: String(20000 + n),
  key: `RMA-${n}`,
  projectId: '10202',
  created: T, // seeded history: real creation is "now", Reported at carries the history
  fields: { cf_r: at(days), ...f },
});

export const S = (s: string) => `VH3-B2609-${s}`;
export const RAWS: RawTicket[] = [
  raw(1, -19, { cf_s: S('00412'), cf_b: 'B26-09', cf_f: { value: 'E-RLY-07' }, cf_i: { value: 'Yes' } }),
  raw(2, -14, { cf_s: S('00415'), cf_b: 'B26-09', cf_f: { value: 'E-RLY-07' }, cf_i: { value: 'Yes' } }),
  raw(3, -9, { cf_s: S('00417'), cf_b: 'B26-09', cf_f: { value: 'E-RLY-07' }, cf_i: { value: 'Yes' } }),
  raw(4, -4, { cf_s: S('00418'), cf_b: 'B26-09', cf_f: { value: 'E-RLY-07' }, cf_i: { value: 'Unknown' } }),
  raw(5, 0, { cf_s: S('00421'), cf_b: 'B26-09', cf_f: { value: 'E-RLY-07' }, cf_i: { value: 'No' } }),
  raw(6, -2, { cf_s: `  ${S('00412').toLowerCase()} `, cf_b: 'b26-09', cf_f: { value: 'E-RLY-07' } }), // duplicate of unit 1
  raw(7, -7, { cf_s: 'VH3-B2511-01133', cf_b: 'B25-11', cf_f: { value: 'E-RLY-07' } }),
  raw(8, -1, { cf_b: 'B26-09', cf_f: { value: 'E-RLY-07' } }), // batch only, no serial
];

export const normalize = (r: RawTicket): NormalizedTicket => {
  const res = normalizeIntake(r, mapping);
  if (!res.accepted) throw new Error(`rejected ${r.key}`);
  return res.ticket;
};

let seq = 0;
export const confirm = (issue: number, key: EvidenceKey, value: string | boolean): EvidenceItem => ({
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
export const allConfirmed = (issue: number, serial: string, installer: boolean | null): EvidenceItem[] => [
  confirm(issue, 'SERIAL', serial),
  confirm(issue, 'FAULT_CODE', 'E-RLY-07'),
  ...(installer === null ? [] : [confirm(issue, 'INSTALLER_CERTIFIED', installer)]),
  confirm(issue, 'PHYSICAL_DAMAGE', false),
  confirm(issue, 'REPLACEMENT_SHIPPED', false),
];
export const CONFIRMATIONS: EvidenceItem[] = [
  ...allConfirmed(1, S('00412'), true),
  ...allConfirmed(2, S('00415'), true),
  ...allConfirmed(3, S('00417'), true),
  ...allConfirmed(4, S('00418'), null), // "an electrician put it in"
  ...allConfirmed(5, S('00421'), false), // installer not certified, confirmed
  confirm(7, 'SERIAL', 'VH3-B2511-01133'),
  confirm(7, 'FAULT_CODE', 'E-RLY-07'),
];

export const run = (raws: RawTicket[], extra: EvidenceItem[], now = T) => {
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

