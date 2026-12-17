import { describe, expect, it } from 'vitest';
import type {
  Approval,
  EvidenceItem,
  Investigation,
  LedgerEntry,
  PlannedAction,
  Proposal,
} from '../../../packages/core/src/index';
import {
  CONFIRMATIONS,
  INSTALL,
  LOTS,
  RAWS,
  S,
  T,
  mapping,
  normalize,
  policy,
} from '../../../packages/core/test/fixture';
import { approve, continueExecution } from '../src/application/approve';
import type { BsConfig } from '../src/application/config';
import { confirmEvidence } from '../src/application/confirm';
import type { AppDeps } from '../src/application/deps';
import type { TicketRecord } from '../src/application/ingest-ticket';
import { recompute, type Snapshot } from '../src/application/recompute';
import { panelView } from '../src/application/viewer';

const LOT_ID = 'B26-09';
const CANONICAL = ['20001', '20002', '20003', '20004'];

type Issue = { id: string; key: string; projectKey: string; body: string };
type Comment = { id: string; issueId: string; body: string };
type Link = { id: string; inwardId: string; outwardId: string };

function copyInvestigation(inv: Investigation): Investigation {
  const guidance: Investigation['guidance'] = {};
  for (const [unitId, record] of Object.entries(inv.guidance)) {
    if (record) guidance[unitId] = { ...record };
  }
  return {
    ...inv,
    detection: { ...inv.detection },
    guidance,
    guidanceHistory: inv.guidanceHistory.map((record) => ({ ...record })),
  };
}

function copyProposal(proposal: Proposal): Proposal {
  return {
    ...proposal,
    actions: proposal.actions.map((action) => ({ ...action, dependsOn: [...action.dependsOn] })),
    estimate: { ...proposal.estimate, unitIds: [...proposal.estimate.unitIds] },
  };
}

