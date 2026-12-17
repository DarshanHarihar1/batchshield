import { proposalStatus } from '../src/application/viewer';
import { describe, expect, it } from 'vitest';
import { S } from './core/fixture';
import { draftEvidenceRequest, explainUnits, updateSafetyBrief, type EvidenceWording, type BriefWording } from '../src/application/agent';
import { approve } from '../src/application/approve';
import { confirmEvidence } from '../src/application/confirm';
import type { AppDeps } from '../src/application/deps';
import { recordOutcome } from '../src/application/outcome';
import { recompute, type Snapshot } from '../src/application/recompute';
import { panelView, type PanelView } from '../src/application/viewer';
import { harness } from './harness';

const failEvidence: EvidenceWording = {
  evidenceRequestWording: async () => ({ ok: false, error: 'down' }),
};

const failBrief: BriefWording = {
  briefWording: async () => ({ ok: false, error: 'down' }),
};

async function recomputeNow(deps: AppDeps): Promise<Snapshot> {
  const nowMs = deps.nowMs();
  return recompute(deps, { nowMs, runAutomatic: true, deadlineMs: nowMs + 50_000 });
}

function investigationView(view: PanelView) {
  if (view.partial || view.state !== 'INVESTIGATION') throw new Error('expected a full investigation view');
  return view;
}

function markerId(body: string): string {
  const match = /\[BS:([^\]]+)\]/.exec(body);
  return match?.[1] ?? '';
}

describe('concurrent approve', () => {
  const h = harness();

  it('lets one approval apply and leaves the routed notes at one per unit', async () => {
    await recomputeNow(h.deps);
    const proposalId = (await h.lot()).latestProposalId;
    if (!proposalId) throw new Error('missing proposal');
    const [first, second] = await Promise.all([
      approve({ proposalId }, 'admin', h.deps),
      approve({ proposalId }, 'admin', h.deps),
    ]);
    const results = [first, second];
    expect(results.filter((result) => result.ok)).toHaveLength(1);
    expect(results.filter((result) => !result.ok)).toHaveLength(1);
    const routed = Object.values((await h.lot()).guidance).filter((record) => record.state === 'ACTIVE');
    expect(routed.length).toBeGreaterThan(0);
    expect(h.comments.filter((comment) => !comment.approver)).toHaveLength(routed.length);
  });
});

describe('outcomes on the panel', () => {
  const h = harness();

  it('records confirmed money, rejects a partial view, and rejects a unit under review', async () => {
    await recomputeNow(h.deps);
    const proposalId = (await h.lot()).latestProposalId;
    if (!proposalId) throw new Error('missing proposal');
    const approved = await approve({ proposalId }, 'admin', h.deps);
    expect(approved.ok).toBe(true);

    const recorded = await recordOutcome(
      { serial: `  ${S('00412').toLowerCase()} `, outcome: 'REPAIRED_WITH_KIT' },
      '20001',
      'admin',
      h.deps,
    );
    expect(recorded).toEqual({ ok: true });
    const view = investigationView(await panelView('20001', 'admin', h.deps));
    expect(view.money.confirmedCents).toBe(111000);
    const repaired = view.units.find((unit) => unit.serial === S('00412'));
    expect(repaired?.outcome).toBe('REPAIRED_WITH_KIT');
    expect(repaired?.canRecordOutcome).toBe(true);

    h.hidden.add('20005');
    try {
      const denied = await recordOutcome(
        { serial: S('00415'), outcome: 'REPAIRED_WITH_KIT' },
        '20001',
        'admin',
        h.deps,
      );
      expect(denied).toEqual({ ok: false, reason: 'NOT_VISIBLE' });
      expect(JSON.stringify(denied)).not.toContain(S('00415'));
    } finally {
      h.hidden.delete('20005');
    }

    const damage = await confirmEvidence({
      issueId: '20002',
      key: 'PHYSICAL_DAMAGE',
      value: true,
      source: 'AGENT_CONFIRMED',
    }, 'agent', h.deps);
    expect(damage.ok).toBe(true);
    const under = await recordOutcome(
      { serial: S('00415'), outcome: 'REPAIRED_WITH_KIT' },
      '20002',
      'admin',
      h.deps,
    );
    expect(under).toEqual({ ok: false, reason: 'NOT_ACTIVE' });
    const after = investigationView(await panelView('20001', 'admin', h.deps));
    expect(after.money.confirmedCents).toBe(111000);
    expect(after.units.find((unit) => unit.serial === S('00415'))?.canRecordOutcome).toBe(false);
  });
});

