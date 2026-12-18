import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { draftEvidenceRequest, type EvidenceWording } from '../src/application/agent';
import { setContainment, setSafetyDecision } from '../src/application/containment';
import type { AppDeps } from '../src/application/deps';
import { recompute, type Snapshot } from '../src/application/recompute';
import {
  actionSentence,
  actorLabel,
  draftPanelMessage,
  firstEvidenceKey,
  formatMoney,
  panelView,
  planHeadline,
  policyIsOverdue,
  type PanelView,
} from '../src/application/viewer';
import { harness } from './harness';

const failEvidence: EvidenceWording = {
  evidenceRequestWording: async () => ({ ok: false, error: 'down' }),
};

const money = {
  proposedCents: 222_000,
  appliedCents: 111_000,
  underReviewCents: 0,
  confirmedCents: 0,
};

async function recomputeNow(deps: AppDeps): Promise<Snapshot> {
  const nowMs = deps.nowMs();
  return recompute(deps, { nowMs, runAutomatic: true, deadlineMs: nowMs + 50_000 });
}

function investigationView(view: PanelView) {
  if (view.partial || view.state !== 'INVESTIGATION') throw new Error('expected a full investigation view');
  return view;
}

describe('panel headline', () => {
  it('uses the proposed estimate while a plan is waiting or still posting', () => {
    expect(planHeadline('PENDING', money)).toEqual({
      text: 'Awaiting approval, proposed estimate $2,220.',
      estimate: 'proposed',
    });
    expect(planHeadline('APPROVED_IN_PROGRESS', money)).toEqual({
      text: 'Approved and execution is in progress, proposed estimate $2,220.',
      estimate: 'proposed',
    });
    expect(planHeadline('APPROVED_IN_PROGRESS', { ...money, proposedCents: 0 })).toEqual({
      text: 'Approved and execution is in progress, applied estimate $1,110.',
      estimate: 'applied',
    });
  });

  it('uses the under review estimate when a waiting plan only withdraws guidance', () => {
    const withdrawing = { ...money, proposedCents: 0, underReviewCents: 111_000 };
    expect(planHeadline('PENDING', withdrawing)).toEqual({
      text: 'Awaiting approval, under review estimate $1,110.',
      estimate: 'underReview',
    });
  });

  it('uses under review, then realised, then applied once nothing is left to route', () => {
    expect(planHeadline('NONE', { ...money, underReviewCents: 50_000, confirmedCents: 10_000 })).toEqual({
      text: 'Nothing waiting for approval, under review estimate $500.',
      estimate: 'underReview',
    });
    expect(planHeadline('NONE', { ...money, proposedCents: 0, confirmedCents: 111_050 })).toEqual({
      text: 'Nothing waiting for approval, realised estimate $1,110.50.',
      estimate: 'realised',
    });
    expect(planHeadline('NONE', { ...money, proposedCents: 0 })).toEqual({
      text: 'Nothing waiting for approval, applied estimate $1,110.',
      estimate: 'applied',
    });
    expect(formatMoney(-50)).toBe('-$0.50');
  });
});

describe('plan action sentences', () => {
  it('names the request and never a raw action kind', () => {
    expect(actionSentence({
      kind: 'ROUTE_UNIT',
      serial: 'VH3-1',
      targetTicketKey: 'RMA-21',
      visibility: 'INTERNAL',
    })).toBe('Post a routing note on RMA-21 (internal)');
    expect(actionSentence({
      kind: 'WITHDRAW_GUIDANCE',
      serial: 'VH3-1',
      targetTicketKey: 'RMA-22',
      visibility: 'INTERNAL',
    })).toBe('Withdraw the routing note on RMA-22');
    expect(actionSentence({
      kind: 'CREATE_REVIEW_TASK',
      serial: 'VH3-1',
      targetTicketKey: null,
      visibility: 'RESTRICTED_PROJECT',
    })).toBe('Open a review task for VH3-1 (restricted project)');
    expect(actionSentence({
      kind: 'ROUTE_UNIT',
      serial: null,
      targetTicketKey: null,
      visibility: 'INTERNAL',
    })).toBe('Post a routing note for the unit (internal)');
    const kinds = [
      'CREATE_INVESTIGATION',
      'CREATE_SAFETY_REVIEW',
      'LINK_SAFETY_REVIEW',
      'LINK_REQUEST',
      'CHASE_EVIDENCE',
      'NOTIFY_APPROVER',
    ] as const;
    for (const kind of kinds) {
      const sentence = actionSentence({ kind, serial: null, targetTicketKey: null, visibility: 'INTERNAL' });
      expect(sentence).not.toContain(kind);
      expect(sentence).not.toContain('[BS:');
    }
  });
});