function harness() {
  let now = Date.parse(T);
  let seq = 0;
  const tickets = new Map<string, TicketRecord>(RAWS.map((raw) => {
    const ticket = normalize(raw);
    const record: TicketRecord = { ticket, descriptionDigest: raw.issueId, ingestedAt: T };
    return [ticket.issueId, record];
  }));
  const evidence: EvidenceItem[] = CONFIRMATIONS.map((item) => ({ ...item, supersedes: [...item.supersedes] }));
  const investigations = new Map<string, Investigation>();
  const openByLot = new Map<string, string>();
  const proposals = new Map<string, Proposal>();
  const approvals = new Map<string, Approval>();
  const ledger = new Map<string, LedgerEntry>();
  const locks = new Map<string, { owner: string; expiresAt: number }>();
  const issues: Issue[] = [];
  const comments: Comment[] = [];
  const links: Link[] = [];
  const hidden = new Set<string>();
  let writes = 0;
  let afterWrite: (action: PlannedAction) => void = () => {};

  const config: BsConfig = {
    installationId: INSTALL,
    mapping,
    faultCodes: [{ code: 'E-RLY-07' }],
    investigationProjectKey: 'BSI',
  };

  const marker = (actionId: string) => `[BS:${actionId}]`;
  const paired = (link: Link, a: string, b: string) =>
    (link.inwardId === a && link.outwardId === b) || (link.inwardId === b && link.outwardId === a);

  const deps: AppDeps = {
    getConfig: async () => config,
    listTickets: async () => [...tickets.values()],
    getTicket: async (issueId) => tickets.get(issueId),
    listExtraEvidence: async () => evidence.map((item) => ({ ...item, supersedes: [...item.supersedes] })),
    putEvidence: async (item) => {
      evidence.push({ ...item, supersedes: [...item.supersedes] });
    },
    listCurrentLots: async () => LOTS.map((lot) => ({ ...lot, countRule: { ...lot.countRule } })),
    getActivePolicy: async (family) => (family === policy.componentFamily ? policy : undefined),
    getInvestigation: async (id) => {
      const stored = investigations.get(id);
      return stored ? copyInvestigation(stored) : undefined;
    },
    putInvestigation: async (inv) => {
      investigations.set(inv.investigationId, copyInvestigation(inv));
    },
    getOpenInvestigationId: async (lotId) => openByLot.get(lotId),
    setOpenInvestigationId: async (lotId, id) => {
      openByLot.set(lotId, id);
    },
    listInvestigations: async () => [...investigations.values()].map(copyInvestigation),
    getProposal: async (id) => {
      const stored = proposals.get(id);
      return stored ? copyProposal(stored) : undefined;
    },
    putProposal: async (proposal) => {
      proposals.set(proposal.proposalId, copyProposal(proposal));
    },
    getApproval: async (proposalId) => {
      const stored = approvals.get(proposalId);
      return stored ? { ...stored } : undefined;
    },
    putApproval: async (approval) => {
      approvals.set(approval.proposalId, { ...approval });
    },
    listLedger: async (investigationId) =>
      [...ledger.values()].filter((entry) => entry.investigationId === investigationId).map((entry) => ({ ...entry })),
    putLedger: async (entry) => {
      ledger.set(entry.actionId, { ...entry });
    },
    acquireLock: async (investigationId, owner, nowMs, ttlSec = 60) => {
      const nowSec = Math.floor(nowMs / 1000);
      const held = locks.get(investigationId);
      if (held && held.expiresAt >= nowSec) return 'BUSY';
      locks.set(investigationId, { owner, expiresAt: nowSec + ttlSec });
      return 'ACQUIRED';
    },
    releaseLock: async (investigationId, owner) => {
      const held = locks.get(investigationId);
      if (held?.owner === owner) locks.delete(investigationId);
    },
    createIssue: async (_as, draft) => {
      writes += 1;
      seq += 1;
      const issue = { id: `iss-${seq}`, key: `${draft.projectKey}-${seq}`, projectKey: draft.projectKey, body: draft.body };
      issues.push(issue);
      return { id: issue.id, key: issue.key };
    },
    findIssuesByMarker: async (_as, projectKey, actionId) => ({
      complete: true,
      found: issues
        .filter((issue) => issue.projectKey === projectKey && issue.body.includes(marker(actionId)))
        .map((issue) => ({ id: issue.id, key: issue.key })),
    }),
    postInternalComment: async (issueId, body) => {
      writes += 1;
      seq += 1;
      const comment = { id: `c-${seq}`, issueId, body };
      comments.push(comment);
      return { id: comment.id };
    },
    findCommentsByMarker: async (_as, issueId, actionId) => ({
      complete: true,
      found: comments
        .filter((comment) => comment.issueId === issueId && comment.body.includes(marker(actionId)))
        .map((comment) => ({ id: comment.id })),
    }),
    linkIssues: async (inwardId, outwardId) => {
      writes += 1;
      seq += 1;
      const link = { id: `l-${seq}`, inwardId, outwardId };
      links.push(link);
      return { id: link.id };
    },
    findLink: async (_as, issueId, otherIssueId) => ({
      complete: true,
      found: links.filter((link) => paired(link, issueId, otherIssueId)).map((link) => ({ id: link.id })),
    }),
    visibleIssueIds: async (issueIds) => new Set(issueIds.filter((id) => !hidden.has(id))),
    canSeeIssue: async (issueId) => !hidden.has(issueId),
    nowMs: () => now,
    afterWrite: (action) => {
      afterWrite(action);
    },
  };

  return {
    deps,
    issues,
    comments,
    links,
    approvals,
    hidden,
    ledger,
    get writes() {
      return writes;
    },
    advance(ms: number) {
      now += ms;
    },
    setAfterWrite(fn: (action: PlannedAction) => void) {
      afterWrite = fn;
    },
    async lot() {
      const stored = [...investigations.values()].find((inv) => inv.lotId === LOT_ID);
      if (!stored) throw new Error('no B26-09 investigation');
      return copyInvestigation(stored);
    },
  };
}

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
    expect(h.comments).toHaveLength(0);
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
    expect(h.comments).toHaveLength(0);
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
    expect(h.comments.map((comment) => comment.issueId).sort()).toEqual(CANONICAL);
    expect(h.comments).toHaveLength(4);
    const routes = [...h.ledger.values()].filter((entry) => entry.kind === 'ROUTE_UNIT' && entry.status === 'APPLIED');
    for (const comment of h.comments) {
      const route = routes.find((entry) => entry.targetIssueId === comment.issueId);
      expect(route).toBeDefined();
      expect(comment.body).toContain(`[BS:${route?.actionId}]`);
    }
    expect(h.approvals.size).toBe(1);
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
    expect(h.comments).toHaveLength(2);
    expect(h.approvals.size).toBe(1);

    const continued = await continueExecution({ investigationId: (await h.lot()).investigationId }, 'admin', h.deps);
    expect(continued.ok).toBe(true);
    expect(h.comments).toHaveLength(4);
    expect(h.comments.map((comment) => comment.issueId).sort()).toEqual(CANONICAL);
    expect(h.approvals.size).toBe(1);
  });
});
