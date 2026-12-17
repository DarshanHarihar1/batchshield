import { reduceEvidence } from './evidence';
import { hashId } from './identity';
import { resolveLot } from './lots';
import { ticketEvidence } from './normalize';
import type {
  EvidenceItem,
  Id,
  Lot,
  LotResolution,
  NormalizedTicket,
  TriBool,
  Unit,
  UnitConflict,
  UnresolvedTicket,
} from './types';

export function buildUnits(
  tickets: readonly NormalizedTicket[],
  extraEvidence: readonly EvidenceItem[],
  lots: readonly Lot[],
  installationId: Id,
): { units: Unit[]; unresolved: UnresolvedTicket[] } {
  const kept = lastByIssue(tickets);
  const unresolved: UnresolvedTicket[] = [];
  const groups = new Map<string, NormalizedTicket[]>();

  for (const ticket of kept) {
    if (!ticket.serial) {
      const resolution = resolveLot(ticket.batch ? { batch: ticket.batch.value } : {}, lots);
      unresolved.push({
        issueId: ticket.issueId,
        ticketKey: ticket.key,
        reason: 'SERIAL_MISSING',
        ...(resolution.status === 'RESOLVED' ? { lotId: resolution.lotId } : {}),
      });
      continue;
    }
    const serial = ticket.serial.value;
    const group = groups.get(serial);
    if (group) group.push(ticket);
    else groups.set(serial, [ticket]);
  }

  const units: Unit[] = [];
  for (const [serial, group] of groups) {
    const sorted = group.slice().sort(compareTickets);
    const canonical = sorted[0]!;
    const lot = resolveGroupLot(sorted, lots);
    const issueIds = new Set(sorted.map(ticket => ticket.issueId));
    const evidence = dedupeEvidence([
      ...sorted.flatMap(ticket => ticketEvidence(ticket)),
      ...extraEvidence.filter(item => issueIds.has(item.issueId)),
    ]);
    const effectiveEvidence = reduceEvidence(evidence);
    const conflicts: UnitConflict[] = [];
    if (lot.status === 'CONFLICT') {
      conflicts.push({ kind: 'LOT', evidenceIds: [], reason: lot.reason });
    }
    for (const item of effectiveEvidence) {
      if (item.status !== 'CONFLICT') continue;
      conflicts.push({
        kind: 'EVIDENCE',
        key: item.key,
        evidenceIds: item.evidenceIds,
        reason: `${item.key} conflict`,
      });
    }
    const unitId = hashId(installationId, serial);
    const warranty = warrantyOf(sorted);
    const unit: Unit = {
      unitId,
      serial,
      lot,
      observedAt: canonical.reportedAt,
      issueIds: sorted.map(ticket => ticket.issueId),
      ticketKeys: sorted.map(ticket => ticket.key),
      canonicalIssueId: canonical.issueId,
      evidenceIds: evidence.map(item => item.evidenceId).sort(),
      effectiveEvidence,
      conflicts,
    };
    if (warranty !== 'unknown') unit.inWarranty = warranty;
    units.push(unit);
    if (lot.status === 'UNKNOWN' || lot.status === 'CONFLICT') {
      unresolved.push({
        issueId: canonical.issueId,
        ticketKey: canonical.key,
        reason: lot.status === 'UNKNOWN' ? 'LOT_UNKNOWN' : 'LOT_CONFLICT',
        unitId,
        // Only a single-candidate conflict is pinned to a lot; multi-lot conflicts stay lotless
        ...(lot.status === 'CONFLICT' && lot.candidateLotIds.length === 1 ? { lotId: lot.candidateLotIds[0]! } : {}),
      });
    }
  }

  units.sort((a, b) => (a.unitId < b.unitId ? -1 : a.unitId > b.unitId ? 1 : 0));
  unresolved.sort((a, b) => compareIssueId(a.issueId, b.issueId));
  return { units, unresolved };
}

/** False only when at least one ticket says no and none says yes. Mixed answers are unknown. */
function warrantyOf(tickets: readonly NormalizedTicket[]): TriBool {
  let sawTrue = false;
  let sawFalse = false;
  for (const ticket of tickets) {
    if (ticket.attributes.inWarranty === true) sawTrue = true;
    else if (ticket.attributes.inWarranty === false) sawFalse = true;
  }
  if (sawTrue && sawFalse) return 'unknown';
  if (sawFalse) return false;
  if (sawTrue) return true;
  return 'unknown';
}

function lastByIssue(tickets: readonly NormalizedTicket[]): NormalizedTicket[] {
  const byIssue = new Map<string, NormalizedTicket>();
  for (const ticket of tickets) byIssue.set(ticket.issueId, ticket);
  return [...byIssue.values()];
}

function resolveGroupLot(sorted: readonly NormalizedTicket[], lots: readonly Lot[]): LotResolution {
  const rows = sorted.map(ticket => ({
    ticket,
    resolution: resolveLot(
      {
        ...(ticket.batch ? { batch: ticket.batch.value } : {}),
        ...(ticket.serial ? { serial: ticket.serial.value } : {}),
      },
      lots,
    ),
  }));
  const conflicted = rows.filter(row => row.resolution.status === 'CONFLICT');
  if (conflicted.length > 0) {
    const ids = conflicted.flatMap(row => (row.resolution.status === 'CONFLICT' ? row.resolution.candidateLotIds : []));
    const first = conflicted[0]?.resolution;
    return {
      status: 'CONFLICT',
      reason: first && first.status === 'CONFLICT' ? first.reason : 'lot conflict',
      candidateLotIds: [...new Set(ids)].sort(),
    };
  }
  const resolved = rows.filter(row => row.resolution.status === 'RESOLVED');
  const lotIds = [...new Set(resolved.map(row => (row.resolution.status === 'RESOLVED' ? row.resolution.lotId : '')))].sort();
  if (lotIds.length > 1) return { status: 'CONFLICT', reason: 'multiple lots', candidateLotIds: lotIds };
  if (lotIds.length === 1) {
    const best = resolved[0]?.resolution;
    if (best && best.status === 'RESOLVED') return { status: 'RESOLVED', lotId: lotIds[0]!, method: best.method };
  }
  const earliest = rows[0]?.resolution;
  if (earliest && earliest.status === 'UNKNOWN') return earliest;
  return { status: 'UNKNOWN', reason: 'no matching lot' };
}

function dedupeEvidence(items: readonly EvidenceItem[]): EvidenceItem[] {
  const seen = new Set<string>();
  const out: EvidenceItem[] = [];
  for (const item of items) {
    if (seen.has(item.evidenceId)) continue;
    seen.add(item.evidenceId);
    out.push(item);
  }
  return out;
}

function compareTickets(a: NormalizedTicket, b: NormalizedTicket): number {
  const time = instant(a.reportedAt) - instant(b.reportedAt);
  if (time !== 0) return time;
  return compareIssueId(a.issueId, b.issueId);
}

function compareIssueId(a: string, b: string): number {
  const aDigits = /^\d+$/.test(a);
  const bDigits = /^\d+$/.test(b);
  if (aDigits && bDigits) {
    const aNum = BigInt(a);
    const bNum = BigInt(b);
    if (aNum < bNum) return -1;
    if (aNum > bNum) return 1;
    if (a.length !== b.length) return a.length - b.length;
    return 0;
  }
  return a < b ? -1 : a > b ? 1 : 0;
}

function instant(iso: string): number {
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : Number.NEGATIVE_INFINITY;
}
