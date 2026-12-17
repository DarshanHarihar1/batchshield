import type {
  Approval,
  EvidenceItem,
  Investigation,
  LedgerEntry,
  OutcomeRecord,
  PlannedAction,
  Proposal,
} from '../src/core/index';
import {
  CONFIRMATIONS,
  INSTALL,
  LOTS,
  RAWS,
  T,
  mapping,
  normalize,
  policy,
} from './core/fixture';
import type { BsConfig } from '../src/application/config';
import type { AppDeps } from '../src/application/deps';
import type { TicketRecord } from '../src/application/ingest-ticket';

export const LOT_ID = 'B26-09';

type Issue = { id: string; key: string; projectKey: string; body: string };
export type HarnessComment = { id: string; issueId: string; body: string; plain: boolean };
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

export function harness() {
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
  const outcomes = new Map<string, OutcomeRecord>();
  const locks = new Map<string, { owner: string; expiresAt: number }>();
  const issues: Issue[] = [];
  const comments: HarnessComment[] = [];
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

  const pushComment = (issueId: string, body: string, plain: boolean) => {
    writes += 1;
    seq += 1;
    const comment = { id: `c-${seq}`, issueId, body, plain };
    comments.push(comment);
    return { id: comment.id };
  };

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
    putOutcome: async (record) => {
      outcomes.set(`${record.investigationId}:${record.unitId}:${record.recordedAt}`, { ...record });
    },
    listOutcomes: async (investigationId) =>
      [...outcomes.values()].filter((record) => record.investigationId === investigationId).map((record) => ({ ...record })),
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
    postInternalComment: async (issueId, body) => pushComment(issueId, body, false),
    postComment: async (issueId, body) => pushComment(issueId, body, true),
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
