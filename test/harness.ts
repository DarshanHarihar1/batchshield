import type {
  Approval,
  EvidenceItem,
  Investigation,
  LedgerEntry,
  Lot,
  OutcomeRecord,
  PlannedAction,
  Policy,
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
import type { DemoRunDeps, DemoRunRecord } from '../src/application/demo-run';
import { EU_PROJECT_KEY } from '../src/application/demo-seed';
import type { AppDeps } from '../src/application/deps';
import { ingestTicket, type TicketRecord } from '../src/application/ingest-ticket';

export const LOT_ID = 'B26-09';

type Issue = { id: string; key: string; projectKey: string; body: string };
export type CustomerRequest = {
  id: string;
  key: string;
  projectKey: string;
  summary: string;
  description: string;
  labels: string[];
  fields: Record<string, unknown>;
  created: string;
};
export type HarnessComment = { id: string; issueId: string; body: string; plain: boolean; approver?: boolean };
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

export function harness(options?: { seeded?: boolean; rmaeuExists?: boolean }) {
  const seeded = options?.seeded !== false;
  const euProjectId = 'p-rmaeu';
  let euExists = options?.rmaeuExists === true;
  const deletedProjects: string[] = [];
  let now = Date.parse(T);
  let seq = 0;
  const tickets = new Map<string, TicketRecord>();
  if (seeded) {
    for (const raw of RAWS) {
      const ticket = normalize(raw);
      tickets.set(ticket.issueId, { ticket, descriptionDigest: raw.issueId, ingestedAt: T });
    }
  }
  const evidence: EvidenceItem[] = seeded
    ? CONFIRMATIONS.map((item) => ({ ...item, supersedes: [...item.supersedes] }))
    : [];
  const lots = new Map<string, Lot>();
  if (seeded) {
    for (const item of LOTS) lots.set(item.lotId, { ...item, countRule: { ...item.countRule } });
  }
  const policies = new Map<string, Policy>();
  if (seeded) policies.set(policy.componentFamily, policy);
  const investigations = new Map<string, Investigation>();
  const openByLot = new Map<string, string>();
  const proposals = new Map<string, Proposal>();
  const approvals = new Map<string, Approval>();
  const ledger = new Map<string, LedgerEntry>();
  const outcomes = new Map<string, OutcomeRecord>();
  const locks = new Map<string, { owner: string; expiresAt: number }>();
  const issues: Issue[] = [];
  const customers: CustomerRequest[] = [];
  const deleted: { as: 'app' | 'user'; issueId: string }[] = [];
  let demoRun: DemoRunRecord | undefined;
  const comments: HarnessComment[] = [];
  const attachments: { issueId: string; filename: string; body: string }[] = [];
  const links: Link[] = [];
  const hidden = new Set<string>();
  const assignees = new Map<string, string>();
  const origin = 'https://example.atlassian.net';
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

  const pushComment = (issueId: string, body: string, plain: boolean, approver = false) => {
    writes += 1;
    seq += 1;
    const comment: HarnessComment = {
      id: `c-${seq}`,
      issueId,
      body,
      plain,
      ...(approver ? { approver: true } : {}),
    };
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
    listCurrentLots: async () => [...lots.values()].map((lot) => ({ ...lot, countRule: { ...lot.countRule } })),
    getActivePolicy: async (family) => policies.get(family),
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
    readIssueAssignment: async (issueId) => {
      const assigneeAccountId = assignees.get(issueId);
      return { origin, ...(assigneeAccountId ? { assigneeAccountId } : {}) };
    },
    assignIssue: async (issueId, accountId) => {
      writes += 1;
      assignees.set(issueId, accountId);
    },
    postApproverComment: async (input) => {
      const href = input.requestHref ? ` ${input.requestHref}` : '';
      const body = `@${input.mentionAccountId} A routing plan is waiting for your approval. Open request ${input.requestKey}${href}. ${input.marker}`;
      return pushComment(input.issueId, body, false, true);
    },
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
    displayName: async (accountId) => (accountId ? `Name ${accountId}` : ''),
    attachIssueFile: async (issueId, filename, csv) => {
      if (hidden.has(issueId)) throw new Error('Jira 404');
      seq += 1;
      attachments.push({ issueId, filename, body: csv });
      return { id: `att-${seq}`, filename, href: `${origin}/rest/api/3/attachment/content/${seq}` };
    },
    nowMs: () => now,
    afterWrite: (action) => {
      afterWrite(action);
    },
  };

  const demo: DemoRunDeps = {
    ...deps,
    putLot: async (lot) => {
      lots.set(lot.lotId, { ...lot, countRule: { ...lot.countRule } });
    },
    putPolicy: async (next) => {
      policies.set(next.componentFamily, next);
    },
    setConfig: async (next) => {
      Object.assign(config, next);
    },
    getDemoRun: async () => (demoRun ? structuredClone(demoRun) : undefined),
    putDemoRun: async (record) => {
      demoRun = structuredClone(record);
    },
    deleteTicket: async (issueId) => {
      tickets.delete(issueId);
    },
    deleteEvidenceForIssues: async (issueIds) => {
      const wanted = new Set(issueIds);
      for (let i = evidence.length - 1; i >= 0; i--) {
        const item = evidence[i];
        if (item && wanted.has(item.issueId)) evidence.splice(i, 1);
      }
    },
    deleteInvestigation: async (id) => {
      for (const [key, entry] of ledger) if (entry.investigationId === id) ledger.delete(key);
      const stored = investigations.get(id);
      if (stored && openByLot.get(stored.lotId) === id) openByLot.delete(stored.lotId);
      investigations.delete(id);
    },
    createCustomerRequest: async (draft) => {
      seq += 1;
      const request: CustomerRequest = {
        id: `req-${seq}`,
        key: `${draft.projectKey}-${seq}`,
        projectKey: draft.projectKey,
        summary: draft.summary,
        description: draft.description,
        labels: [...draft.labels],
        fields: { ...draft.fields },
        created: new Date(now).toISOString(),
      };
      customers.push(request);
      return { id: request.id, key: request.key };
    },
    findDemoRequest: async (projectKey, _runId, marker) => {
      const found = customers.find((request) => request.projectKey === projectKey && request.description.includes(marker));
      return found ? { id: found.id, key: found.key } : undefined;
    },
    deleteIssue: async (as, issueId) => {
      deleted.push({ as, issueId });
      const customerAt = customers.findIndex((request) => request.id === issueId);
      if (customerAt >= 0) customers.splice(customerAt, 1);
      const issueAt = issues.findIndex((issue) => issue.id === issueId);
      if (issueAt >= 0) issues.splice(issueAt, 1);
    },
    ingest: async (issueId) => {
      const current = await deps.getConfig();
      if (!current) return { outcome: 'REJECTED', reason: 'NO_CONFIG' };
      const projectId = current.mapping.projectIds[0] ?? '';
      return ingestTicket(issueId, {
        config: current,
        readIssue: async (id) => {
          const found = customers.find((request) => request.id === id);
          if (!found) return null;
          const issueProjectId = found.projectKey === EU_PROJECT_KEY ? euProjectId : projectId;
          return {
            id: found.id,
            key: found.key,
            fields: {
              summary: found.summary,
              description: found.description,
              created: found.created,
              project: { id: issueProjectId, key: found.projectKey },
              ...found.fields,
            },
          };
        },
        getTicket: (id) => deps.getTicket(id),
        putTicket: async (record) => {
          tickets.set(record.ticket.issueId, record);
        },
        gapFill: async () => ({ ok: true, facts: { serial: null, batch: null, faultCode: null } }),
        now: () => new Date(now).toISOString(),
      });
    },
    serviceDesk: async () => ({ serviceDeskId: '1', requestTypeId: '42' }),
    prepareEuDesk: async () => {
      const created = !euExists;
      euExists = true;
      return { projectId: euProjectId, created };
    },
    addFieldsToScreens: async () => {},
    ensureRequestType: async () => {},
    deleteProject: async (key) => {
      deletedProjects.push(key);
      if (key === EU_PROJECT_KEY) euExists = false;
    },
  };

  return {
    deps,
    demo,
    customers,
    deleted,
    deletedProjects,
    issues,
    comments,
    attachments,
    assignees,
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
    putTicket: async (record: TicketRecord) => {
      tickets.set(record.ticket.issueId, record);
    },
    putInvestigation: async (inv: Investigation) => {
      investigations.set(inv.investigationId, copyInvestigation(inv));
      if (inv.status === 'OPEN') openByLot.set(inv.lotId, inv.investigationId);
    },
    async lot() {
      const stored = [...investigations.values()].find((inv) => inv.lotId === LOT_ID);
      if (!stored) throw new Error('no B26-09 investigation');
      return copyInvestigation(stored);
    },
  };
}
