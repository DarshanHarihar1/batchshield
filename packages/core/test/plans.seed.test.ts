// Reviewer-written acceptance test: PLAN.md §12 money sequence through the plan/proposal/approval core.
// Do not edit to make it pass.
import { describe, expect, it } from 'vitest';
import {
  applyResult,
  checkApproval,
  decideUnit,
  makeProposal,
  openInvestigation,
  planInvestigation,
  proposalIsCurrent,
  type EvidenceItem,
  type Investigation,
  type LedgerEntry,
  type PlannedAction,
  type PlanResult,
  type RawTicket,
} from '../src/index';
import { at, CONFIRMATIONS, INSTALL, LOTS, RAWS, S, T, allConfirmed, confirm, policy, raw, run } from './fixture';

const LOT = LOTS[0]!;

const plan = (inv: Investigation, ledger: LedgerEntry[], raws: RawTicket[], extra: EvidenceItem[]): PlanResult => {
  const r = run(raws, extra);
  const decisions = r.units.map((u) => decideUnit(u, u.lot.status === 'RESOLVED' && u.lot.lotId === LOT.lotId ? LOT : undefined, policy, T));
  return planInvestigation({ investigation: inv, lot: LOT, policy, signal: r.signal, units: r.units, decisions, ledger });
};

let art = 0;
/** Fake executor: every action succeeds, ledger APPLIED, investigation updated. */
const execute = (inv: Investigation, ledger: LedgerEntry[], actions: PlannedAction[]): Investigation => {
  for (const a of actions) {
    const id = `art-${++art}`;
    ledger.push({
      actionId: a.actionId,
      investigationId: a.investigationId,
      kind: a.kind,
      actionDigest: a.actionDigest,
      status: 'APPLIED',
      actor: a.executionAs,
      targetIssueId: a.targetIssueId,
      artifactId: id,
      artifactKey: a.kind.startsWith('CREATE') ? `BSI-${art}` : undefined,
      attempts: 1,
      updatedAt: T,
    });
    inv = applyResult(inv, a, { id, key: a.kind.startsWith('CREATE') ? `BSI-${art}` : undefined }, T);
  }
  return inv;
};

const kinds = (as: PlannedAction[]) => as.map((a) => a.kind);
const serialsOf = (as: PlannedAction[]) => as.map((a) => a.serial);
const prev415Damage = CONFIRMATIONS.find((c) => c.issueId === '20002' && c.key === 'PHYSICAL_DAMAGE')!;
const DAMAGE_415: EvidenceItem = { ...confirm(2, 'PHYSICAL_DAMAGE', true), supersedes: [prev415Damage.evidenceId] };
const CERT_418 = confirm(4, 'INSTALLER_CERTIFIED', true);
const RAW_430 = raw(9, 0, { cf_s: S('00430'), cf_b: 'B26-09', cf_f: { value: 'E-RLY-07' } });
const EV_430 = allConfirmed(9, S('00430'), true);

