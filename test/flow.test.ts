import { describe, expect, it } from 'vitest';
import { S } from './core/fixture';
import { approve, continueExecution } from '../src/application/approve';
import { lotStatus } from '../src/application/lot-status';
import { confirmEvidence } from '../src/application/confirm';
import type { AppDeps } from '../src/application/deps';
import { recompute, type Snapshot } from '../src/application/recompute';
import { panelView } from '../src/application/viewer';
import { harness, LOT_ID } from './harness';

const CANONICAL = ['20001', '20002', '20003', '20004'];

function b26(snap: Snapshot) {
  const view = snap.investigations.find((item) => item.investigation.lotId === LOT_ID);
  if (!view) throw new Error('no B26-09 investigation in snapshot');
  return view;
}

async function recomputeNow(deps: AppDeps): Promise<Snapshot> {
  const nowMs = deps.nowMs();
  return recompute(deps, { nowMs, runAutomatic: true, deadlineMs: nowMs + 50_000 });
}

describe('§12 seed through forge', () => {
  const h = harness();

  it('opens the investigation and posts the safety review and links before any approval', async () => {
    const snap = await recomputeNow(h.deps);
    const view = b26(snap);
    const inv = view.investigation;
    expect(inv.status).toBe('OPEN');
    expect(inv.investigationIssueId).toBeTruthy();
    expect(inv.safetyIssueId).toBeTruthy();
    const investigationIssueId = inv.investigationIssueId;
    const safetyIssueId = inv.safetyIssueId;
    if (!investigationIssueId || !safetyIssueId) throw new Error('missing issue ids');
    expect(h.issues.map((issue) => issue.id)).toEqual(expect.arrayContaining([investigationIssueId, safetyIssueId]));
    expect(h.links.some((link) =>
      (link.inwardId === investigationIssueId && link.outwardId === safetyIssueId)
      || (link.inwardId === safetyIssueId && link.outwardId === investigationIssueId),
    )).toBe(true);
    expect(h.links.some((link) =>
      link.inwardId === investigationIssueId || link.outwardId === investigationIssueId,
    )).toBe(true);
    const notices = h.comments.filter((comment) => comment.approver);
    expect(notices).toHaveLength(1);
    expect(notices[0]?.issueId).toBe(investigationIssueId);
    expect(h.comments.filter((comment) => !comment.approver)).toHaveLength(0);
    expect(h.approvals.size).toBe(0);
  });

  it('a second recompute makes no Jira writes', async () => {
    const before = h.writes;
    await recomputeNow(h.deps);
    expect(h.writes).toBe(before);
  });

  it('confirming 00418 supersedes the proposal at $4,440', async () => {
    const oldId = (await h.lot()).latestProposalId;
    if (!oldId) throw new Error('missing proposal');
    const confirmed = await confirmEvidence({
      issueId: '20004',
      key: 'INSTALLER_CERTIFIED',
      value: true,
      source: 'AGENT_CONFIRMED',
    }, 'agent', h.deps);
    expect(confirmed.ok).toBe(true);
    const nextId = (await h.lot()).latestProposalId;
    if (!nextId) throw new Error('missing new proposal');
    expect(nextId).not.toBe(oldId);
    const proposal = await h.deps.getProposal(nextId);
    expect(proposal?.supersedes).toBe(oldId);
    expect(proposal?.estimate.proposedCents).toBe(444000);
  });

  it('rejects a non-approver and a partial view', async () => {
    const proposalId = (await h.lot()).latestProposalId;
    if (!proposalId) throw new Error('missing proposal');
    const denied = await approve({ proposalId }, 'agent', h.deps);
    expect(denied).toEqual({ ok: false, reason: 'NOT_APPROVER' });
    expect(h.comments.filter((comment) => comment.approver)).toHaveLength(1);
    expect(h.comments.filter((comment) => !comment.approver)).toHaveLength(0);
    expect(h.approvals.size).toBe(0);

    h.hidden.add('20005');
    try {
      const partial = await approve({ proposalId }, 'admin', h.deps);
      expect(partial).toEqual({ ok: false, reason: 'PARTIAL_VIEW' });
      expect(h.approvals.size).toBe(0);
    } finally {
      h.hidden.delete('20005');
    }
  });

  it('posts four internal routing notes on the canonical RMAs', async () => {
    const proposalId = (await h.lot()).latestProposalId;
    if (!proposalId) throw new Error('missing proposal');
    const result = await approve({ proposalId }, 'admin', h.deps);
    expect(result.ok).toBe(true);
    const routed = h.comments.filter((comment) => !comment.approver);
    expect(routed.map((comment) => comment.issueId).sort()).toEqual(CANONICAL);
    expect(routed).toHaveLength(4);
    const routes = [...h.ledger.values()].filter((entry) => entry.kind === 'ROUTE_UNIT' && entry.status === 'APPLIED');
    for (const comment of routed) {
      const route = routes.find((entry) => entry.targetIssueId === comment.issueId);
      expect(route).toBeDefined();
      expect(comment.body).toContain(`[BS:${route?.actionId}]`);
    }
    expect(h.approvals.size).toBe(1);
    const status = await lotStatus({ lotId: 'B26-09' }, h.deps);
    const lot = status.lots[0];
    expect(lot && 'proposalStatus' in lot ? lot.proposalStatus : '').toBe('Applied');
  });

  it('recompute and approving again adds no comments', async () => {
    const before = h.comments.length;
    const proposalId = (await h.lot()).latestProposalId;
    if (!proposalId) throw new Error('missing proposal');
    await recomputeNow(h.deps);
    const again = await approve({ proposalId }, 'admin', h.deps);
    expect(h.comments).toHaveLength(before);
    if (!again.ok) expect(again.reason).toBe('ALREADY_APPROVED');
    else expect(again.applied).toEqual([]);
  });

  it('damage on 00415 supersedes and puts the unit under review', async () => {
    const previousProposalId = (await h.lot()).latestProposalId;
    if (!previousProposalId) throw new Error('missing proposal');
    const confirmed = await confirmEvidence({
      issueId: '20002',
      key: 'PHYSICAL_DAMAGE',
      value: true,
      source: 'AGENT_CONFIRMED',
    }, 'agent', h.deps);
    expect(confirmed.ok).toBe(true);
    if (confirmed.ok) expect(confirmed.previous).toEqual([false]);
    const snap = await recomputeNow(h.deps);
    const view = b26(snap);
    const unit = snap.units.find((item) => item.serial === S('00415'));
    if (!unit) throw new Error('missing 00415');
    expect(view.plan.guidance[unit.unitId]).toBe('UNDER_REVIEW');
    expect(view.plan.underReview.map((row) => row.serial)).toEqual([S('00415')]);
    expect(view.proposal?.supersedes).toBe(previousProposalId);
    expect(view.proposal?.actions.map((action) => action.kind)).toEqual(['WITHDRAW_GUIDANCE', 'CREATE_REVIEW_TASK']);
  });

  it('hides RMA-2 and the 00415 serial from a partial panel', async () => {
    h.hidden.add('20002');
    try {
      const view = await panelView('20001', 'viewer', h.deps);
      expect(view.partial).toBe(true);
      const json = JSON.stringify(view);
      expect(json).not.toContain('RMA-2');
      expect(json).not.toContain(S('00415'));
    } finally {
      h.hidden.delete('20002');
    }
  });
});

