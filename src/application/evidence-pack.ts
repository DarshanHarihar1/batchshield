import { randomUUID } from 'node:crypto';
import {
  EVIDENCE_KEYS,
  EVIDENCE_LABEL,
  formatGrouped,
  hashId,
  ticketEvidence,
  type EvidenceItem,
  type EvidenceKey,
  type EvidenceSource,
  type EvidenceValue,
  type GuidanceView,
  type OutcomeKind,
  type ReasonCode,
  type Unit,
  type UnitDecision,
  type UnitState,
} from '../core/index';
import type { AppDeps } from './deps';
import { issueIdsInLot, loadWorld, planPair, type World } from './recompute';

const FORMULA = new Set(['=', '+', '-', '@']);

const STATE_LABEL: Record<UnitState, string> = {
  ELIGIBLE: 'Eligible',
  EXCLUDED: 'Excluded',
  NOT_COVERED: 'Not covered',
  NEEDS_EVIDENCE: 'Needs evidence',
};

const REASON_LABEL: Record<ReasonCode, string> = {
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
  BUILT_AFTER_FIX: 'Built after the fix',
};

const SOURCE_LABEL: Record<EvidenceSource, string> = {
  REQUEST_FORM: 'Request form',
  CUSTOMER_TEXT: 'Customer text',
  DEVICE_LOG: 'Device log',
  AGENT_CONFIRMED: 'Agent confirmed',
  TECH_INSPECTION: 'Tech inspection',
};

const OUTCOME_LABEL: Record<OutcomeKind, string> = {
  REPAIRED_WITH_KIT: 'Repaired with kit',
  REPLACEMENT_REQUIRED: 'Replacement required',
  NO_TROUBLE_FOUND: 'No trouble found',
  UNRESOLVED: 'Unresolved',
};

export type EvidencePackCell = {
  value: string;
  status: string;
  source: string;
  who: string;
  when: string;
};

export type EvidencePackUnit = {
  serial: string;
  batch: string;
  state: string;
  reason: string;
  evidence: Record<EvidenceKey, EvidencePackCell>;
  outcome: string;
  routedAction: string;
  estimate: string;
  /**
   * Integer cents behind `estimate`, before display rounding.
   * Absent when the unit has no estimate. The supplier column rounds this the same way as `formatGrouped`.
   */
  estimateCents?: number;
  /** True when the unit is in the supplier claim: routed guidance applied (not proposed, under review or withdrawn),
   *  decision not Excluded or Not covered, latest outcome not "No trouble found". */
  recoverable?: boolean;
};

export type EvidencePackHeader = {
  lotId: string;
  supplier: string;
  componentLot: string;
  policyTitle: string;
  policyRevision: string;
  generatedAt: string;
  generatedBy: string;
};

export type EvidencePackResult =
  | { ok: true; filename: string; href: string }
  | { ok: false; error: string };

const PARTIAL = 'Partial view: the pack needs every request in the lot';
const LOCK_TRIES = 25;
const LOCK_GAP_MS = 20;