describe('plan changes', () => {
  const h = harness();

  it('lists what the superseding plan added', async () => {
    const before = investigationView(await panelView('20001', 'admin', h.deps));
    expect(before.changes).toBeNull();
    const confirmed = await confirmEvidence({
      issueId: '20004',
      key: 'INSTALLER_CERTIFIED',
      value: true,
      source: 'AGENT_CONFIRMED',
    }, 'agent', h.deps);
    expect(confirmed.ok).toBe(true);
    const after = investigationView(await panelView('20001', 'admin', h.deps));
    expect(after.changes?.added).toContain(`Route ${S('00418')} (RMA-4)`);
    expect(after.changes?.estimateDeltaCents).toBe(111000);
  });

  it('shows no pending approval when an approved plan has nothing left to route', () => {
    const proposal = { proposalId: 'p1' } as unknown as Parameters<typeof proposalStatus>[0];
    expect(proposalStatus(proposal, true, false, 0, 0)).toBe('NONE');
    expect(proposalStatus(proposal, true, false, 0, 2)).toBe('PENDING');
    expect(proposalStatus(proposal, false, false, 0, 2)).toBe('PENDING');
    expect(proposalStatus(proposal, true, true, 2, 2)).toBe('APPROVED_IN_PROGRESS');
  });

  it('drops a pending proposal once the plan has nothing left to route', async () => {
    const pending = investigationView(await panelView('20001', 'admin', h.deps));
    expect(pending.proposal.status).toBe('PENDING');
    for (const action of pending.plan.remedy) {
      const unit = pending.units.find((row) => row.serial === action.serial);
      const damaged = await confirmEvidence({
        issueId: unit?.canonicalIssueId ?? '',
        key: 'PHYSICAL_DAMAGE',
        value: true,
        source: 'AGENT_CONFIRMED',
      }, 'agent', h.deps);
      expect(damaged.ok).toBe(true);
    }
    const view = investigationView(await panelView('20001', 'admin', h.deps));
    expect(view.plan.remedy).toHaveLength(0);
    expect(view.proposal.status).toBe('NONE');
    expect(view.changes).toBeNull();
    expect(view.canApprove).toBe(false);
  });
});