describe('deadline then continue', () => {
  const h = harness();

  it('stops after two routes and continue posts the other two without a new approval', async () => {
    let routesWritten = 0;
    h.setAfterWrite((action) => {
      if (action.kind !== 'ROUTE_UNIT') return;
      routesWritten += 1;
      if (routesWritten === 2) h.advance(20_000);
    });

    await recomputeNow(h.deps);
    const confirmed = await confirmEvidence({
      issueId: '20004',
      key: 'INSTALLER_CERTIFIED',
      value: true,
      source: 'AGENT_CONFIRMED',
    }, 'agent', h.deps);
    expect(confirmed.ok).toBe(true);
    const proposalId = (await h.lot()).latestProposalId;
    if (!proposalId) throw new Error('missing proposal');

    const approved = await approve({ proposalId }, 'admin', h.deps);
    expect(approved.ok).toBe(true);
    if (approved.ok) {
      expect(approved.stopped?.reason).toBe('DEADLINE');
      expect(approved.remaining).toHaveLength(2);
    }
    expect(h.comments.filter((comment) => !comment.approver)).toHaveLength(2);
    expect(h.approvals.size).toBe(1);

    const continued = await continueExecution({ investigationId: (await h.lot()).investigationId }, 'admin', h.deps);
    expect(continued.ok).toBe(true);
    const routed = h.comments.filter((comment) => !comment.approver);
    expect(routed).toHaveLength(4);
    expect(routed.map((comment) => comment.issueId).sort()).toEqual(CANONICAL);
    expect(h.approvals.size).toBe(1);
  });
});
