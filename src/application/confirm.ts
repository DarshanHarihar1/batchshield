import { randomUUID } from 'node:crypto';
import {
  EVIDENCE_KEYS,
  hashId,
  normalizeCode,
  normalizeSerial,
  type EvidenceItem,
  type EvidenceKey,
  type EvidenceSource,
  type EvidenceValue,
} from '../core/index';
import type { AppDeps } from './deps';
import { loadWorld, lotIdForIssue, recompute, type World } from './recompute';

const CONFIRM_SOURCES = new Set<EvidenceSource>(['AGENT_CONFIRMED', 'TECH_INSPECTION', 'DEVICE_LOG']);
const SERIAL_RE = /^[A-Z0-9-]{2,40}$/;
const SOURCE_REF_LIMIT = 500;
const BOOLEAN_KEYS = new Set<EvidenceKey>(['INSTALLER_CERTIFIED', 'PHYSICAL_DAMAGE', 'REPLACEMENT_SHIPPED']);
const RECOMPUTE_BUDGET_MS = 15_000; // resolver cap is 25 s
const LOCK_TRIES = 25;
const LOCK_GAP_MS = 20;

export type ConfirmResult =
  | { ok: true; evidenceId: string; previous: EvidenceValue[] }
  | { ok: false; error: string };

type Parsed =
  | { ok: true; key: EvidenceKey; value: EvidenceValue; source: EvidenceSource; sourceRef?: string }
  | { ok: false; error: string };

function isKey(value: unknown): value is EvidenceKey {
  return typeof value === 'string' && (EVIDENCE_KEYS as readonly string[]).includes(value);
}

async function parseInput(
  input: { key: unknown; value: unknown; source: unknown; sourceRef?: unknown },
  deps: AppDeps,
): Promise<Parsed> {
  if (!isKey(input.key)) return { ok: false, error: 'BAD_KEY' };
  if (typeof input.source !== 'string' || !CONFIRM_SOURCES.has(input.source as EvidenceSource)) {
    return { ok: false, error: 'BAD_SOURCE' };
  }
  if (typeof input.value === 'string' && input.value.trim().toLowerCase() === 'unknown') {
    return { ok: false, error: 'UNKNOWN_VALUE' };
  }
  let sourceRef: string | undefined;
  if (input.sourceRef !== undefined) {
    if (typeof input.sourceRef !== 'string' || input.sourceRef.length > SOURCE_REF_LIMIT) return { ok: false, error: 'BAD_VALUE' };
    if (input.sourceRef.length > 0) sourceRef = input.sourceRef;
  }
  const source = input.source as EvidenceSource;
  if (input.key === 'SERIAL') {
    const serial = normalizeSerial(input.value);
    if (!serial || !SERIAL_RE.test(serial)) return { ok: false, error: 'BAD_VALUE' };
    return { ok: true, key: input.key, value: serial, source, ...(sourceRef ? { sourceRef } : {}) };
  }
  if (input.key === 'FAULT_CODE') {
    const config = await deps.getConfig();
    if (!config) return { ok: false, error: 'NO_CONFIG' };
    const code = normalizeCode(input.value);
    if (!code || !config.faultCodes.some((option) => option.code === code)) return { ok: false, error: 'BAD_VALUE' };
    return { ok: true, key: input.key, value: code, source, ...(sourceRef ? { sourceRef } : {}) };
  }
  if (!BOOLEAN_KEYS.has(input.key) || typeof input.value !== 'boolean') return { ok: false, error: 'BAD_VALUE' };
  return { ok: true, key: input.key, value: input.value, source, ...(sourceRef ? { sourceRef } : {}) };
}

/** Confirmed, not retracted, and not already named by another item's supersedes chain. */
function activeConfirmations(items: readonly EvidenceItem[], issueIds: Set<string>, key: EvidenceKey): EvidenceItem[] {
  const mine = items.filter((item) => item.key === key && issueIds.has(item.issueId) && item.confirmed && !item.retractedAt);
  const byId = new Map(mine.map((item) => [item.evidenceId, item]));
  const superseded = new Set<string>();
  const queue: string[] = [];
  const push = (id: string) => {
    if (superseded.has(id)) return;
    superseded.add(id);
    queue.push(id);
  };
  for (const item of mine) {
    for (const id of item.supersedes) push(id);
  }
  while (queue.length > 0) {
    const id = queue.pop();
    if (id === undefined) break;
    const item = byId.get(id);
    if (!item) continue;
    for (const child of item.supersedes) push(child);
  }
  return mine.filter((item) => !superseded.has(item.evidenceId));
}

function previousValues(item: EvidenceItem, items: readonly EvidenceItem[]): EvidenceValue[] {
  const byId = new Map(items.map((entry) => [entry.evidenceId, entry]));
  const values: EvidenceValue[] = [];
  for (const id of item.supersedes) {
    const prior = byId.get(id);
    if (prior) values.push(prior.value);
  }
  return values;
}

function sameConfirm(world: World, issueId: string, key: EvidenceKey, value: EvidenceValue): ConfirmResult | undefined {
  const unit = world.units.find((item) => item.issueIds.includes(issueId));
  if (!unit) return undefined;
  const same = activeConfirmations(world.extra, new Set(unit.issueIds), key).find((entry) => entry.value === value);
  if (!same) return undefined;
  return { ok: true, evidenceId: same.evidenceId, previous: previousValues(same, world.extra) };
}

