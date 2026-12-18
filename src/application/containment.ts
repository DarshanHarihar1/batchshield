import { randomUUID } from 'node:crypto';
import {
  certifyHold,
  normalizeSerial,
  parseHoldRanges,
  presentHold,
  resolveLot,
  strictIso,
  type Containment,
  type ContainmentStatus,
  type CutIn,
  type HoldRange,
  type Policy,
  type SafetyDecision,
  type SafetyDecisionStatus,
} from '../core/index';
import type { AppDeps } from './deps';
import { loadWorld, lotIdForIssue, seesEveryUnitIssue, type World } from './recompute';

export type HoldResult =
  | { ok: true }
  | { ok: false; reason: 'NOT_ALLOWED' | 'NOT_VISIBLE' | 'BAD_STATUS' | 'BAD_NOTE' | 'BAD_RANGE' | 'NO_INVESTIGATION' | 'BUSY' }
  | { ok: false; reason: 'GAP'; gaps: string[] };

export type CutInResult =
  | { ok: true }
  | { ok: false; reason: 'NOT_ALLOWED' | 'NOT_VISIBLE' | 'BAD_NOTE' | 'NO_INVESTIGATION' | 'BUSY' | 'BAD_SERIAL' | 'BAD_DATE' };

const CONTAINMENT: readonly ContainmentStatus[] = ['NONE', 'QUARANTINE', 'INSPECT_BEFORE_USE', 'CONTAINED'];
const SAFETY: readonly SafetyDecisionStatus[] = ['NOT_ASSESSED', 'NOT_SAFETY', 'POSSIBLE_REPORTABLE'];
const NOTE_LIMIT = 500;

async function nameOf(accountId: string, deps: AppDeps): Promise<{ setByName?: string }> {
  try {
    const name = (await deps.displayName(accountId)).trim();
    return name ? { setByName: name.slice(0, 120) } : {};
  } catch {
    return {};
  }
}

function canHold(policy: Policy, accountId: string): boolean {
  return accountId.length > 0 && (
    accountId === policy.approverAccountId
    || accountId === policy.investigationOwnerAccountId
    || accountId === policy.safetyReviewerAccountId
  );
}

function noteOf(value: unknown): { ok: true; note?: string } | { ok: false } {
  if (value === undefined || value === null) return { ok: true };
  if (typeof value !== 'string') return { ok: false };
  const trimmed = value.trim();
  if (trimmed.length > NOTE_LIMIT) return { ok: false };
  if (trimmed.length === 0) return { ok: true };
  return { ok: true, note: trimmed };
}

async function openForIssue(issueId: string, deps: AppDeps) {
  if (!issueId) return undefined;
  const world = await loadWorld(deps, deps.nowMs());
  if (!world) return undefined;
  const lotId = lotIdForIssue(world, issueId);
  if (!lotId) return undefined;
  const investigationId = await deps.getOpenInvestigationId(lotId);
  const investigation = investigationId ? await deps.getInvestigation(investigationId) : undefined;
  if (!investigation || investigation.status !== 'OPEN') return undefined;
  const lot = world.lots.find((item) => item.lotId === lotId);
  const policy = lot ? world.policies.get(lot.componentFamily) : undefined;
  return { investigation, policy, world, lotId };
}

export async function setContainment(
  input: { status: unknown; note?: unknown; ranges?: unknown; gapReason?: unknown },
  issueId: string,
  accountId: string,
  deps: AppDeps,
): Promise<HoldResult> {
  if (typeof input.status !== 'string' || !CONTAINMENT.includes(input.status as ContainmentStatus)) {
    return { ok: false, reason: 'BAD_STATUS' };
  }
  const status = input.status as ContainmentStatus;
  const noted = noteOf(input.note);
  if (!noted.ok) return { ok: false, reason: 'BAD_NOTE' };
  const reason = noteOf(input.gapReason);
  if (!reason.ok) return { ok: false, reason: 'BAD_NOTE' };

  const opened = await openForIssue(issueId, deps);
  if (!opened) return { ok: false, reason: 'NO_INVESTIGATION' };
  if (!opened.policy || !canHold(opened.policy, accountId)) return { ok: false, reason: 'NOT_ALLOWED' };
  if (!(await seesEveryUnitIssue(deps, opened.world, opened.lotId))) return { ok: false, reason: 'NOT_VISIBLE' };

  let parsedRanges: HoldRange[] | undefined;
  if (status !== 'NONE' && input.ranges !== undefined) {
    const parsed = parseHoldRanges(input.ranges, opened.world.lots);
    if (!parsed.ok) return { ok: false, reason: 'BAD_RANGE' };
    parsedRanges = parsed.ranges;
  }

  const owner = randomUUID();
  const got = await deps.acquireLock(opened.investigation.investigationId, owner, deps.nowMs());
  if (got === 'BUSY') return { ok: false, reason: 'BUSY' };
  try {
    const fresh = await deps.getInvestigation(opened.investigation.investigationId);
    if (!fresh || fresh.status !== 'OPEN') return { ok: false, reason: 'NO_INVESTIGATION' };
    const ranges = status === 'NONE' ? [] : (parsedRanges ?? fresh.containment?.ranges ?? []);
    const containment: Containment = {
      status,
      setBy: accountId,
      ...(await nameOf(accountId, deps)),
      setAt: new Date(deps.nowMs()).toISOString(),
      ...(noted.note ? { note: noted.note } : {}),
    };
    if (status !== 'NONE') {
      const certificate = certifyHold({
        lots: opened.world.lots,
        units: opened.world.units,
        componentSignals: opened.world.componentSignals,
        investigation: fresh,
        ranges,
      });
      if (!certificate.complete && !reason.note) {
        const hidden = await rangesHidden(deps, opened.world, certificate.required.map((row) => row.lotId));
        return { ok: false, reason: 'GAP', gaps: presentHold(certificate, ranges, hidden).gaps };
      }
      if (ranges.length > 0) containment.ranges = ranges;
      if (!certificate.complete && reason.note) containment.gapReason = reason.note;
    }
    await deps.putInvestigation({ ...fresh, containment });
    return { ok: true };
  } finally {
    await deps.releaseLock(opened.investigation.investigationId, owner);
  }
}

