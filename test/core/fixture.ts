// Shared demo-seed fixture. Used by seed.test.ts and plans.seed.test.ts.
import {
  DEMO_CONFIRMATIONS,
  DEMO_REQUESTS,
  demoConfirmationSource,
} from '../../src/application/demo-seed';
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
} from '../../src/core/index';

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
  lot({ lotId: 'B26-10', serialPrefix: 'VH3-B2610-', shippedUnits: 160, shipStart: at(-110), shipEnd: at(-90) }),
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

function demoFields(spec: (typeof DEMO_REQUESTS)[number]): Record<string, unknown> {
  const fields: Record<string, unknown> = {};
  if (spec.serial !== undefined) fields.cf_s = spec.serial;
  if (spec.batch !== undefined) fields.cf_b = spec.batch;
  if (spec.faultCode !== undefined) fields.cf_f = { value: spec.faultCode };
  if (spec.installer !== undefined) fields.cf_i = { value: spec.installer };
  return fields;
}

export const RAWS: RawTicket[] = DEMO_REQUESTS.map((spec) => raw(spec.n, spec.dayOffset, demoFields(spec)));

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
  source: demoConfirmationSource(key),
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
export const CONFIRMATIONS: EvidenceItem[] = DEMO_CONFIRMATIONS.map((row) => confirm(row.n, row.key, row.value));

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