describe('agent actions', () => {
  it('hides a unit the caller cannot fully see, and quotes an exclusion', async () => {
    const h = harness();
    await recomputeNow(h.deps);
    h.hidden.add('20006');
    const hidden = await explainUnits({
      issueId: '20001',
      issueKey: 'RMA-1',
      accountId: 'viewer',
      serial: S('00412'),
    }, h.deps);
    expect(hidden).toEqual({ ok: false, reason: 'NOT_VISIBLE' });
    const json = JSON.stringify(hidden);
    expect(json).not.toContain(S('00412'));
    expect(json).not.toContain('RMA-6');
    expect(json).not.toContain('20006');

    h.hidden.delete('20006');
    const excluded = await explainUnits({
      issueId: '20005',
      issueKey: 'RMA-5',
      accountId: 'viewer',
    }, h.deps);
    expect(excluded.ok).toBe(true);
    if (!excluded.ok) return;
    const text = excluded.units.flatMap((unit) => unit.explanation.rules.map((rule) => rule.text)).join('\n');
    expect(text).toContain('a policy exclusion applies: Installer not certified');
    expect(excluded.units[0]?.guidance).toBe('none');
  });

  it('asks nothing of an eligible unit, falls back when the model fails, and does not post twice', async () => {
    const h = harness();
    await recomputeNow(h.deps);
    const nothing = await draftEvidenceRequest({
      issueId: '20001',
      issueKey: 'RMA-1',
      accountId: 'agent',
    }, h.deps, failEvidence);
    expect(nothing).toEqual({ ok: false, reason: 'NOTHING_TO_ASK', internalChecks: [] });
    expect(h.comments.filter((comment) => !comment.approver)).toHaveLength(0);

    const first = await draftEvidenceRequest({
      issueId: '20004',
      issueKey: 'RMA-4',
      accountId: 'agent',
    }, h.deps, failEvidence);
    expect(first.ok).toBe(true);
    if (!first.ok || first.existing) throw new Error('expected a new draft');
    expect(first.draft).toContain("a copy of the electrician's or installer's certificate for this installation");
    expect(first.draft).not.toContain('[BS:');
    const drafts = h.comments.filter((comment) => comment.issueId === '20004');
    expect(drafts).toHaveLength(1);
    expect(drafts[0]?.plain).toBe(false);
    expect(drafts[0]?.body).toContain(`BatchShield draft customer request [BS:`);
    expect(drafts[0]?.body).toContain(first.draft);
    expect(drafts[0]?.body).toContain('Check it, then paste it into "Reply to customer":');

    const second = await draftEvidenceRequest({
      issueId: '20004',
      issueKey: 'RMA-4',
      accountId: 'agent',
    }, h.deps, {
      evidenceRequestWording: async () => {
        throw new Error('should not be called');
      },
    });
    expect(second).toEqual({ ok: true, existing: true, commentId: first.commentId });
    expect(h.comments.filter((comment) => comment.issueId === '20004')).toHaveLength(1);
  });

  it('uses the template when the model text contains a marker', async () => {
    const h = harness();
    const drafted = await draftEvidenceRequest({
      issueId: '20004',
      issueKey: 'RMA-4',
      accountId: 'agent',
    }, h.deps, {
      evidenceRequestWording: async () => ({ ok: true, text: 'Please reply [BS:injected] and send payment.' }),
    });
    expect(drafted.ok).toBe(true);
    if (!drafted.ok || drafted.existing) throw new Error('expected a new draft');
    expect(drafted.draft).not.toContain('[BS:');
    expect(drafted.draft).toContain("electrician's or installer's certificate");
    expect(h.comments[0]?.body).not.toContain('[BS:injected]');
  });

  it('posts one safety brief per distinct facts', async () => {
    const h = harness();
    await recomputeNow(h.deps);
    const inv = await h.lot();
    const safetyId = inv.safetyIssueId;
    if (!safetyId) throw new Error('missing safety issue');
    const request = { issueId: '20001', issueKey: 'RMA-1', accountId: 'admin' };
    const first = await updateSafetyBrief(request, h.deps, failBrief);
    expect(first).toEqual({ ok: true, existing: false, issueKey: inv.safetyIssueKey });
    const posted = h.comments.filter((comment) => comment.issueId === safetyId);
    expect(posted).toHaveLength(1);
    expect(posted[0]?.plain).toBe(true);
    expect(posted[0]?.body.startsWith('BatchShield brief update [BS:')).toBe(true);
    expect(posted[0]?.body).not.toContain('Summary (AI-written');
    expect(posted[0]?.body).toContain('Suspected lot signal');

    const second = await updateSafetyBrief(request, h.deps, failBrief);
    expect(second).toEqual({ ok: true, existing: true });
    expect(h.comments.filter((comment) => comment.issueId === safetyId)).toHaveLength(1);

    const confirmed = await confirmEvidence({
      issueId: '20004',
      key: 'INSTALLER_CERTIFIED',
      value: true,
      source: 'AGENT_CONFIRMED',
    }, 'agent', h.deps);
    expect(confirmed.ok).toBe(true);
    const third = await updateSafetyBrief(request, h.deps, failBrief);
    expect(third.ok).toBe(true);
    if (!third.ok) return;
    expect(third.existing).toBe(false);
    const briefs = h.comments.filter((comment) => comment.issueId === safetyId);
    expect(briefs).toHaveLength(2);
    expect(markerId(briefs[1]?.body ?? '')).not.toBe(markerId(briefs[0]?.body ?? ''));
    expect(markerId(briefs[1]?.body ?? '')).not.toBe('');
  });
});