describe('plan sequence (PLAN §12 money)', () => {
  const seed = run(RAWS, CONFIRMATIONS);
  let inv = openInvestigation(INSTALL, LOT, seed.signal, T);
  const ledger: LedgerEntry[] = [];

  it('opens the investigation from the detecting signal (frozen detection facts)', () => {
    expect(inv.lotId).toBe('B26-09');
    expect(inv.episode).toBe(1);
    expect(inv.detection.n).toBe(5);
    expect(inv.detection.thresholdCrossedAt).toBe(at(-9));
    expect(inv.guidance).toEqual({});
    expect(() => openInvestigation(INSTALL, LOTS[1]!, seed.sibling, T)).toThrow();
  });

  const p0 = plan(inv, ledger, RAWS, CONFIRMATIONS);
  const prop0 = makeProposal(inv.investigationId, p0, T);

  it('seed: safety work is automatic; 3 routing notes proposed, $3,330', () => {
    expect(kinds(p0.automatic)).toEqual([
      'CREATE_INVESTIGATION',
      'CREATE_SAFETY_REVIEW',
      'LINK_SAFETY_REVIEW',
      ...Array(6).fill('LINK_REQUEST'), // 5 counted units, 6 requests (duplicate included)
    ]);
    for (const a of p0.automatic) {
      expect(a.executionAs).toBe('APP');
      expect(a.approvalRequired).toBe(false);
    }
    const safety = p0.automatic.find((a) => a.kind === 'CREATE_SAFETY_REVIEW')!;
    expect(safety.body).toContain(`[BS:${safety.actionId}]`);
    expect(safety.body).toContain(S('00421')); // excluded unit stays in safety scope
    expect(safety.body).toContain('not a confirmed defect');

    expect(kinds(p0.remedy)).toEqual(['ROUTE_UNIT', 'ROUTE_UNIT', 'ROUTE_UNIT']);
    expect(new Set(serialsOf(p0.remedy))).toEqual(new Set([S('00412'), S('00415'), S('00417')]));
    const r412 = p0.remedy.find((a) => a.serial === S('00412'))!;
    expect(r412.targetIssueId).toBe('20001'); // canonical RMA, not the duplicate
    expect(r412.executionAs).toBe('USER');
    expect(r412.approvalRequired).toBe(true);
    expect(r412.visibility).toBe('INTERNAL');
    expect(r412.routingCycle).toBe(0);
    expect(r412.estimateCents).toBe(111000);
    expect(r412.body).toContain(`[BS:${r412.actionId}]`);
    expect(r412.body).toContain('KIT-RLY-26');

    expect(p0.money).toMatchObject({ perUnitCents: 111000, proposedCents: 333000, appliedCents: 0, underReviewCents: 0, withdrawnCents: 0 });
    expect(prop0.estimate.proposedCents).toBe(333000);
  });

  it('safety review exists before any approval; re-plan is stable', () => {
    inv = execute(inv, ledger, p0.automatic);
    expect(inv.safetyIssueId).toBeDefined();
    expect(inv.investigationIssueId).toBeDefined();
    const again = plan(inv, ledger, RAWS, CONFIRMATIONS);
    expect(again.automatic).toEqual([]);
    expect(again.actionsDigest).toBe(p0.actionsDigest);
    expect(again.evidenceDigest).toBe(p0.evidenceDigest);
    expect(proposalIsCurrent(prop0, again, T)).toBe(true);
  });

  const extra1 = [...CONFIRMATIONS, CERT_418];
  let prop1 = prop0;

  it('confirming the 00418 certificate: 4 eligible, $4,440 proposed, old proposal stale', () => {
    const p = plan(inv, ledger, RAWS, extra1);
    expect(p.remedy).toHaveLength(4);
    expect(p.money.proposedCents).toBe(444000);
    expect(proposalIsCurrent(prop0, p, T)).toBe(false);
    expect(checkApproval({ proposal: prop0, latestProposalId: prop0.proposalId, plan: p, accountId: 'admin', policy, fullView: true, now: T })).toEqual({ ok: false, reason: 'STALE' });
    prop1 = makeProposal(inv.investigationId, p, T, prop0.proposalId);
    expect(prop1.supersedes).toBe(prop0.proposalId);
    expect(prop1.proposalId).not.toBe(prop0.proposalId);
    const base = { proposal: prop1, latestProposalId: prop1.proposalId, plan: p, policy, now: T };
    expect(checkApproval({ ...base, accountId: 'agent', fullView: true })).toEqual({ ok: false, reason: 'NOT_APPROVER' });
    expect(checkApproval({ ...base, accountId: 'admin', fullView: false })).toEqual({ ok: false, reason: 'PARTIAL_VIEW' });
    expect(checkApproval({ ...base, accountId: 'admin', fullView: true, now: at(8) })).toEqual({ ok: false, reason: 'EXPIRED' });
    expect(checkApproval({ ...base, proposal: prop0, accountId: 'admin', fullView: true })).toEqual({ ok: false, reason: 'SUPERSEDED' });
    expect(checkApproval({ ...base, proposal: undefined, accountId: 'admin', fullView: true })).toEqual({ ok: false, reason: 'NO_PROPOSAL' });
    expect(checkApproval({ ...base, accountId: 'admin', fullView: true })).toEqual({ ok: true });
  });

  it('approve + execute: 4 notes, $4,440 applied, $0 proposed; re-run adds nothing', () => {
    const p = plan(inv, ledger, RAWS, extra1);
    inv = execute(inv, ledger, p.remedy);
    const after = plan(inv, ledger, RAWS, extra1);
    expect(after.automatic).toEqual([]);
    expect(after.remedy).toEqual([]);
    expect(Object.values(after.guidance)).toEqual(['ACTIVE', 'ACTIVE', 'ACTIVE', 'ACTIVE']);
    expect(after.money).toMatchObject({ proposedCents: 0, appliedCents: 444000, underReviewCents: 0 });
  });

  const extra2 = [...extra1, DAMAGE_415];

  it('damage confirmed on 00415: under review at once, withdrawal + review task need approval', () => {
    const p = plan(inv, ledger, RAWS, extra2);
    const u415 = seed.bySerial(S('00415')).unitId;
    expect(p.guidance[u415]).toBe('UNDER_REVIEW');
    expect(p.underReview.map((u) => u.serial)).toEqual([S('00415')]);
    expect(kinds(p.remedy)).toEqual(['WITHDRAW_GUIDANCE', 'CREATE_REVIEW_TASK']);
    const w = p.remedy[0]!;
    expect(w.targetIssueId).toBe('20002');
    expect(w.withdrawsActionId).toBe(inv.guidance[u415]!.routeActionId);
    expect(w.approvalRequired).toBe(true);
    expect(w.body).toContain(`[BS:${w.actionId}]`);
    expect(p.money).toMatchObject({ proposedCents: 0, appliedCents: 333000, underReviewCents: 111000, withdrawnCents: 0 });
    expect(p.automatic).toEqual([]); // still counted, nothing new to link
  });

  it('withdrawal approved: $3,330 applied, $1,110 withdrawn (history); routing note kept in ledger', () => {
    const p = plan(inv, ledger, RAWS, extra2);
    inv = execute(inv, ledger, p.remedy);
    const after = plan(inv, ledger, RAWS, extra2);
    const u415 = seed.bySerial(S('00415')).unitId;
    expect(after.guidance[u415]).toBe('WITHDRAWN');
    expect(after.remedy).toEqual([]);
    expect(after.blocked).toEqual([]);
    expect(after.money).toMatchObject({ proposedCents: 0, appliedCents: 333000, underReviewCents: 0, withdrawnCents: 111000 });
    expect(ledger.find((e) => e.actionId === inv.guidance[u415]!.routeActionId)?.status).toBe('APPLIED');
  });

  const raws3 = [...RAWS, RAW_430];
  const extra3 = [...extra2, ...EV_430];

  it('new hand-typed RMA 00430: linked automatically, $3,330 applied + $1,110 proposed', () => {
    const p = plan(inv, ledger, raws3, extra3);
    expect(kinds(p.automatic)).toEqual(['LINK_REQUEST']);
    expect(p.automatic[0]!.targetIssueId).toBe('20009');
    expect(serialsOf(p.remedy)).toEqual([S('00430')]);
    expect(p.money).toMatchObject({ proposedCents: 111000, appliedCents: 333000 });
  });

  it('approve: $4,440 applied; re-run creates 0 new artifacts', () => {
    const p = plan(inv, ledger, raws3, extra3);
    inv = execute(inv, ledger, [...p.automatic, ...p.remedy]);
    const after = plan(inv, ledger, raws3, extra3);
    expect(after.automatic).toEqual([]);
    expect(after.remedy).toEqual([]);
    expect(after.money).toMatchObject({ proposedCents: 0, appliedCents: 444000, withdrawnCents: 111000 });
  });
});