function pause(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

async function openInvestigationId(deps: AppDeps, lotId: string): Promise<string | undefined> {
  const pointer = await deps.getOpenInvestigationId(lotId);
  if (pointer) {
    const stored = await deps.getInvestigation(pointer);
    if (stored) return stored.investigationId;
  }
  const all = await deps.listInvestigations();
  const found = all.find((item) => item.lotId === lotId && item.status === 'OPEN');
  return found?.investigationId;
}

async function viewerMayConfirm(
  input: { issueId: string; viewerIssueId?: string },
  deps: AppDeps,
  world: World,
): Promise<{ ok: true } | { ok: false; error: string }> {
  if (input.viewerIssueId === undefined) return { ok: true };
  if (!input.viewerIssueId) return { ok: false, error: 'NO_ISSUE' };
  if (!(await deps.canSeeIssue(input.issueId))) return { ok: false, error: 'NOT_VISIBLE' };
  const targetLot = lotIdForIssue(world, input.issueId);
  if (!targetLot) return { ok: false, error: 'NOT_VISIBLE' };
  let sameLot = lotIdForIssue(world, input.viewerIssueId) === targetLot;
  if (!sameLot) {
    const openId = await openInvestigationId(deps, targetLot);
    const investigation = openId ? await deps.getInvestigation(openId) : undefined;
    sameLot = investigation?.investigationIssueId === input.viewerIssueId
      || investigation?.safetyIssueId === input.viewerIssueId;
  }
  if (!sameLot) return { ok: false, error: 'NOT_VISIBLE' };
  const unit = world.units.find((item) => item.issueIds.includes(input.issueId));
  if (unit) {
    const visible = await deps.visibleIssueIds([...unit.issueIds]);
    if (!unit.issueIds.every((id) => visible.has(id))) return { ok: false, error: 'NOT_VISIBLE' };
  }
  // ponytail: evidence is about a request the viewer can see; a partial view of the lot does not block it.
  return { ok: true };
}

export async function confirmEvidence(
  input: { issueId: string; key: unknown; value: unknown; source: unknown; sourceRef?: unknown; viewerIssueId?: string },
  accountId: string,
  deps: AppDeps,
): Promise<ConfirmResult> {
  const parsed = await parseInput(input, deps);
  if (!parsed.ok) return parsed;

  const ticket = await deps.getTicket(input.issueId);
  if (!ticket) return { ok: false, error: 'NOT_STORED' };

  const seen = await loadWorld(deps, deps.nowMs());
  if (!seen) return { ok: false, error: 'NO_CONFIG' };
  if (!seen.units.some((unit) => unit.issueIds.includes(input.issueId))) return { ok: false, error: 'NO_UNIT' };
  const scope = await viewerMayConfirm(input, deps, seen);
  if (!scope.ok) return scope;

  const unit = seen.units.find((item) => item.issueIds.includes(input.issueId));
  const lotId = unit && unit.lot.status === 'RESOLVED' ? unit.lot.lotId : undefined;
  let lockId = `confirm:${input.issueId}`;
  if (lotId) {
    const investigationId = await openInvestigationId(deps, lotId);
    if (investigationId) lockId = investigationId;
  }

  let evidenceId = '';
  let previous: EvidenceValue[] = [];
  let wrote = false;
  for (let attempt = 0; attempt < LOCK_TRIES; attempt += 1) {
    const owner = randomUUID();
    const got = await deps.acquireLock(lockId, owner, deps.nowMs());
    if (got === 'BUSY') {
      const peeked = await loadWorld(deps, deps.nowMs());
      const existing = peeked ? sameConfirm(peeked, input.issueId, parsed.key, parsed.value) : undefined;
      if (existing) return existing;
      await pause(LOCK_GAP_MS);
      continue;
    }
    try {
      const world = await loadWorld(deps, deps.nowMs());
      if (!world) return { ok: false, error: 'NO_CONFIG' };
      const existing = sameConfirm(world, input.issueId, parsed.key, parsed.value);
      if (existing) return existing;
      const currentUnit = world.units.find((item) => item.issueIds.includes(input.issueId));
      const currentTicket = await deps.getTicket(input.issueId);
      if (!currentUnit || !currentTicket) return { ok: false, error: 'NO_UNIT' };

      const nowIso = new Date(deps.nowMs()).toISOString();
      const active = activeConfirmations(world.extra, new Set(currentUnit.issueIds), parsed.key);
      const item: EvidenceItem = {
        evidenceId: hashId('confirm', input.issueId, parsed.key, parsed.value, accountId, nowIso),
        key: parsed.key,
        value: parsed.value,
        issueId: currentTicket.ticket.issueId,
        ticketKey: currentTicket.ticket.key,
        source: parsed.source,
        sourceVersion: 'confirm',
        observedAt: nowIso,
        confirmed: true,
        confirmedBy: accountId,
        confirmedAt: nowIso,
        supersedes: active.map((entry) => entry.evidenceId),
      };
      if (parsed.sourceRef) item.sourceRef = parsed.sourceRef;
      await deps.putEvidence(item);
      evidenceId = item.evidenceId;
      previous = active.map((entry) => entry.value);
      wrote = true;
    } finally {
      // Recompute takes the same lock. Release first or it would see BUSY and skip the new proposal.
      await deps.releaseLock(lockId, owner);
    }
    if (wrote) break;
  }

  if (!wrote) {
    const peeked = await loadWorld(deps, deps.nowMs());
    const existing = peeked ? sameConfirm(peeked, input.issueId, parsed.key, parsed.value) : undefined;
    if (existing) return existing;
    return { ok: false, error: 'BUSY' };
  }

  const nowMs = deps.nowMs();
  await recompute(deps, { nowMs, runAutomatic: true, deadlineMs: nowMs + RECOMPUTE_BUDGET_MS });
  return { ok: true, evidenceId, previous };
}
