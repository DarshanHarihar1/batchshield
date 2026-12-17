import { describe, expect, it } from 'vitest';
import {
  actionDigestOf,
  actionIds,
  applyResult,
  buildBriefFacts,
  checkApproval,
  decideUnit,
  hashId,
  makeApproval,
  makeProposal,
  openInvestigation,
  planInvestigation,
  routeBody,
  templateBrief,
  type Investigation,
  type LedgerEntry,
  type PlannedAction,
  type PlanResult,
  type Policy,
  type Unit,
} from '../src/index';
import { CONFIRMATIONS, INSTALL, LOTS, RAWS, S, T, policy, run } from './fixture';

const LOT = LOTS[0]!;

const planFor = (
  inv: Investigation,
  ledger: LedgerEntry[],
  raws = RAWS,
  extra = CONFIRMATIONS,
  activePolicy: Policy | null = policy,
  unitsOverride?: readonly Unit[],
): PlanResult => {
  const ran = run(raws, extra);
  const units = unitsOverride ?? ran.units;
  const decisions = units.map(unit =>
    decideUnit(unit, unit.lot.status === 'RESOLVED' && unit.lot.lotId === LOT.lotId ? LOT : undefined, activePolicy ?? undefined, T),
  );
  return planInvestigation({
    investigation: inv,
    lot: LOT,
    ...(activePolicy ? { policy: activePolicy } : {}),
    signal: ran.signal,
    units,
    decisions,
    ledger,
  });
};

const entry = (action: PlannedAction, status: LedgerEntry['status'], digest = action.actionDigest): LedgerEntry => ({
  actionId: action.actionId,
  investigationId: action.investigationId,
  kind: action.kind,
  actionDigest: digest,
  status,
  actor: action.executionAs,
  targetIssueId: action.targetIssueId,
  attempts: 1,
  updatedAt: T,
});

const applyAll = (inv: Investigation, actions: PlannedAction[], ledger: LedgerEntry[]): Investigation => {
  let next = inv;
  for (const action of actions) {
    const id = `art-${ledger.length + 1}`;
    const key = action.kind.startsWith('CREATE') ? `BSI-${ledger.length + 1}` : undefined;
    ledger.push({ ...entry(action, 'APPLIED'), artifactId: id, ...(key ? { artifactKey: key } : {}) });
    next = applyResult(next, action, { id, ...(key ? { key } : {}) }, T);
  }
  return next;
};

describe('action digests', () => {
  const creation = {
    actionId: 'x',
    kind: 'CREATE_SAFETY_REVIEW' as const,
    investigationId: 'inv',
    summary: 'Safety',
    body: 'first body',
    visibility: 'RESTRICTED_PROJECT' as const,
    executionAs: 'APP' as const,
    approvalRequired: false,
    dependsOn: [] as string[],
  };

  it('ignores creation body and summary', () => {
    expect(actionDigestOf(creation)).toBe(actionDigestOf({ ...creation, body: 'rewritten', summary: 'other' }));
    expect(actionDigestOf(creation)).not.toBe(actionDigestOf({ ...creation, visibility: 'INTERNAL' }));
  });

  it('binds remedy text, target and visibility', () => {
    const remedy = {
      actionId: 'y',
      kind: 'ROUTE_UNIT' as const,
      investigationId: 'inv',
      summary: 'note',
      body: 'routing note',
      targetIssueId: '20001',
      visibility: 'INTERNAL' as const,
      executionAs: 'USER' as const,
      approvalRequired: true,
      dependsOn: [] as string[],
      policyRevision: '2.1',
    };
    expect(actionDigestOf(remedy)).not.toBe(actionDigestOf({ ...remedy, body: 'edited' }));
    expect(actionDigestOf(remedy)).not.toBe(actionDigestOf({ ...remedy, targetIssueId: '20002' }));
    expect(actionDigestOf(remedy)).not.toBe(actionDigestOf({ ...remedy, visibility: 'RESTRICTED_PROJECT' }));
  });
});

