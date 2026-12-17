import { describe, expect, it } from 'vitest';
import { approve } from '../src/application/approve';
import { explainUnits } from '../src/application/agent';
import { confirmEvidence } from '../src/application/confirm';
import { setContainment, setSafetyDecision } from '../src/application/containment';
import type { AppDeps } from '../src/application/deps';
import { buildDemoSeed } from '../src/application/demo-seed';
import { lotStatus } from '../src/application/lot-status';
import { approverCommentDoc } from '../src/application/notify';
import { recordOutcome } from '../src/application/outcome';
import { recompute, type Snapshot } from '../src/application/recompute';
import { panelView, type PanelView } from '../src/application/viewer';
import { at, LOTS, S, T } from './core/fixture';
import { harness, LOT_ID } from './harness';

function b26(snap: Snapshot) {
  const view = snap.investigations.find((item) => item.investigation.lotId === LOT_ID);
  if (!view) throw new Error('no B26-09 investigation in snapshot');
  return view;
}

async function recomputeNow(deps: AppDeps): Promise<Snapshot> {
  const nowMs = deps.nowMs();
  return recompute(deps, { nowMs, runAutomatic: true, deadlineMs: nowMs + 50_000 });
}

function fullLot<T extends { lotId: string }>(lots: readonly T[], lotId: string): Exclude<T, { partial: true }> {
  const lot = lots.find((item) => item.lotId === lotId);
  if (!lot || !('product' in lot)) throw new Error(`expected a full row for ${lotId}`);
  return lot as unknown as Exclude<T, { partial: true }>;
}

function investigationView(view: PanelView) {
  if (view.partial || view.state !== 'INVESTIGATION') throw new Error('expected the investigation view');
  return view;
}

describe('demo seed and lot status fields', () => {
  it('puts supplier and component lot on the demo lots only', () => {
    const seeded = buildDemoSeed(T, 'admin');
    const current = seeded.lots.find((lot) => lot.lotId === 'B26-09');
    const previous = seeded.lots.find((lot) => lot.lotId === 'B25-11');
    expect(current).toMatchObject({ supplier: 'Northline Components', componentLot: 'NC-RLY-2609' });
    expect(previous).toMatchObject({ supplier: 'Northline Components', componentLot: 'NC-RLY-2511' });
    for (const lot of LOTS) {
      expect(lot.supplier).toBeUndefined();
      expect(lot.componentLot).toBeUndefined();
    }
  });

  it('shows supplier, component lot, and realised estimate on a full lot row only', async () => {
    const h = harness();
    await recomputeNow(h.deps);
    const before = fullLot((await lotStatus({ lotId: LOT_ID }, h.deps)).lots, LOT_ID);
    expect(before.supplier).toBeUndefined();
    expect(before.componentLot).toBeUndefined();
    expect(before.money.realisedEstimate).toBe('$0');
    expect(JSON.stringify(before)).not.toContain('confirmed');

    const stored = (await h.deps.listCurrentLots()).find((lot) => lot.lotId === LOT_ID);
    if (!stored) throw new Error('missing lot');
    await h.demo.putLot({ ...stored, supplier: 'Northline Components', componentLot: 'NC-RLY-2609' });
    const after = fullLot((await lotStatus({ lotId: LOT_ID }, h.deps)).lots, LOT_ID);
    expect(after.supplier).toBe('Northline Components');
    expect(after.componentLot).toBe('NC-RLY-2609');
    expect(after.money.realisedEstimate).toBe('$0');

    h.hidden.add('20005');
    const partial = await lotStatus({ lotId: LOT_ID }, h.deps);
    const body = JSON.stringify(partial);
    expect(partial.lots).toEqual([{ lotId: LOT_ID, partial: true, visible: 5, total: 6 }]);
    expect(body).not.toContain('Northline');
    expect(body).not.toContain('NC-RLY-2609');
    expect(body).not.toContain('VoltHome');
    expect(body).not.toContain('realisedEstimate');
  });
});

