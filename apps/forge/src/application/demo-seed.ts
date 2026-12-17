import {
  EVIDENCE_KEYS,
  hashId,
  validateLots,
  type Lot,
  type Policy,
} from '../../../../packages/core/src/index';

const DAY_MS = 86_400_000;

function shift(iso: string, days: number): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) throw new Error('bad clock');
  return new Date(ms + days * DAY_MS).toISOString();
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

/** PLAN.md §12 lots and policy. Dates are offsets from `nowIso`. Throws if lots fail validateLots. */
export function buildDemoSeed(nowIso: string, accountId: string): { lots: Lot[]; policy: Policy } {
  const lots: Lot[] = [
    lot(nowIso, accountId, {}),
    lot(nowIso, accountId, {
      lotId: 'B25-11',
      serialPrefix: 'VH3-B2511-',
      shippedUnits: 250,
      shipStart: shift(nowIso, -200),
      shipEnd: shift(nowIso, -180),
      effectiveDate: shift(nowIso, -200),
    }),
  ];
  const check = validateLots(lots);
  if (!check.ok) throw new Error(check.errors.join('; '));

  const body = {
    policyId: 'relay-fault-field-repair',
    revision: '2.1',
    status: 'ACTIVE' as const,
    reviewDueAt: shift(nowIso, 120),
    sopTitle: 'Relay Fault Field Repair 2.1',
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