describe('planInvestigation edges', () => {
  const seed = run(RAWS, CONFIRMATIONS);
  const opened = () => openInvestigation(INSTALL, LOT, seed.signal, T);

  it('emits links without a policy, and no safety review or routes', () => {
    const planned = planFor(opened(), [], RAWS, CONFIRMATIONS, null);
    expect(planned.automatic.map(action => action.kind)).toContain('CREATE_INVESTIGATION');
    expect(planned.automatic.some(action => action.kind === 'LINK_REQUEST')).toBe(true);
    expect(planned.automatic.some(action => action.kind === 'CREATE_SAFETY_REVIEW' || action.kind === 'LINK_SAFETY_REVIEW')).toBe(
      false,
    );
    expect(planned.remedy).toEqual([]);
  });

  it('skips the safety review when the policy is not safety-relevant', () => {
    const quiet: Policy = { ...policy, safetyRelevant: false };
    const planned = planFor(opened(), [], RAWS, CONFIRMATIONS, quiet);
    expect(planned.automatic.some(action => action.kind === 'CREATE_SAFETY_REVIEW' || action.kind === 'LINK_SAFETY_REVIEW')).toBe(
      false,
    );
    expect(planned.automatic.some(action => action.kind === 'LINK_REQUEST')).toBe(true);
    expect(planned.remedy.some(action => action.kind === 'ROUTE_UNIT')).toBe(true);
  });

  it('re-emits a FAILED ledger entry', () => {
    const inv = opened();
    const first = planFor(inv, []);
    const failed = first.remedy[0];
    if (!failed) throw new Error('expected a route');
    const again = planFor(inv, [entry(failed, 'FAILED')]);
    expect(again.remedy.map(action => action.actionId)).toContain(failed.actionId);
  });

  it('puts a unit that left the lot under review', () => {
    const inv0 = opened();
    const ledger: LedgerEntry[] = [];
    const first = planFor(inv0, ledger);
    const inv = applyAll(inv0, [...first.automatic, ...first.remedy], ledger);
    const gone = seed.bySerial(S('00415'));
    const units = seed.units.map(unit =>
      unit.unitId === gone.unitId ? { ...unit, lot: { status: 'UNKNOWN' as const, reason: 'left the lot' } } : unit,
    );
    const planned = planFor(inv, ledger, RAWS, CONFIRMATIONS, policy, units);
    expect(planned.guidance[gone.unitId]).toBe('UNDER_REVIEW');
    const withdrawal = planned.remedy.find(action => action.kind === 'WITHDRAW_GUIDANCE' && action.unitId === gone.unitId);
    expect(withdrawal?.body).toContain('the unit left the investigation');
  });

  it('reviews a policy revision change, then routes the new revision', () => {
    const inv0 = opened();
    const ledger: LedgerEntry[] = [];
    const first = planFor(inv0, ledger);
    let inv = applyAll(inv0, [...first.automatic, ...first.remedy], ledger);
    const revised: Policy = { ...policy, revision: '2.2' };
    const review = planFor(inv, ledger, RAWS, CONFIRMATIONS, revised);
    const routedIds = Object.keys(inv.guidance);
    expect(routedIds.length).toBeGreaterThan(0);
    for (const unitId of routedIds) expect(review.guidance[unitId]).toBe('UNDER_REVIEW');
    expect(review.remedy.some(action => action.kind === 'ROUTE_UNIT')).toBe(false);
    expect(review.remedy.map(action => action.kind)).toEqual(
      routedIds.flatMap(() => ['WITHDRAW_GUIDANCE', 'CREATE_REVIEW_TASK']),
    );
    expect(review.remedy.find(action => action.kind === 'WITHDRAW_GUIDANCE')?.body).toContain('policy revision changed');

    inv = applyAll(inv, review.remedy, ledger);
    const next = planFor(inv, ledger, RAWS, CONFIRMATIONS, revised);
    expect(next.remedy.map(action => action.kind)).toEqual(routedIds.map(() => 'ROUTE_UNIT'));
    for (const action of next.remedy) {
      expect(action.policyRevision).toBe('2.2');
      expect(action.routingCycle).toBe(1);
      expect(action.actionId).toBe(actionIds.route(inv.investigationId, action.unitId!, '2.2', 1));
    }
  });
});