describe('approver notification', () => {
  it('builds a mention, a link, and a marker text node', () => {
    const linked = approverCommentDoc({
      issueId: 'iss-1',
      mentionAccountId: 'admin',
      requestKey: 'RMA-1',
      requestHref: 'https://example.atlassian.net/browse/RMA-1',
      marker: '[BS:abc]',
    });
    expect(linked).toEqual({
      type: 'doc',
      version: 1,
      content: [{
        type: 'paragraph',
        content: [
          { type: 'mention', attrs: { id: 'admin', text: '@Approver' } },
          { type: 'text', text: ' A routing plan is waiting for your approval. Open request ' },
          {
            type: 'text',
            text: 'RMA-1',
            marks: [{ type: 'link', attrs: { href: 'https://example.atlassian.net/browse/RMA-1' } }],
          },
          { type: 'text', text: '. [BS:abc]' },
        ],
      }],
    });

    const plain = approverCommentDoc({
      issueId: 'iss-1',
      mentionAccountId: 'admin',
      requestKey: 'RMA-1',
      marker: '[BS:abc]',
    });
    const paragraph = plain.content[0] as { content: { type: string; text?: string }[] };
    expect(paragraph.content[2]).toEqual({ type: 'text', text: 'RMA-1' });
    expect(paragraph.content.some((node) => node.type === 'text' && node.text?.includes('[BS:abc]'))).toBe(true);
  });

  it('notifies once while a plan waits, even when a newer plan replaces it', async () => {
    const h = harness();
    const snap = await recomputeNow(h.deps);
    const investigationIssueId = b26(snap).investigation.investigationIssueId;
    if (!investigationIssueId) throw new Error('missing investigation issue');

    const notices = h.comments.filter((comment) => comment.approver);
    expect(notices).toHaveLength(1);
    expect(notices[0]?.issueId).toBe(investigationIssueId);
    expect(notices.every((comment) => comment.issueId !== '20001')).toBe(true);
    expect(notices[0]?.body).toContain('@admin');
    expect(notices[0]?.body).toContain('A routing plan is waiting for your approval');
    expect(notices[0]?.body).toContain('RMA-1');
    expect(notices[0]?.body).toContain('https://example.atlassian.net/browse/RMA-1');
    expect(h.assignees.get(investigationIssueId)).toBe('admin');
    expect(h.comments.filter((comment) => !comment.approver)).toHaveLength(0);

    const marker = notices[0]?.body.match(/\[BS:([^\]]+)\]/)?.[1];
    const entry = [...h.ledger.values()].find((item) => item.actionId === marker);
    expect(entry).toMatchObject({
      kind: 'NOTIFY_APPROVER',
      status: 'APPLIED',
      actor: 'APP',
      artifactId: notices[0]?.id,
    });
    expect(entry?.targetIssueId).toBeUndefined();

    const writes = h.writes;
    await recomputeNow(h.deps);
    expect(h.writes).toBe(writes);
    expect(h.comments.filter((comment) => comment.approver)).toHaveLength(1);

    const confirmed = await confirmEvidence({
      issueId: '20004',
      key: 'INSTALLER_CERTIFIED',
      value: true,
      source: 'AGENT_CONFIRMED',
    }, 'agent', h.deps);
    expect(confirmed.ok).toBe(true);
    const again = h.comments.filter((comment) => comment.approver);
    expect(again).toHaveLength(1);
    expect(again.every((comment) => comment.issueId === investigationIssueId)).toBe(true);
    expect(h.comments.filter((comment) => !comment.approver)).toHaveLength(0);

    // After an approval, the next plan that waits notifies again.
    const proposalId = (await h.deps.getInvestigation(b26(await recomputeNow(h.deps)).investigation.investigationId))?.latestProposalId;
    if (!proposalId) throw new Error('missing proposal');
    expect((await approve({ proposalId }, 'admin', h.deps)).ok).toBe(true);
    await confirmEvidence({ issueId: '20004', key: 'PHYSICAL_DAMAGE', value: true, source: 'AGENT_CONFIRMED' }, 'agent', h.deps);
    await recomputeNow(h.deps);
    expect(h.comments.filter((comment) => comment.approver)).toHaveLength(2);
  });
});