describe('policy review and confirm key', () => {
  const now = '2026-12-17T12:00:00.000Z';

  it('treats a review date at or before now as overdue', () => {
    expect(policyIsOverdue(now, now)).toBe(true);
    expect(policyIsOverdue('2026-12-17T11:59:59.000Z', now)).toBe(true);
    expect(policyIsOverdue('2026-12-17T12:00:00.001Z', now)).toBe(false);
    expect(policyIsOverdue(undefined, now)).toBe(false);
    expect(policyIsOverdue('not-a-date', now)).toBe(false);
  });

  it('opens confirm on the first missing evidence key', () => {
    expect(firstEvidenceKey(['FAULT_CODE', 'INSTALLER_CERTIFIED'])).toBe('FAULT_CODE');
    expect(firstEvidenceKey([])).toBe('INSTALLER_CERTIFIED');
  });
});

describe('who set a hold or safety decision', () => {
  const roles = {
    approverAccountId: 'acct-approver',
    investigationOwnerAccountId: 'acct-owner',
    safetyReviewerAccountId: 'acct-safety',
  };

  it('names the role and never the account id', () => {
    expect(actorLabel(roles, 'acct-owner')).toBe('investigation owner');
    expect(actorLabel({
      approverAccountId: 'same',
      investigationOwnerAccountId: 'same',
      safetyReviewerAccountId: 'same',
    }, 'same')).toBe('approver, investigation owner, and safety reviewer');
    expect(actorLabel(roles, 'acct-approver')).toBe('approver');
    expect(actorLabel({ ...roles, safetyReviewerAccountId: 'acct-approver' }, 'acct-approver')).toBe('approver and safety reviewer');
    expect(actorLabel(roles, 'stranger')).toBe('');
    expect(actorLabel(undefined, 'acct-owner')).toBe('');
  });
});

describe('evidence draft notice', () => {
  it('says the draft was posted once, then that it was already posted', async () => {
    const h = harness();
    await recomputeNow(h.deps);
    const first = await draftEvidenceRequest({
      issueId: '20004',
      issueKey: 'RMA-4',
      accountId: 'agent',
    }, h.deps, failEvidence);
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(draftPanelMessage(first.existing)).toBe('Draft posted as an internal comment.');
    const second = await draftEvidenceRequest({
      issueId: '20004',
      issueKey: 'RMA-4',
      accountId: 'agent',
    }, h.deps, failEvidence);
    expect(second).toEqual({ ok: true, existing: true, commentId: first.ok ? first.commentId : '' });
    expect(draftPanelMessage(true)).toBe('Draft already posted');
    expect(h.comments.filter((comment) => comment.issueId === '20004')).toHaveLength(1);
  });
});