describe('applyResult', () => {
  it('returns a new investigation and does not mutate the input', () => {
    const seed = run(RAWS, CONFIRMATIONS);
    const inv = openInvestigation(INSTALL, LOT, seed.signal, T);
    const planned = planFor(inv, []);
    const create = planned.automatic[0];
    const route = planned.remedy[0];
    if (!create || !route?.unitId) throw new Error('expected investigation and route actions');

    const before = structuredClone(inv);
    const opened = applyResult(inv, create, { id: 'iss-1', key: 'BSI-1' }, T);
    expect(inv).toEqual(before);
    expect(opened).not.toBe(inv);
    expect(opened.investigationIssueId).toBe('iss-1');
    expect(opened.investigationIssueKey).toBe('BSI-1');

    const routed = applyResult(opened, route, { id: 'comment-1' }, T);
    expect(opened.guidance).toEqual({});
    expect(routed.guidance[route.unitId]?.state).toBe('ACTIVE');
    routed.guidance[route.unitId]!.state = 'WITHDRAWN';
    expect(opened.guidance).toEqual({});

    const fresh = applyResult(opened, route, { id: 'comment-1' }, T);
    const revised: Policy = { ...policy, revision: '2.2' };
    const withdraw = planFor(fresh, [entry(route, 'APPLIED')], RAWS, CONFIRMATIONS, revised).remedy.find(
      action => action.unitId === route.unitId && action.kind === 'WITHDRAW_GUIDANCE',
    );
    if (!withdraw) throw new Error('expected a withdrawal');
    const withdrawn = applyResult(fresh, withdraw, { id: 'comment-2' }, T);
    expect(fresh.guidance[route.unitId]?.state).toBe('ACTIVE');
    expect(withdrawn.guidance[route.unitId]?.state).toBe('WITHDRAWN');
    expect(withdrawn.guidanceHistory).toEqual([]);

    const again = applyResult(withdrawn, route, { id: 'comment-3' }, T);
    expect(withdrawn.guidanceHistory).toEqual([]);
    expect(withdrawn.guidance[route.unitId]?.state).toBe('WITHDRAWN');
    expect(again.guidanceHistory).toHaveLength(1);
    expect(again.guidance[route.unitId]?.state).toBe('ACTIVE');
  });
});

describe('proposals and wording', () => {
  const seed = run(RAWS, CONFIRMATIONS);

  it('refuses a proposal with an empty remedy', () => {
    const inv = openInvestigation(INSTALL, LOT, seed.signal, T);
    const planned = planFor(inv, []);
    expect(() => makeProposal(inv.investigationId, { ...planned, remedy: [] }, T)).toThrow();
  });

  it('formats route money with a thousands separator', () => {
    const unit = seed.bySerial(S('00412'));
    const decision = decideUnit(unit, LOT, policy, T);
    const text = routeBody('route-1', unit, LOT, policy, decision);
    expect(text).toContain('$1,110');
    expect(text).toContain('[BS:route-1]');
    expect(text).toContain('KIT-RLY-26');
  });

  it('prints n/a for a brief with no expected count', () => {
    const decisions = seed.units.map(unit => decideUnit(unit, LOT, policy, T));
    const facts = buildBriefFacts(LOT, { ...seed.signal, expectedCount: null, multiplier: null }, seed.units, decisions);
    const text = templateBrief('brief-1', facts);
    expect(text).toContain('n/a× expected (expected n/a in');
    expect(text).toContain('[BS:brief-1]');
    expect(text).toContain('not a confirmed defect');
  });

  it('records an approval id from the proposal and account', () => {
    const inv = openInvestigation(INSTALL, LOT, seed.signal, T);
    const planned = planFor(inv, []);
    const proposal = makeProposal(inv.investigationId, planned, T);
    const approval = makeApproval(proposal, 'admin', T);
    expect(approval.approvalId).toBe(hashId('approval', proposal.proposalId, 'admin'));
    expect(approval.proposalId).toBe(proposal.proposalId);
    expect(
      checkApproval({
        proposal,
        latestProposalId: proposal.proposalId,
        existingApproval: approval,
        plan: planned,
        accountId: 'admin',
        policy,
        fullView: true,
        now: T,
      }),
    ).toEqual({ ok: false, reason: 'ALREADY_APPROVED' });
  });
});
