import { describe, expect, it } from 'vitest';
import {
  actionDigestOf,
  actionIds,
  applyResult,
  buildBriefFacts,
  checkApproval,
  decideUnit,
  diffProposals,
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
  type Proposal,
  type Unit,
} from '../../src/core/index';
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

  it('excludes units built at or after the cut-in and withdraws their guidance', () => {
    const inv0 = opened();
    const ledger: LedgerEntry[] = [];
    const first = planFor(inv0, ledger);
    const routes = first.remedy.filter(action => action.kind === 'ROUTE_UNIT');
    expect(new Set(routes.map(action => action.serial))).toEqual(new Set([S('00412'), S('00415'), S('00417')]));
    const inv = applyAll(inv0, routes, ledger);
    inv.cutIn = { fromSerial: S('00417'), setBy: 'admin', setAt: T };
    const again = planFor(inv, ledger);
    const escape = seed.bySerial(S('00417'));
    expect(again.guidance[escape.unitId]).toBe('UNDER_REVIEW');
    expect(again.underReview.find(row => row.unitId === escape.unitId)?.reasonCodes).toEqual(['BUILT_AFTER_FIX']);
    const withdraw = again.remedy.find(action => action.kind === 'WITHDRAW_GUIDANCE' && action.unitId === escape.unitId);
    expect(withdraw?.body).toContain('the unit was built after the fix');
    expect(again.remedy.some(action => action.kind === 'CREATE_REVIEW_TASK' && action.unitId === escape.unitId)).toBe(true);
    expect(again.remedy.some(action => action.kind === 'ROUTE_UNIT' && action.unitId === escape.unitId)).toBe(false);
    expect(seed.signal.n).toBe(5);
    const safety = again.automatic.find(action => action.kind === 'CREATE_SAFETY_REVIEW');
    expect(safety?.body).toContain(`${S('00417')} · excluded from kit routing`);
    const linked = again.automatic.filter(action => action.kind === 'LINK_REQUEST');
    expect(linked.some(action => action.targetIssueId === escape.canonicalIssueId)).toBe(true);
    expect(linked).toHaveLength(6);
  });

  it('names a shared part batch on the safety brief', () => {
    const ran = run(RAWS, CONFIRMATIONS);
    const decisions = ran.units.map(unit =>
      decideUnit(unit, unit.lot.status === 'RESOLVED' && unit.lot.lotId === LOT.lotId ? LOT : undefined, policy, T),
    );
    const planned = planInvestigation({
      investigation: opened(),
      lot: LOT,
      policy,
      signal: ran.signal,
      units: ran.units,
      decisions,
      ledger: [],
      sharedPart: { supplier: 'Northline Components', componentLot: 'NC-RLY-2609' },
    });
    const safety = planned.automatic.find(action => action.kind === 'CREATE_SAFETY_REVIEW');
    expect(safety?.body).toContain(
      'Shared part batch NC-RLY-2609 from Northline Components. Suspected signal, not a confirmed defect.',
    );
  });

  it('titles the safety issue as a safety assessment for the lot', () => {
    const planned = planFor(opened(), []);
    const safety = planned.automatic.find(action => action.kind === 'CREATE_SAFETY_REVIEW');
    expect(safety?.summary).toBe(`Safety assessment — lot ${LOT.lotId}`);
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

describe('diffProposals', () => {
  const route = (actionId: string, serial: string, digest: string): PlannedAction => ({
    actionId,
    kind: 'ROUTE_UNIT',
    investigationId: 'inv',
    serial,
    targetIssueId: `issue-${actionId}`,
    body: 'note',
    visibility: 'INTERNAL',
    executionAs: 'USER',
    approvalRequired: true,
    dependsOn: [],
    actionDigest: digest,
  });

  const proposal = (actions: PlannedAction[], cents: number): Proposal => ({
    proposalId: 'p',
    investigationId: 'inv',
    evidenceDigest: 'e',
    actionsDigest: 'a',
    actions,
    estimate: { proposedCents: cents, unitIds: [] },
    createdAt: T,
    expiresAt: T,
  });

  it('lists every action as added when there is no previous proposal', () => {
    const seed = run(RAWS, CONFIRMATIONS);
    const inv = openInvestigation(INSTALL, LOT, seed.signal, T);
    const next = makeProposal(inv.investigationId, planFor(inv, []), T);
    const diff = diffProposals(undefined, next);
    expect(diff.removed).toEqual([]);
    expect(diff.added.map(line => line.serial)).toEqual([S('00412'), S('00415'), S('00417')]);
    expect(diff.estimateDeltaCents).toBe(next.estimate.proposedCents);
    expect(diffProposals(next, next)).toEqual({ added: [], removed: [], estimateDeltaCents: 0 });
  });

  it('sorts by kind, serial, then action id, and treats a digest change as removed plus added', () => {
    const keep = route('r-keep', 'M', 'same');
    const prev = proposal([route('r-b', 'B', 'd1'), keep, route('r-a', 'A', 'old')], 800);
    const review: PlannedAction = {
      actionId: 'rev-1',
      kind: 'CREATE_REVIEW_TASK',
      investigationId: 'inv',
      body: 'review',
      summary: 'Review',
      visibility: 'RESTRICTED_PROJECT',
      executionAs: 'USER',
      approvalRequired: true,
      dependsOn: [],
      actionDigest: 'd-rev',
    };
    const next = proposal([route('r-c', 'C', 'd1'), review, route('r-a', 'A', 'new'), keep], 500);
    prev.actions.push({
      actionId: 'wd-1',
      kind: 'WITHDRAW_GUIDANCE',
      investigationId: 'inv',
      serial: 'A',
      targetIssueId: 'issue-wd',
      body: 'withdraw',
      visibility: 'INTERNAL',
      executionAs: 'USER',
      approvalRequired: true,
      dependsOn: [],
      actionDigest: 'd-wd',
    });
    const diff = diffProposals(prev, next);
    expect(diff.removed.map(line => line.actionId)).toEqual(['r-a', 'r-b', 'wd-1']);
    expect(diff.added.map(line => line.actionId)).toEqual(['rev-1', 'r-a', 'r-c']);
    expect(diff.added[0]).toEqual({ actionId: 'rev-1', kind: 'CREATE_REVIEW_TASK' });
    expect(diff.removed[0]).toEqual({ actionId: 'r-a', kind: 'ROUTE_UNIT', serial: 'A', targetIssueId: 'issue-r-a' });
    expect(diff.estimateDeltaCents).toBe(-300);
  });
});

describe('safety brief facts', () => {
  const seed = run(RAWS, CONFIRMATIONS);
  const decisions = seed.units.map(unit =>
    decideUnit(unit, unit.lot.status === 'RESOLVED' && unit.lot.lotId === LOT.lotId ? LOT : undefined, policy, T),
  );

  it('prints detection days, ship and serial range, each unit, and sibling lots', () => {
    const facts = buildBriefFacts(LOT, seed.signal, seed.units, decisions, policy, [
      { lotId: 'B26-01', n: 0, shippedUnits: 10, multiplier: null, status: 'INSUFFICIENT_DATA' },
      { lotId: 'B25-11', n: 1, shippedUnits: 250, multiplier: 0.8, status: 'NORMAL' },
    ]);
    expect(facts.daysToDetection).toBe(10);
    expect(facts.serialRange).toBe('VH3-B2609-*');
    expect(facts.siblings.map(sibling => sibling.lotId)).toEqual(['B25-11', 'B26-01']);
    expect(facts.units.map(unit => unit.serial)).toEqual(facts.unitsInScope.map(unit => unit.serial));
    const needs = facts.units.find(unit => unit.serial === S('00418'));
    expect(needs?.missing).toEqual(['INSTALLER_CERTIFIED']);
    expect(needs?.ticketKeys).toEqual(['RMA-4']);

    const text = templateBrief('brief-2', facts);
    expect(text.startsWith('BatchShield brief [BS:brief-2]\n')).toBe(true);
    expect(text).toContain('not a confirmed defect');
    expect(text).toContain('Detected 10 days after the first report.');
    expect(text).toContain(`Ship range: ${LOT.shipStart.slice(0, 10)} to ${LOT.shipEnd?.slice(0, 10)}`);
    expect(text).toContain('Serial range: VH3-B2609-*');
    expect(text).toContain('All 5 units remain in safety scope, including excluded units.');
    expect(text).toContain(`${S('00412')} · eligible for field repair · missing: none`);
    expect(text).toContain(`${S('00421')} · excluded from kit routing (stays in safety scope) · missing: none`);
    expect(text).toContain(`${S('00418')} · needs evidence · missing: installer certificate`);
    expect(text).toContain('Lot B25-11: 1 of 250 · 0.8× · normal');
    expect(text).toContain('Lot B26-01: 0 of 10 · n/a× · insufficient data');
    expect(text).toContain(`Policy: ${policy.sopTitle} (revision ${policy.revision})`);
    expect(text).not.toContain('EXCLUDED_BY_RULE');
    expect(text).not.toContain('INSUFFICIENT_DATA');
  });

  it('floors partial days and prefers a serial range over a prefix', () => {
    const partial = buildBriefFacts(
      { ...LOT, serialFrom: 'SN-0001', serialTo: 'SN-0100' },
      { ...seed.signal, firstReportAt: T, thresholdCrossedAt: new Date(Date.parse(T) + 1.5 * 86_400_000).toISOString() },
      seed.units,
      decisions,
      policy,
    );
    expect(partial.daysToDetection).toBe(1);
    expect(partial.serialRange).toBe('SN-0001\u2013SN-0100');
    const openEnded = { ...LOT, shipEnd: undefined, serialPrefix: undefined };
    const bare = buildBriefFacts(openEnded, { ...seed.signal, firstReportAt: undefined, thresholdCrossedAt: undefined }, seed.units, decisions);
    expect(bare.daysToDetection).toBeNull();
    expect(bare.shipEnd).toBeUndefined();
    expect(bare.serialRange).toBeUndefined();
    const ship = templateBrief('brief-3', bare).split('\n').find(line => line.startsWith('Ship range:'));
    expect(ship).toBe(`Ship range: ${openEnded.shipStart.slice(0, 10)}`);
    expect(templateBrief('brief-3', bare)).toContain('Days to detection: n/a.');
  });

  it('passes sibling lots into the safety-review brief without changing digests', () => {
    const inv = openInvestigation(INSTALL, LOT, seed.signal, T);
    const input = {
      investigation: inv,
      lot: LOT,
      policy,
      signal: seed.signal,
      units: seed.units,
      decisions,
      ledger: [],
    };
    const bare = planInvestigation(input);
    const withSiblings = planInvestigation({
      ...input,
      siblings: [{ lotId: 'B25-11', n: 1, shippedUnits: 250, multiplier: 0.8, status: 'NORMAL' }],
    });
    expect(withSiblings.evidenceDigest).toBe(bare.evidenceDigest);
    expect(withSiblings.actionsDigest).toBe(bare.actionsDigest);
    expect(withSiblings.automatic.map(action => action.actionDigest)).toEqual(bare.automatic.map(action => action.actionDigest));
    const safety = withSiblings.automatic.find(action => action.kind === 'CREATE_SAFETY_REVIEW');
    expect(safety?.body).toContain('Lot B25-11: 1 of 250 · 0.8× · normal');
    expect(safety?.body).toContain('Detected 10 days after the first report.');
    expect(safety?.body).toContain('not a confirmed defect');
  });
});