async function rangesHidden(deps: AppDeps, world: World, lotIds: readonly string[]): Promise<boolean> {
  for (const lotId of lotIds) {
    if (!(await seesEveryUnitIssue(deps, world, lotId))) return true;
  }
  return false;
}

export async function setCutIn(
  input: { fromSerial?: unknown; effectiveAt?: unknown; note?: unknown; clear?: unknown },
  issueId: string,
  accountId: string,
  deps: AppDeps,
): Promise<CutInResult> {
  const clear = input.clear === true;
  const noted = noteOf(input.note);
  if (!clear && !noted.ok) return { ok: false, reason: 'BAD_NOTE' };

  let fromSerial = '';
  let effectiveAt: string | undefined;
  if (!clear) {
    fromSerial = typeof input.fromSerial === 'string' ? normalizeSerial(input.fromSerial) ?? '' : '';
    if (!fromSerial) return { ok: false, reason: 'BAD_SERIAL' };
    if (input.effectiveAt !== undefined && input.effectiveAt !== null && input.effectiveAt !== '') {
      const iso = strictIso(input.effectiveAt);
      if (!iso) return { ok: false, reason: 'BAD_DATE' };
      effectiveAt = iso;
    }
  }

  const opened = await openForIssue(issueId, deps);
  if (!opened) return { ok: false, reason: 'NO_INVESTIGATION' };
  if (!opened.policy || !canHold(opened.policy, accountId)) return { ok: false, reason: 'NOT_ALLOWED' };
  if (!(await seesEveryUnitIssue(deps, opened.world, opened.lotId))) return { ok: false, reason: 'NOT_VISIBLE' };
  if (!clear) {
    const resolved = resolveLot({ serial: fromSerial }, opened.world.lots);
    if (resolved.status !== 'RESOLVED' || resolved.lotId !== opened.lotId) return { ok: false, reason: 'BAD_SERIAL' };
  }

  const owner = randomUUID();
  const got = await deps.acquireLock(opened.investigation.investigationId, owner, deps.nowMs());
  if (got === 'BUSY') return { ok: false, reason: 'BUSY' };
  try {
    const fresh = await deps.getInvestigation(opened.investigation.investigationId);
    if (!fresh || fresh.status !== 'OPEN') return { ok: false, reason: 'NO_INVESTIGATION' };
    if (clear) {
      const next = { ...fresh };
      delete next.cutIn;
      await deps.putInvestigation(next);
      return { ok: true };
    }
    const cutIn: CutIn = {
      fromSerial,
      setBy: accountId,
      ...(await nameOf(accountId, deps)),
      setAt: new Date(deps.nowMs()).toISOString(),
      ...(effectiveAt ? { effectiveAt } : {}),
      ...(noted.ok && noted.note ? { note: noted.note } : {}),
    };
    await deps.putInvestigation({ ...fresh, cutIn });
    return { ok: true };
  } finally {
    await deps.releaseLock(opened.investigation.investigationId, owner);
  }
}

export async function setSafetyDecision(
  input: { status: unknown },
  issueId: string,
  accountId: string,
  deps: AppDeps,
): Promise<HoldResult> {
  if (typeof input.status !== 'string' || !SAFETY.includes(input.status as SafetyDecisionStatus)) {
    return { ok: false, reason: 'BAD_STATUS' };
  }
  const status = input.status as SafetyDecisionStatus;
  const opened = await openForIssue(issueId, deps);
  if (!opened) return { ok: false, reason: 'NO_INVESTIGATION' };
  if (!opened.policy || accountId !== opened.policy.safetyReviewerAccountId) {
    return { ok: false, reason: 'NOT_ALLOWED' };
  }
  if (!(await seesEveryUnitIssue(deps, opened.world, opened.lotId))) return { ok: false, reason: 'NOT_VISIBLE' };

  const owner = randomUUID();
  const got = await deps.acquireLock(opened.investigation.investigationId, owner, deps.nowMs());
  if (got === 'BUSY') return { ok: false, reason: 'BUSY' };
  try {
    const fresh = await deps.getInvestigation(opened.investigation.investigationId);
    if (!fresh || fresh.status !== 'OPEN') return { ok: false, reason: 'NO_INVESTIGATION' };
    const safetyDecision: SafetyDecision = {
      status,
      setBy: accountId,
      ...(await nameOf(accountId, deps)),
      setAt: new Date(deps.nowMs()).toISOString(),
    };
    await deps.putInvestigation({ ...fresh, safetyDecision });
    return { ok: true };
  } finally {
    await deps.releaseLock(opened.investigation.investigationId, owner);
  }
}