describe('containment and safety decision', () => {
  async function opened() {
    const h = harness();
    await recomputeNow(h.deps);
    const policy = await h.deps.getActivePolicy('relay-module');
    if (!policy) throw new Error('missing policy');
    await h.demo.putPolicy({
      ...policy,
      approverAccountId: 'approver',
      investigationOwnerAccountId: 'owner',
      safetyReviewerAccountId: 'safety',
    });
    return h;
  }

  it('allows the approver, owner, and safety reviewer, and rejects everyone else', async () => {
    const h = await opened();
    expect(await setContainment({ status: 'QUARANTINE' }, '20001', 'stranger', h.deps)).toEqual({
      ok: false,
      reason: 'NOT_ALLOWED',
    });
    expect(await setSafetyDecision({ status: 'NOT_SAFETY' }, '20001', 'stranger', h.deps)).toEqual({
      ok: false,
      reason: 'NOT_ALLOWED',
    });
    expect(await setSafetyDecision({ status: 'NOT_SAFETY' }, '20001', 'owner', h.deps)).toEqual({
      ok: false,
      reason: 'NOT_ALLOWED',
    });
    expect(await setSafetyDecision({ status: 'NOT_SAFETY' }, '20001', 'approver', h.deps)).toEqual({
      ok: false,
      reason: 'NOT_ALLOWED',
    });

    const original = h.deps.getActivePolicy;
    h.deps.getActivePolicy = async () => undefined;
    expect(await setContainment({ status: 'NONE' }, '20001', 'approver', h.deps)).toEqual({
      ok: false,
      reason: 'NOT_ALLOWED',
    });
    h.deps.getActivePolicy = original;

    expect(await setContainment({ status: 'QUARANTINE', note: '  Hold the relays.  ' }, '20001', 'owner', h.deps)).toEqual({
      ok: true,
    });
    expect((await h.lot()).containment).toMatchObject({
      status: 'QUARANTINE',
      note: 'Hold the relays.',
      setBy: 'owner',
    });

    expect(await setContainment({ status: 'INSPECT_BEFORE_USE', note: '   ' }, '20001', 'approver', h.deps)).toEqual({
      ok: true,
    });
    const cleared = (await h.lot()).containment;
    expect(cleared?.status).toBe('INSPECT_BEFORE_USE');
    expect(cleared?.note).toBeUndefined();
    expect(cleared?.setBy).toBe('approver');

    expect(await setContainment({ status: 'CONTAINED', note: 'Boxed' }, '20001', 'safety', h.deps)).toEqual({ ok: true });
    expect(await setSafetyDecision({ status: 'POSSIBLE_REPORTABLE' }, '20001', 'safety', h.deps)).toEqual({ ok: true });
    const chosen = await h.lot();
    expect(chosen.containment).toMatchObject({ status: 'CONTAINED', note: 'Boxed', setBy: 'safety' });
    expect(chosen.safetyDecision).toMatchObject({ status: 'POSSIBLE_REPORTABLE', setBy: 'safety' });

    expect(await setContainment({ status: 'QUARANTINE', note: 'x'.repeat(501) }, '20001', 'owner', h.deps)).toEqual({
      ok: false,
      reason: 'BAD_NOTE',
    });
    expect(await setContainment({ status: 'QUARANTINE', note: 12 }, '20001', 'owner', h.deps)).toEqual({
      ok: false,
      reason: 'BAD_NOTE',
    });
    expect(await setContainment({ status: 'HOLD' }, '20001', 'owner', h.deps)).toEqual({
      ok: false,
      reason: 'BAD_STATUS',
    });
    expect(await setSafetyDecision({ status: 'FILED' }, '20001', 'safety', h.deps)).toEqual({
      ok: false,
      reason: 'BAD_STATUS',
    });
    expect((await h.lot()).containment?.note).toBe('Boxed');
  });

  it('returns busy while the investigation lock is held', async () => {
    const h = await opened();
    const investigationId = (await h.lot()).investigationId;
    expect(await h.deps.acquireLock(investigationId, 'tester', h.deps.nowMs())).toBe('ACQUIRED');
    expect(await setContainment({ status: 'QUARANTINE' }, '20001', 'owner', h.deps)).toEqual({
      ok: false,
      reason: 'BUSY',
    });
    expect(await setSafetyDecision({ status: 'NOT_SAFETY' }, '20001', 'safety', h.deps)).toEqual({
      ok: false,
      reason: 'BUSY',
    });
    await h.deps.releaseLock(investigationId, 'tester');
    expect(await setContainment({ status: 'QUARANTINE' }, '20001', 'owner', h.deps)).toEqual({ ok: true });
    expect((await h.lot()).containment?.status).toBe('QUARANTINE');
  });

  it('does not set or clear a person\'s hold or safety decision on recompute', async () => {
    const h = harness();
    await recomputeNow(h.deps);
    expect((await h.lot()).containment).toBeUndefined();
    expect((await h.lot()).safetyDecision).toBeUndefined();
    expect(await setContainment({ status: 'CONTAINED', note: 'Person chose this' }, '20001', 'admin', h.deps)).toEqual({
      ok: true,
    });
    expect(await setSafetyDecision({ status: 'NOT_SAFETY' }, '20001', 'admin', h.deps)).toEqual({ ok: true });
    await recomputeNow(h.deps);
    const again = await h.lot();
    expect(again.containment).toMatchObject({ status: 'CONTAINED', note: 'Person chose this', setBy: 'admin' });
    expect(again.safetyDecision).toMatchObject({ status: 'NOT_SAFETY', setBy: 'admin' });
  });

  it('counts new reports after the hold, including a request outside the signal', async () => {
    const h = harness();
    await recomputeNow(h.deps);
    expect(await setContainment({ status: 'QUARANTINE' }, '20001', 'admin', h.deps)).toEqual({ ok: true });
    const stored = await h.lot();
    if (!stored.containment) throw new Error('missing hold');
    await h.putInvestigation({
      ...stored,
      containment: { ...stored.containment, setAt: at(-10) },
    });
    expect(await setSafetyDecision({ status: 'POSSIBLE_REPORTABLE' }, '20001', 'admin', h.deps)).toEqual({ ok: true });

    const full = investigationView(await panelView('20008', 'admin', h.deps));
    expect(full.containment).toMatchObject({ status: 'QUARANTINE', newReports: 5, canSet: true });
    expect(full.safety).toMatchObject({
      status: 'POSSIBLE_REPORTABLE',
      canSet: true,
      daysAfterFirstReport: 19,
    });

    const viewer = investigationView(await panelView('20008', 'viewer', h.deps));
    expect(viewer.containment.canSet).toBe(false);
    expect(viewer.safety?.canSet).toBe(false);
    expect(viewer.containment.newReports).toBe(5);

    h.hidden.add('20005');
    const partial = await panelView('20008', 'viewer', h.deps);
    if (!partial.partial) throw new Error('expected a partial view');
    expect(partial.containment).toMatchObject({ status: 'QUARANTINE', newReports: 5 });
    expect(partial.containment && 'canSet' in partial.containment).toBe(false);
  });
});