function pause(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function packDigest(csv: string): string {
  const stable = csv.replace(/^Generated at,.*$/m, 'Generated at,');
  return hashId('evidence-pack', stable);
}

/** Quote commas, quotes, and newlines. Prefix = + - or @, including after space, tab, or CR. */
export function csvCell(value: string): string {
  const lead = value.match(/^[\t\r\n ]*/)?.[0] ?? '';
  const rest = value.slice(lead.length);
  const first = rest.charAt(0);
  const text = first && FORMULA.has(first) ? `${lead}'${rest}` : value;
  if (/[",\r\n]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
}

function csvRow(cells: readonly string[]): string {
  return cells.map(csvCell).join(',');
}

function capitalise(text: string): string {
  if (!text) return text;
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function columnHeaders(): string[] {
  const heads = ['Serial', 'Batch', 'State', 'Reason'];
  for (const key of EVIDENCE_KEYS) {
    const label = capitalise(EVIDENCE_LABEL[key]);
    heads.push(`${label} value`, `${label} status`, `${label} source`, `${label} who`, `${label} when`);
  }
  heads.push('Outcome', 'Routed action', 'Estimate', 'Supplier recoverable (estimate)');
  return heads;
}

/** Cents owed back to the supplier for this unit, as an integer. Only applied, supplier-attributable routes count. */
function supplierRecoverableCents(unit: EvidencePackUnit): number | undefined {
  const raw = unit.estimateCents;
  if (!unit.recoverable || raw === undefined || !Number.isFinite(raw)) return undefined;
  return Math.round(raw);
}

/** In the supplier claim only when the route was applied (not proposed, under review or withdrawn),
 *  the unit is not excluded or not covered (customer damage, wrong part, out of warranty), and it was not "No trouble found". */
export function isSupplierRecoverable(
  view: GuidanceView | undefined,
  outcome: OutcomeKind | undefined,
  state: UnitDecision['state'] | undefined,
): boolean {
  return view === 'ACTIVE' && outcome !== 'NO_TROUBLE_FOUND' && state !== 'EXCLUDED' && state !== 'NOT_COVERED';
}

function estimateLabel(cents: number): string {
  return `$${formatGrouped(cents)} (estimate)`;
}

function recoverySummary(units: readonly EvidencePackUnit[]): string {
  let total = 0;
  let count = 0;
  for (const unit of units) {
    const cents = supplierRecoverableCents(unit);
    if (cents === undefined) continue;
    total += cents;
    count += 1;
  }
  const noun = count === 1 ? 'unit' : 'units';
  return `$${formatGrouped(total)} across ${count} ${noun}`;
}

function unitCells(unit: EvidencePackUnit): string[] {
  const cells = [unit.serial, unit.batch, unit.state, unit.reason];
  for (const key of EVIDENCE_KEYS) {
    const cell = unit.evidence[key];
    cells.push(cell.value, cell.status, cell.source, cell.who, cell.when);
  }
  const recoverable = supplierRecoverableCents(unit);
  cells.push(unit.outcome, unit.routedAction, unit.estimate, recoverable === undefined ? '' : estimateLabel(recoverable));
  return cells;
}

/** Header rows, then one row per unit. Ends with a newline. */
export function buildEvidencePackCsv(header: EvidencePackHeader, units: readonly EvidencePackUnit[]): string {
  const lines = [
    csvRow(['Lot', header.lotId]),
    csvRow(['Supplier', header.supplier]),
    csvRow(['Component lot', header.componentLot]),
    csvRow(['Policy', header.policyTitle]),
    csvRow(['Revision', header.policyRevision]),
    csvRow(['Generated at', header.generatedAt]),
    csvRow(['Generated by', header.generatedBy]),
    csvRow(['Recoverable from supplier (estimate)', recoverySummary(units)]),
    '',
    csvRow(columnHeaders()),
    ...units.map((unit) => csvRow(unitCells(unit))),
  ];
  return `${lines.join('\r\n')}\r\n`;
}

/** `evidence-pack-<lot>-<yyyymmdd>.csv` in UTC. Unsafe characters in the lot id become hyphens. */
export function evidencePackFilename(lotId: string, nowIso: string): string {
  const safe = lotId.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'lot';
  const parsed = Date.parse(nowIso);
  const date = Number.isFinite(parsed) ? new Date(parsed) : new Date(0);
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  const d = String(date.getUTCDate()).padStart(2, '0');
  return `evidence-pack-${safe}-${y}${m}${d}.csv`;
}

function evidenceValue(value: EvidenceValue | undefined): string {
  if (value === undefined) return '';
  if (value === true) return 'yes';
  if (value === false) return 'no';
  if (value === 'unknown') return 'unknown';
  return value;
}

function evidenceStatus(status: Unit['effectiveEvidence'][number]['status']): string {
  if (status === 'CONFIRMED') return 'confirmed';
  if (status === 'UNCONFIRMED') return 'unconfirmed';
  if (status === 'CONFLICT') return 'conflict';
  return 'missing';
}

function reasonOf(decision: UnitDecision | undefined): string {
  if (!decision) return '';
  if (decision.exclusion?.label) return decision.exclusion.label;
  return decision.reasonCodes.map((code) => REASON_LABEL[code]).filter((text) => text.length > 0).join('; ');
}

function batchOf(world: World, unit: Unit): string {
  const ids = [unit.canonicalIssueId, ...unit.issueIds.filter((id) => id !== unit.canonicalIssueId)];
  for (const id of ids) {
    const value = world.tickets.find((item) => item.ticket.issueId === id)?.ticket.batch?.value;
    if (value) return value;
  }
  return '';
}

function itemsFor(world: World, unit: Unit): EvidenceItem[] {
  const ids = new Set(unit.issueIds);
  const fromTickets = world.tickets
    .filter((record) => ids.has(record.ticket.issueId))
    .flatMap((record) => ticketEvidence(record.ticket));
  const extra = world.extra.filter((item) => ids.has(item.issueId));
  return [...fromTickets, ...extra];
}

function newest(ids: readonly string[], evidence: readonly EvidenceItem[]): EvidenceItem | undefined {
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

function emptyCell(): EvidencePackCell {
  return { value: '', status: 'missing', source: '', who: '', when: '' };
}

function routedText(view: GuidanceView | undefined, summary: string, proposed: boolean): string {
  if (view === 'ACTIVE') return summary || 'Field repair';
  if (view === 'UNDER_REVIEW') return 'Under review';
  if (view === 'WITHDRAWN') return 'Withdrawn';
  if (proposed) return 'Proposed field repair';
  return '';
}

async function labelOf(deps: AppDeps, accountId: string, cache: Map<string, string>): Promise<string> {
  if (!accountId) return '';
  const cached = cache.get(accountId);
  if (cached !== undefined) return cached;
  let name = '';
  try {
    name = (await deps.displayName(accountId)).trim();
  } catch {
    name = '';
  }
  cache.set(accountId, name);
  return name;
}

export async function attachEvidencePack(
  input: { lotId: string; accountId: string },
  deps: AppDeps,
): Promise<EvidencePackResult> {
  const wanted = input.lotId.trim();
  const world = await loadWorld(deps, deps.nowMs());
  if (!world) return { ok: false, error: 'No lot matches that id.' };
  const lot = world.lots.find((item) => item.lotId === wanted);
  const signal = lot ? world.signals.find((item) => item.lotId === lot.lotId) : undefined;
  if (!lot || !signal) return { ok: false, error: 'No lot matches that id.' };

  const requestIds = issueIdsInLot(world, lot.lotId, true);
  const visible = await deps.visibleIssueIds(requestIds);
  if (requestIds.some((id) => !visible.has(id))) return { ok: false, error: PARTIAL };

  if (signal.status !== 'SUSPECTED') return { ok: false, error: 'An evidence pack is only available for a suspected lot.' };

  const investigationId = await deps.getOpenInvestigationId(lot.lotId);
  const stored = investigationId ? await deps.getInvestigation(investigationId) : undefined;
  const investigation = stored && stored.status === 'OPEN' ? stored : undefined;
  const issueId = investigation?.investigationIssueId;
  if (!investigation || !issueId) return { ok: false, error: 'There is no open investigation for this lot.' };
  if (!(await deps.canSeeIssue(issueId))) return { ok: false, error: 'You can\'t see the investigation.' };

  const ledger = await deps.listLedger(investigation.investigationId);
  const outcomes = await deps.listOutcomes(investigation.investigationId);
  const paired = planPair(world, investigation, ledger, outcomes);
  const policy = world.policies.get(lot.componentFamily);
  const decisionById = new Map(world.decisions.map((decision) => [decision.unitId, decision]));
  const outcomeByUnit = new Map<string, { at: string; outcome: OutcomeKind }>();
  for (const record of outcomes) {
    const current = outcomeByUnit.get(record.unitId);
    if (!current || record.recordedAt >= current.at) outcomeByUnit.set(record.unitId, { at: record.recordedAt, outcome: record.outcome });
  }

  const inLot = world.units
    .filter((unit) => unit.lot.status === 'RESOLVED' && unit.lot.lotId === lot.lotId)
    .slice()
    .sort((a, b) => a.serial.localeCompare(b.serial));

  const names = new Map<string, string>();
  const generatedBy = await labelOf(deps, input.accountId, names);
  const units: EvidencePackUnit[] = [];
  for (const unit of inLot) {
    const decision = decisionById.get(unit.unitId);
    const items = itemsFor(world, unit);
    const evidence = {} as Record<EvidenceKey, EvidencePackCell>;
    for (const key of EVIDENCE_KEYS) {
      const effect = unit.effectiveEvidence.find((item) => item.key === key);
      if (!effect || effect.status === 'MISSING') {
        evidence[key] = emptyCell();
        continue;
      }
      const item = newest(effect.evidenceIds, items);
      const whoId = item?.confirmed && item.confirmedBy ? item.confirmedBy : '';
      evidence[key] = {
        value: evidenceValue(effect.value),
        status: evidenceStatus(effect.status),
        source: item ? SOURCE_LABEL[item.source] : '',
        who: await labelOf(deps, whoId, names),
        when: item ? (item.confirmed && item.confirmedAt ? item.confirmedAt : item.observedAt) : '',
      };
    }
    const view = paired?.plan.guidance[unit.unitId];
    const proposed = paired?.plan.remedy.some((action) => action.kind === 'ROUTE_UNIT' && action.unitId === unit.unitId) ?? false;
    const record = investigation.guidance[unit.unitId];
    const proposedAction = paired?.plan.remedy.find((action) => action.kind === 'ROUTE_UNIT' && action.unitId === unit.unitId);
    const cents = record?.estimateCents ?? proposedAction?.estimateCents;
    const outcome = outcomeByUnit.get(unit.unitId)?.outcome;
    units.push({
      serial: unit.serial,
      batch: batchOf(world, unit),
      state: decision ? STATE_LABEL[decision.state] : '',
      reason: reasonOf(decision),
      evidence,
      outcome: outcome ? OUTCOME_LABEL[outcome] : '',
      routedAction: routedText(view, policy?.remedy.summary ?? '', proposed),
      estimate: cents === undefined ? '' : estimateLabel(cents),
      ...(cents === undefined ? {} : { estimateCents: cents }),
      recoverable: isSupplierRecoverable(view, outcome, decision?.state),
    });
  }

  const generatedAt = new Date(deps.nowMs()).toISOString();
  const header: EvidencePackHeader = {
    lotId: lot.lotId,
    supplier: lot.supplier ?? '',
    componentLot: lot.componentLot ?? '',
    policyTitle: policy?.sopTitle ?? '',
    policyRevision: policy?.revision ?? '',
    generatedAt,
    generatedBy: generatedBy || 'Unknown',
  };
  const csv = buildEvidencePackCsv(header, units);
  const filename = evidencePackFilename(lot.lotId, generatedAt);
  const digest = packDigest(csv);
  const lockId = investigation.investigationId;
  for (let attempt = 0; attempt < LOCK_TRIES; attempt += 1) {
    const owner = randomUUID();
    const got = await deps.acquireLock(lockId, owner, deps.nowMs());
    if (got === 'BUSY') {
      const peeked = await deps.getInvestigation(lockId);
      const pack = peeked?.evidencePack;
      if (pack && pack.digest === digest) return { ok: true, filename: pack.filename, href: pack.href };
      await pause(LOCK_GAP_MS);
      continue;
    }
    try {
      const current = await deps.getInvestigation(lockId);
      if (!current || current.status !== 'OPEN') return { ok: false, error: 'There is no open investigation for this lot.' };
      const pack = current.evidencePack;
      if (pack && pack.digest === digest) return { ok: true, filename: pack.filename, href: pack.href };
      try {
        const attached = await deps.attachIssueFile(issueId, filename, csv);
        await deps.putInvestigation({
          ...current,
          evidencePack: { digest, filename: attached.filename, href: attached.href },
        });
        return { ok: true, filename: attached.filename, href: attached.href };
      } catch (error) {
        const message = error instanceof Error && error.message ? error.message : 'The pack was not attached.';
        return { ok: false, error: message };
      }
    } finally {
      await deps.releaseLock(lockId, owner);
    }
  }
  const peeked = await deps.getInvestigation(lockId);
  const pack = peeked?.evidencePack;
  if (pack && pack.digest === digest) return { ok: true, filename: pack.filename, href: pack.href };
  return { ok: false, error: 'BatchShield is updating this lot. Try again in a moment.' };
}