describe('plan diff rules', () => {
  const seed = run(RAWS, CONFIRMATIONS);
  const fresh = () => openInvestigation(INSTALL, LOT, seed.signal, T);

  it('INTENT / UNCERTAIN actions are reconciled, never emitted again', () => {
    const inv = fresh();
    const p = plan(inv, [], RAWS, CONFIRMATIONS);
    const r = p.remedy[0]!;
    const s = p.automatic.find((a) => a.kind === 'CREATE_SAFETY_REVIEW')!;
    const entry = (a: PlannedAction, status: LedgerEntry['status']): LedgerEntry => ({
      actionId: a.actionId, investigationId: a.investigationId, kind: a.kind, actionDigest: a.actionDigest,
      status, actor: a.executionAs, attempts: 1, updatedAt: T,
    });
    const after = plan(inv, [entry(r, 'INTENT'), entry(s, 'UNCERTAIN')], RAWS, CONFIRMATIONS);
    expect(after.remedy.map((a) => a.actionId)).not.toContain(r.actionId);
    expect(after.automatic.map((a) => a.actionId)).not.toContain(s.actionId);
    expect(new Set(after.reconcile)).toEqual(new Set([r.actionId, s.actionId]));
  });

  it('same identity with a different digest is blocked', () => {
    const inv = fresh();
    const p = plan(inv, [], RAWS, CONFIRMATIONS);
    const r = p.remedy[0]!;
    const bad: LedgerEntry = {
      actionId: r.actionId, investigationId: r.investigationId, kind: r.kind, actionDigest: 'other',
      status: 'APPLIED', actor: 'USER', attempts: 1, updatedAt: T,
    };
    const after = plan(inv, [bad], RAWS, CONFIRMATIONS);
    expect(after.blocked).toContainEqual({ actionId: r.actionId, reason: 'DIGEST_CHANGED' });
    expect(after.remedy.map((a) => a.actionId)).not.toContain(r.actionId);
  });

  it('withdrawals and review tasks come before new routes', () => {
    let inv = fresh();
    const ledger: LedgerEntry[] = [];
    const extra = [...CONFIRMATIONS, CERT_418];
    const p = plan(inv, ledger, RAWS, extra);
    inv = execute(inv, ledger, [...p.automatic, ...p.remedy]);
    const mixed = plan(inv, ledger, [...RAWS, RAW_430], [...extra, DAMAGE_415, ...EV_430]);
    expect(kinds(mixed.remedy)).toEqual(['WITHDRAW_GUIDANCE', 'CREATE_REVIEW_TASK', 'ROUTE_UNIT']);
  });

  it('a withdrawn unit that becomes eligible again is re-routed on a new cycle, after its review task', () => {
    let inv = fresh();
    const ledger: LedgerEntry[] = [];
    let p = plan(inv, ledger, RAWS, CONFIRMATIONS);
    inv = execute(inv, ledger, [...p.automatic, ...p.remedy]);
    p = plan(inv, ledger, RAWS, [...CONFIRMATIONS, DAMAGE_415]);
    inv = execute(inv, ledger, p.remedy);
    const undo: EvidenceItem = { ...confirm(2, 'PHYSICAL_DAMAGE', false), supersedes: [DAMAGE_415.evidenceId] };
    const back = plan(inv, ledger, RAWS, [...CONFIRMATIONS, DAMAGE_415, undo]);
    expect(kinds(back.remedy)).toEqual(['ROUTE_UNIT']);
    expect(back.remedy[0]!.routingCycle).toBe(1);
    expect(back.blocked).toEqual([]);
    expect(back.reconcile).toEqual([]);
    inv = execute(inv, ledger, back.remedy);
    const done = plan(inv, ledger, RAWS, [...CONFIRMATIONS, DAMAGE_415, undo]);
    expect(done.money).toMatchObject({ appliedCents: 333000, withdrawnCents: 111000 });
    expect(inv.guidanceHistory).toHaveLength(1);
  });
});
