import {
  EVIDENCE_KEYS,
  hashId,
  validateLots,
  type EvidenceKey,
  type EvidenceSource,
  type Lot,
  type Policy,
} from '../core/index';

const DAY_MS = 86_400_000;

export const DEMO_SIGNAL_LOT = 'B26-09';
export const RMA_REQUEST_TYPE_NAME = 'Return Merchandise Authorization';
export const EU_PROJECT_KEY = 'RMAEU';
export const EU_PROJECT_NAME = 'RMA-EU Returns';

/** A non-subtask whose name says request, otherwise the first non-subtask. */
export function pickRequestIssueType(
  types: readonly { id: string; name: string; subtask: boolean }[],
): { id: string; name: string } | undefined {
  const base = types.filter((type) => !type.subtask);
  return base.find((type) => /request/i.test(type.name)) ?? base[0];
}

function shift(iso: string, days: number): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) throw new Error('bad clock');
  return new Date(ms + days * DAY_MS).toISOString();
}

/** Reported-at for a demo request. Offsets match the shared demo rows. */
export function demoDate(nowIso: string, dayOffset: number): string {
  return shift(nowIso, dayOffset);
}

export type DemoRequest = {
  n: number;
  dayOffset: number;
  serial?: string;
  batch?: string;
  faultCode?: string;
  installer?: 'Yes' | 'No' | 'Unknown';
};

/** The ten demo requests. Requests 2 and 3 (00415 and 00417) are created in RMA-EU. Request 6 repeats 00412 with different case and spacing. Request 8 has no serial. Requests 11 and 12 are lot B26-10. */
export const DEMO_REQUESTS: DemoRequest[] = [
  { n: 1, dayOffset: -19, serial: 'VH3-B2609-00412', batch: 'B26-09', faultCode: 'E-RLY-07', installer: 'Yes' },
  { n: 2, dayOffset: -14, serial: 'VH3-B2609-00415', batch: 'B26-09', faultCode: 'E-RLY-07', installer: 'Yes' },
  { n: 3, dayOffset: -9, serial: 'VH3-B2609-00417', batch: 'B26-09', faultCode: 'E-RLY-07', installer: 'Yes' },
  { n: 4, dayOffset: -4, serial: 'VH3-B2609-00418', batch: 'B26-09', faultCode: 'E-RLY-07', installer: 'Unknown' },
  { n: 5, dayOffset: 0, serial: 'VH3-B2609-00421', batch: 'B26-09', faultCode: 'E-RLY-07', installer: 'No' },
  { n: 6, dayOffset: -2, serial: '  vh3-b2609-00412 ', batch: 'b26-09', faultCode: 'E-RLY-07' },
  { n: 7, dayOffset: -7, serial: 'VH3-B2511-01133', batch: 'B25-11', faultCode: 'E-RLY-07' },
  { n: 8, dayOffset: -1, batch: 'B26-09', faultCode: 'E-RLY-07' },
  { n: 11, dayOffset: -6, serial: 'VH3-B2610-00101', batch: 'B26-10', faultCode: 'E-RLY-07', installer: 'Yes' },
  { n: 12, dayOffset: -3, serial: 'VH3-B2610-00102', batch: 'B26-10', faultCode: 'E-RLY-07', installer: 'Yes' },
];

export type DemoConfirmation = {
  n: number;
  key: EvidenceKey;
  value: string | boolean;
};

function confirmed(n: number, serial: string, installer: boolean | null): DemoConfirmation[] {
  const rows: DemoConfirmation[] = [
    { n, key: 'SERIAL', value: serial },
    { n, key: 'FAULT_CODE', value: 'E-RLY-07' },
  ];
  if (installer !== null) rows.push({ n, key: 'INSTALLER_CERTIFIED', value: installer });
  rows.push({ n, key: 'PHYSICAL_DAMAGE', value: false }, { n, key: 'REPLACEMENT_SHIPPED', value: false });
  return rows;
}