describe('warranty and no trouble found', () => {
  it('keeps an out-of-warranty unit in the signal and explains it as out of warranty', async () => {
    const h = harness();
    for (const issueId of ['20001', '20006']) {
      const record = await h.deps.getTicket(issueId);
      if (!record) throw new Error(`missing ${issueId}`);
      await h.putTicket({
        ...record,
        ticket: {
          ...record.ticket,
          attributes: { ...record.ticket.attributes, inWarranty: false },
        },
      });
    }
    const explained = await explainUnits({
      issueId: '20001',
      issueKey: 'RMA-1',
      accountId: 'admin',
      serial: S('00412'),
    }, h.deps);
    expect(explained.ok).toBe(true);
    if (!explained.ok) return;
    expect(explained.units[0]?.explanation.rules).toContain('out of warranty');
    expect(explained.units[0]?.explanation.state).toBe('not covered');

    const row = fullLot((await lotStatus({ lotId: LOT_ID }, h.deps)).lots, LOT_ID);
    expect(row.unitsCounted).toBe(5);
    expect(row.counts).toMatchObject({ eligible: 2, notCovered: 1 });
  });

  it('keeps no trouble found on the unit and drops it from applied money only', async () => {
    const h = harness();
    await recomputeNow(h.deps);
    const proposalId = (await h.lot()).latestProposalId;
    if (!proposalId) throw new Error('missing proposal');
    const approved = await approve({ proposalId }, 'admin', h.deps);
    expect(approved.ok).toBe(true);
    expect(fullLot((await lotStatus({ lotId: LOT_ID }, h.deps)).lots, LOT_ID).money).toMatchObject({
      applied: '$3,330',
      realisedEstimate: '$0',
    });

    expect(await recordOutcome({ serial: S('00412'), outcome: 'NO_TROUBLE_FOUND' }, '20001', 'admin', h.deps)).toEqual({
      ok: true,
    });
    expect(await recordOutcome({ serial: S('00415'), outcome: 'REPAIRED_WITH_KIT' }, '20002', 'admin', h.deps)).toEqual({
      ok: true,
    });

    const explained = await explainUnits({
      issueId: '20001',
      issueKey: 'RMA-1',
      accountId: 'admin',
    }, h.deps);
    expect(explained.ok).toBe(true);
    if (!explained.ok) return;
    const cleared = explained.units.find((unit) => unit.explanation.serial === S('00412'));
    expect(cleared?.outcome).toBe('no trouble found');

    expect(fullLot((await lotStatus({ lotId: LOT_ID }, h.deps)).lots, LOT_ID).money).toEqual({
      proposed: '$0',
      applied: '$2,220',
      underReview: '$0',
      realisedEstimate: '$1,110',
    });

    const view = investigationView(await panelView('20001', 'admin', h.deps));
    expect(view.signal.n).toBe(5);
    const unit = view.units.find((item) => item.serial === S('00412'));
    expect(unit?.outcome).toBe('NO_TROUBLE_FOUND');
    expect(view.money.appliedCents).toBe(222_000);
    expect(view.money.confirmedCents).toBe(111_000);
  });
});
