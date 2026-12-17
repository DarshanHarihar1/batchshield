import { randomUUID } from 'node:crypto';
import type { Containment, ContainmentStatus, Policy, SafetyDecision, SafetyDecisionStatus } from '../core/index';
import type { AppDeps } from './deps';
import { loadWorld, type World } from './recompute';

export type HoldResult =
  | { ok: true }
  | { ok: false; reason: 'NOT_ALLOWED' | 'BAD_STATUS' | 'BAD_NOTE' | 'NO_INVESTIGATION' | 'BUSY' };

const CONTAINMENT: readonly ContainmentStatus[] = ['NONE', 'QUARANTINE', 'INSPECT_BEFORE_USE', 'CONTAINED'];
const SAFETY: readonly SafetyDecisionStatus[] = ['NOT_ASSESSED', 'NOT_SAFETY', 'POSSIBLE_REPORTABLE'];
const NOTE_LIMIT = 500;

function lotIdForIssue(world: World, issueId: string): string | undefined {
  const owned = world.units.find((unit) => unit.issueIds.includes(issueId));
  if (owned && owned.lot.status === 'RESOLVED') return owned.lot.lotId;
  return world.unresolved.find((item) => item.issueId === issueId)?.lotId;
}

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
  return { investigation, policy };
}

export async function setContainment(
  input: { status: unknown; note?: unknown },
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

  const opened = await openForIssue(issueId, deps);
  if (!opened) return { ok: false, reason: 'NO_INVESTIGATION' };
  if (!opened.policy || !canHold(opened.policy, accountId)) return { ok: false, reason: 'NOT_ALLOWED' };

  const owner = randomUUID();
  const got = await deps.acquireLock(opened.investigation.investigationId, owner, deps.nowMs());
  if (got === 'BUSY') return { ok: false, reason: 'BUSY' };
  try {
    const fresh = await deps.getInvestigation(opened.investigation.investigationId);
    if (!fresh || fresh.status !== 'OPEN') return { ok: false, reason: 'NO_INVESTIGATION' };
    const containment: Containment = {
      status,
      setBy: accountId,
      ...(await nameOf(accountId, deps)),
      setAt: new Date(deps.nowMs()).toISOString(),
      ...(noted.note ? { note: noted.note } : {}),
    };
    await deps.putInvestigation({ ...fresh, containment });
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