/** Agent confirmations that make the B26-09 proposal $3,330. Fault codes are device-log evidence. */
export const DEMO_CONFIRMATIONS: DemoConfirmation[] = [
  ...confirmed(1, 'VH3-B2609-00412', true),
  ...confirmed(2, 'VH3-B2609-00415', true),
  ...confirmed(3, 'VH3-B2609-00417', true),
  ...confirmed(4, 'VH3-B2609-00418', null),
  ...confirmed(5, 'VH3-B2609-00421', false),
  { n: 7, key: 'SERIAL', value: 'VH3-B2511-01133' },
  { n: 7, key: 'FAULT_CODE', value: 'E-RLY-07' },
  ...confirmed(11, 'VH3-B2610-00101', true),
  ...confirmed(12, 'VH3-B2610-00102', true),
];

export function demoConfirmationSource(key: EvidenceKey): EvidenceSource {
  return key === 'FAULT_CODE' ? 'DEVICE_LOG' : 'AGENT_CONFIRMED';
}

export function demoMarker(runId: string, n: number): string {
  return `[BS-DEMO:${runId}:${n}]`;
}

/** Requests 2 and 3 go to the RMA-EU desk. Every other demo request stays in the main project. */
export function demoRequestProjectKey(spec: DemoRequest, projectKey: string): string {
  if (spec.n === 2 || spec.n === 3) return EU_PROJECT_KEY;
  return projectKey;
}

function lot(now: string, accountId: string, over: Partial<Lot>): Lot {
  return {
    lotId: 'B26-09',
    revision: 'r1',
    product: 'VoltHome Charger Gen-3',
    componentFamily: 'relay-module',
    serialPrefix: 'VH3-B2609-',
    shippedUnits: 120,
    shipStart: shift(now, -110),
    shipEnd: shift(now, -90),
    baselineRatePerWindow: 0.005,
    windowDays: 90,
    countRule: { faultCodes: ['E-RLY-07'] },
    unitReplacementCents: 120_000,
    fieldKitCents: 9_000,
    source: 'demo',
    effectiveDate: shift(now, -110),
    importedBy: accountId,
    importedAt: now,
    ...over,
  };
}

/** Demo lots and policy. Dates are offsets from `nowIso`. Throws if lots fail validateLots. */
export function buildDemoSeed(nowIso: string, accountId: string): { lots: Lot[]; policy: Policy } {
  const lots: Lot[] = [
    lot(nowIso, accountId, {
      supplier: 'Northline Components',
      componentLot: 'NC-RLY-2609',
    }),
    lot(nowIso, accountId, {
      lotId: 'B25-11',
      serialPrefix: 'VH3-B2511-',
      shippedUnits: 250,
      shipStart: shift(nowIso, -200),
      shipEnd: shift(nowIso, -180),
      effectiveDate: shift(nowIso, -200),
      supplier: 'Northline Components',
      componentLot: 'NC-RLY-2511',
    }),
    lot(nowIso, accountId, {
      lotId: 'B26-10',
      serialPrefix: 'VH3-B2610-',
      shippedUnits: 160,
      supplier: 'Northline Components',
      componentLot: 'NC-RLY-2609',
    }),
  ];
  const check = validateLots(lots);
  if (!check.ok) throw new Error(check.errors.join('; '));

  const body = {
    policyId: 'relay-fault-field-repair',
    revision: '2.1',
    status: 'ACTIVE' as const,
    reviewDueAt: shift(nowIso, 120),
    sopTitle: 'Relay Fault Field Repair',
    componentFamily: 'relay-module',
    coveredFaultCodes: ['E-RLY-07'],
    requiredEvidence: [...EVIDENCE_KEYS],
    exclusions: [
      { ruleId: 'EXCL-INSTALLER', key: 'INSTALLER_CERTIFIED' as const, value: false, label: 'Installer not certified' },
      { ruleId: 'EXCL-DAMAGE', key: 'PHYSICAL_DAMAGE' as const, value: true, label: 'Physical damage' },
    ],
    safetyRelevant: true,
    remedy: { kitSku: 'KIT-RLY-26', actor: 'AUTHORISED_TECH' as const, summary: 'Replace relay module' },
    investigationOwnerAccountId: accountId,
    safetyReviewerAccountId: accountId,
    approverAccountId: accountId,
    approvedBy: accountId,
    approvedAt: nowIso,
  };
  const policy: Policy = { ...body, contentHash: hashId(body) };
  return { lots, policy };
}