describe('investigation panel view', () => {
  it('sends one headline, action sentences, the review date, and the confirm key', async () => {
    const h = harness();
    const view = investigationView(await panelView('20001', 'admin', h.deps));
    expect(view.headline).toBe(planHeadline(view.proposal.status, view.money).text);
    expect(view.headlineEstimate).toBe('proposed');
    expect(view.policyOverdue).toBe(false);
    expect(view.reviewDueAt.length).toBeGreaterThan(0);
    expect(view.plan.remedy.length).toBeGreaterThan(0);
    for (const action of view.plan.remedy) {
      expect(action.sentence).toBe(actionSentence(action));
      expect(action.sentence).not.toMatch(/ROUTE_UNIT|WITHDRAW_GUIDANCE|CREATE_|\[BS:/);
    }
    expect(view.plan.remedy.some((action) => /^Post a routing note on RMA-\d+ \(internal\)$/.test(action.sentence))).toBe(true);
    const needing = view.units.find((unit) => unit.missingKeys.length > 0);
    expect(needing?.confirmKey).toBe(needing?.missingKeys[0]);
    for (const unit of view.units) expect(unit.confirmKey).toBe(firstEvidenceKey(unit.missingKeys));
  });

  it('marks the policy overdue once the review date has passed', async () => {
    const h = harness();
    const current = await h.deps.getActivePolicy('relay-module');
    if (!current) throw new Error('missing policy');
    const reviewDueAt = new Date(h.deps.nowMs() - 1000).toISOString();
    await h.demo.putPolicy({ ...current, reviewDueAt });
    const view = investigationView(await panelView('20001', 'admin', h.deps));
    expect(view.policyOverdue).toBe(true);
    expect(view.reviewDueAt).toBe(reviewDueAt);
    expect(view.units.some((unit) => unit.reasonCodes.includes('POLICY_REVIEW_DUE'))).toBe(true);
  });

  it('shows who set the hold and the safety decision without an account id', async () => {
    const h = harness();
    await recomputeNow(h.deps);
    const current = await h.deps.getActivePolicy('relay-module');
    if (!current) throw new Error('missing policy');
    await h.demo.putPolicy({
      ...current,
      approverAccountId: 'acct-approver',
      investigationOwnerAccountId: 'acct-owner',
      safetyReviewerAccountId: 'acct-safety',
    });
    const names: Record<string, string> = { 'acct-owner': 'Olu Owner', 'acct-safety': 'Sam Safety' };
    h.deps.displayName = async (id: string) => names[id] ?? '';
    expect(await setContainment({ status: 'QUARANTINE', note: 'Hold the lot', ranges: [{ lotId: 'B26-09' }] }, '20001', 'acct-owner', h.deps)).toEqual({
      ok: true,
    });
    expect(await setSafetyDecision({ status: 'NOT_SAFETY' }, '20001', 'acct-safety', h.deps)).toEqual({ ok: true });

    const view = investigationView(await panelView('20001', 'acct-owner', h.deps));
    expect(view.containment.setByLabel).toBe('Olu Owner');
    expect(view.containment.canSet).toBe(true);
    expect(view.safety?.setByLabel).toBe('Sam Safety');
    expect(view.safety?.canSet).toBe(false);
    expect(JSON.stringify(view.containment)).not.toContain('acct-owner');
    expect(JSON.stringify(view.safety)).not.toContain('acct-safety');

    // Someone who cannot open the safety assessment does not see its decision.
    const snapshot = await recomputeNow(h.deps);
    const safetyIssue = [...snapshot.investigations.values()].map((item) => item.investigation.safetyIssueId).find(Boolean);
    expect(safetyIssue).toBeDefined();
    if (safetyIssue) {
      h.hidden.add(safetyIssue);
      expect(investigationView(await panelView('20001', 'acct-owner', h.deps)).safety).toBeUndefined();
      h.hidden.delete(safetyIssue);
    }

    const stranger = investigationView(await panelView('20001', 'viewer', h.deps));
    expect(stranger.containment.canSet).toBe(false);
    expect(stranger.safety?.canSet).toBe(false);

    h.hidden.add('20005');
    const partial = await panelView('20008', 'viewer', h.deps);
    if (!partial.partial) throw new Error('expected a partial view');
    expect(partial.containment?.setByLabel).toBe('Olu Owner');
    expect(partial.containment && 'canSet' in partial.containment).toBe(false);
    expect(JSON.stringify(partial.containment)).not.toContain('acct-owner');

    // Without a stored name the role is shown.
    h.hidden.delete('20005');
    h.deps.displayName = async () => { throw new Error('down'); };
    expect(await setContainment({ status: 'INSPECT_BEFORE_USE', ranges: [{ lotId: 'B26-09' }] }, '20001', 'acct-owner', h.deps)).toEqual({ ok: true });
    expect(investigationView(await panelView('20001', 'acct-owner', h.deps)).containment.setByLabel).toBe('the investigation owner');
  });
});

describe('screen polish', () => {
  const panel = readFileSync(new URL('../src/frontend/panel.jsx', import.meta.url), 'utf8');
  const setup = readFileSync(new URL('../src/frontend/setup.jsx', import.meta.url), 'utf8');
  const lots = readFileSync(new URL('../src/frontend/lots.jsx', import.meta.url), 'utf8');

  function sliceBetween(source: string, start: string, end: string) {
    const from = source.indexOf(start);
    const to = source.indexOf(end, from + start.length);
    expect(from).toBeGreaterThanOrEqual(0);
    expect(to).toBeGreaterThan(from);
    return source.slice(from, to);
  }

  it('uses the same lozenge mapping on the panel and the lots page', () => {
    for (const source of [panel, lots]) {
      const signal = sliceBetween(source, 'function signalAppearance', 'function signalLabel');
      expect(signal).toContain("if (status === 'SUSPECTED') return 'moved'");
      expect(signal).toContain("if (status === 'NORMAL') return 'success'");
      expect(signal).toContain("return 'default'");
      expect(signal).not.toContain('removed');
      expect(source).toContain("if (status === 'INSUFFICIENT_DATA') return 'Insufficient data'");
    }
    const units = sliceBetween(panel, 'function unitAppearance', 'function stateLabel');
    expect(units).toContain("if (state === 'ELIGIBLE') return 'success'");
    expect(units).toContain("if (state === 'NEEDS_EVIDENCE') return 'inprogress'");
    expect(units).toContain("return 'default'");
    expect(units).not.toContain("'removed'");
    expect(units).not.toContain("'moved'");
    const evidence = sliceBetween(panel, 'function evidenceAppearance', 'function evidenceStatusLabel');
    expect(evidence).toContain("if (status === 'CONFLICT') return 'removed'");
    expect(evidence).toContain("if (status === 'CONFIRMED') return 'success'");
    expect(evidence).toContain("if (status === 'UNCONFIRMED') return 'inprogress'");
    expect(evidence).toContain("return 'default'");
  });

  it('keeps one spacing scale, a loading line, and tables that wrap at panel width', () => {
    for (const source of [panel, setup, lots]) {
      expect(source).toContain('space="space.300"');
      expect(source).toContain('space="space.100"');
      expect(source).toContain('<Spinner');
      expect(source).toContain('label="Loading…"');
      expect(source).toContain('>Loading…</Text>');
    }
    expect(lots).toContain('colSpan: 6');
    expect(lots).toContain("content: 'Estimates'");
    expect(lots).toContain('Proposed ');
    expect(lots).toContain('isFixedSize');
    expect(panel).not.toContain('DynamicTable');
    expect(panel).toContain('Shared part batch');
    expect(panel).toContain('Investigation ${link.key}');
    expect(lots).toContain('Shared part batches');
    expect(lots).toContain('not suspicious alone');
    expect(lots).toContain('Suspected signal, not a confirmed defect.');
    expect(panel).toContain('Needs attention');
    expect(panel).toContain('Show all ');
    expect(panel).toContain('Save outcome for ');
    expect(panel).toContain('Record outcome');
    expect(panel).toContain('Lot ${signal.lotId} · ${signal.product}');
    expect(panel).not.toContain('<Heading as="h1" size="medium">BatchShield</Heading>');
    expect(lots).not.toContain('<Heading as="h1" size="medium">Lots</Heading>');
    const investigation = sliceBetween(panel, 'function Investigation', 'function fieldError');
    const markers = [
      'title="Signal"',
      '<PlanSection',
      'title="Units"',
      '<ContainmentSection',
      '<SafetySection',
      'title="Supplier and policy"',
    ];
    let at = -1;
    for (const marker of markers) {
      const next = investigation.indexOf(marker);
      expect(next).toBeGreaterThan(at);
      at = next;
    }
    expect(panel).toContain("includes('Nothing waiting for approval')");
  });

  it('reads setup as a numbered checklist and confirms demo cleanup', () => {
    expect(setup).toContain('number="1"');
    expect(setup).toContain('title="Provision"');
    expect(setup).toContain('number="2"');
    expect(setup).toContain('title="Readiness"');
    expect(setup).toContain('number="3"');
    expect(setup).toContain('title="Demo"');
    expect(setup).toContain('number="4"');
    expect(setup).toContain('title="Lots and policy"');
    expect(setup).toContain('appearance="danger"');
    expect(setup).toContain('Clean up the demo run?');
    expect(setup).toContain('<Modal');
    expect(setup).toContain('Clean up demo run');
    expect(setup).toContain('showStateBody ? <Code>');
    expect(setup).toContain("if (clean === 'no account id') return 'Sign in again, then start the demo run.'");
    expect(setup).toContain('Loading lots and the policy');
    expect(setup).not.toContain('setDemoStatus(step)');
  });
});
