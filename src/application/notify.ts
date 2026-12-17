import { hashId, type Investigation } from '../core/index';
import type { AppDeps, ApproverComment } from './deps';
import { httpStatusOf } from './http-error';

export type { ApproverComment };

type LotRequest = { issueId: string; key: string };

/** ADF comment: mention, sentence, link to one request, marker in a text node. */
export function approverCommentDoc(input: ApproverComment): { type: 'doc'; version: 1; content: unknown[] } {
  const request: { type: 'text'; text: string; marks?: { type: 'link'; attrs: { href: string } }[] } = input.requestHref
    ? { type: 'text', text: input.requestKey, marks: [{ type: 'link', attrs: { href: input.requestHref } }] }
    : { type: 'text', text: input.requestKey };
  return {
    type: 'doc',
    version: 1,
    content: [{
      type: 'paragraph',
      content: [
        { type: 'mention', attrs: { id: input.mentionAccountId, text: '@Approver' } },
        { type: 'text', text: ' A routing plan is waiting for your approval. Open request ' },
        request,
        { type: 'text', text: `. ${input.marker}` },
      ],
    }],
  };
}

/** Smallest numeric issue id in the lot that has a key. Used only as a link, never as a comment target. */
export function lotRequestLink(
  world: {
    units: readonly { lot: { status: string; lotId?: string }; issueIds: readonly string[] }[];
    unresolved: readonly { issueId: string; lotId?: string }[];
    tickets: readonly { ticket: { issueId: string; key: string } }[];
  },
  lotId: string,
): LotRequest | undefined {
  const ids = new Set<string>();
  for (const unit of world.units) {
    if (unit.lot.status !== 'RESOLVED' || unit.lot.lotId !== lotId) continue;
    for (const id of unit.issueIds) ids.add(id);
  }
  for (const item of world.unresolved) {
    if (item.lotId === lotId) ids.add(item.issueId);
  }
  const candidates: LotRequest[] = [];
  for (const id of ids) {
    const record = world.tickets.find((item) => item.ticket.issueId === id);
    if (record?.ticket.key) candidates.push({ issueId: id, key: record.ticket.key });
  }
  candidates.sort((a, b) => compareIssueId(a.issueId, b.issueId));
  return candidates[0];
}

/**
 * One notification per pending proposal: assign the investigation to the approver if needed,
 * then one internal comment on the investigation issue. Never writes the customer request.
 * Failures are recorded on the ledger and do not throw.
 */
export async function notifyApprover(
  input: {
    investigation: Investigation;
    approverAccountId: string | undefined;
    request: LotRequest | undefined;
    deadlineMs: number;
  },
  deps: AppDeps,
): Promise<void> {
  const approver = input.approverAccountId;
  const issueId = input.investigation.investigationIssueId;
  const request = input.request;
  if (!approver || !issueId || !request) return;
  if (issueId === request.issueId) return;
  if (deps.nowMs() > input.deadlineMs - 5_000) return;

  const actionId = hashId('notify-approver', input.investigation.latestProposalId ?? '');
  const proposalId = input.investigation.latestProposalId ?? '';
  const digest = hashId('notify-approver', proposalId, approver, request.issueId);
  const marker = `[BS:${actionId}]`;
  const ledger = await deps.listLedger(input.investigation.investigationId);
  const prev = ledger.find((entry) => entry.actionId === actionId);
  if (prev?.status === 'APPLIED' || prev?.status === 'BLOCKED') return;
  // One notice per waiting period: a plan that replaces a plan still waiting does not notify again.
  // Approval-gated actions are the trace of an approval.
  const approvals = ledger
    .filter((entry) => ['ROUTE_UNIT', 'WITHDRAW_GUIDANCE', 'CREATE_REVIEW_TASK'].includes(entry.kind) && entry.updatedAt)
    .map((entry) => entry.updatedAt)
    .sort();
  const lastApprovedAt = approvals[approvals.length - 1] ?? '';
  const alreadyWaiting = ledger.some((entry) =>
    entry.kind === 'NOTIFY_APPROVER' && entry.actionId !== actionId
    && entry.status === 'APPLIED' && entry.updatedAt > lastApprovedAt);
  if (alreadyWaiting) return;

  const attempts = (prev?.attempts ?? 0) + 1;
  const base = {
    actionId,
    investigationId: input.investigation.investigationId,
    kind: 'NOTIFY_APPROVER' as const,
    actionDigest: digest,
    actor: 'APP' as const,
    attempts,
  };
  const stamp = (status: 'INTENT' | 'APPLIED' | 'UNCERTAIN' | 'FAILED' | 'BLOCKED', extra?: { artifactId?: string; lastErrorCode?: string }) =>
    deps.putLedger({
      ...base,
      status,
      updatedAt: new Date(deps.nowMs()).toISOString(),
      ...(extra?.artifactId ? { artifactId: extra.artifactId } : {}),
      ...(extra?.lastErrorCode ? { lastErrorCode: extra.lastErrorCode } : {}),
    });

  await stamp('INTENT');
  let search;
  try {
    search = await deps.findCommentsByMarker('app', issueId, actionId);
  } catch {
    await stamp('UNCERTAIN');
    return;
  }
  if (!search.complete) {
    await stamp('UNCERTAIN');
    return;
  }
  if (search.found.length > 1) {
    await stamp('BLOCKED', { lastErrorCode: 'MULTIPLE_MARKERS' });
    return;
  }
  const existing = search.found[0];
  if (existing) {
    await stamp('APPLIED', { artifactId: existing.id });
    return;
  }

  let assignment: { assigneeAccountId?: string; origin: string };
  try {
    assignment = await deps.readIssueAssignment(issueId);
  } catch {
    await stamp('UNCERTAIN');
    return;
  }
  if (assignment.assigneeAccountId !== approver) {
    try {
      await deps.assignIssue(issueId, approver);
    } catch {
      await stamp('UNCERTAIN');
      return;
    }
  }

  const origin = assignment.origin.replace(/\/$/, '');
  const requestHref = origin ? `${origin}/browse/${request.key}` : undefined;
  try {
    const posted = await deps.postApproverComment({
      issueId,
      mentionAccountId: approver,
      requestKey: request.key,
      ...(requestHref ? { requestHref } : {}),
      marker,
    });
    await stamp('APPLIED', { artifactId: posted.id });
  } catch (error) {
    const status = httpStatusOf(error);
    if (status !== undefined && status >= 400 && status < 500) {
      await stamp('FAILED', { lastErrorCode: `HTTP_${status}` });
      return;
    }
    await stamp('UNCERTAIN');
  }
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
