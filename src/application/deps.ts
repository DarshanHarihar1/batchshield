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
} from '../core/index';
import type { BsConfig } from './config';
import type { TicketRecord } from './ingest-ticket';

export type AsWho = 'app' | 'user';

export type IssueDraft = {
  projectKey: string;
  issueTypeName: 'Task';
  summary: string;
  body: string;
};

export type MarkerHit = { id: string; key?: string };

/** Internal approver note. Posted only on the investigation issue. */
export type ApproverComment = {
  issueId: string;
  mentionAccountId: string;
  requestKey: string;
  requestHref?: string;
  marker: string;
};

export type MarkerSearch = { complete: boolean; found: MarkerHit[] };

/** Storage, Jira and clock. Injected so application code does not import @forge. */
export type AppDeps = {
  getConfig(): Promise<BsConfig | undefined>;
  listTickets(): Promise<TicketRecord[]>;
  getTicket(issueId: string): Promise<TicketRecord | undefined>;
  listExtraEvidence(): Promise<EvidenceItem[]>;
  putEvidence(item: EvidenceItem): Promise<void>;
  listCurrentLots(): Promise<Lot[]>;
  getActivePolicy(componentFamily: string): Promise<Policy | undefined>;
  getInvestigation(id: string): Promise<Investigation | undefined>;
  putInvestigation(inv: Investigation): Promise<void>;
  getOpenInvestigationId(lotId: string): Promise<string | undefined>;
  setOpenInvestigationId(lotId: string, id: string): Promise<void>;
  listInvestigations(): Promise<Investigation[]>;
  getProposal(id: string): Promise<Proposal | undefined>;
  putProposal(proposal: Proposal): Promise<void>;
  getApproval(proposalId: string): Promise<Approval | undefined>;
  putApproval(approval: Approval): Promise<void>;
  listLedger(investigationId: string): Promise<LedgerEntry[]>;
  putLedger(entry: LedgerEntry): Promise<void>;
  putOutcome(record: OutcomeRecord): Promise<void>;
  listOutcomes(investigationId: string): Promise<OutcomeRecord[]>;
  acquireLock(investigationId: string, owner: string, nowMs: number, ttlSec?: number): Promise<'ACQUIRED' | 'BUSY'>;
  releaseLock(investigationId: string, owner: string): Promise<void>;
  createIssue(as: AsWho, draft: IssueDraft): Promise<{ id: string; key: string }>;
  findIssuesByMarker(as: AsWho, projectKey: string, actionId: string): Promise<MarkerSearch>;
  postInternalComment(issueId: string, body: string): Promise<{ id: string }>;
  /** Plain comment on a Jira Software issue (the investigation project). RMA notes use postInternalComment. */
  postComment(issueId: string, body: string): Promise<{ id: string }>;
  findCommentsByMarker(as: AsWho, issueId: string, actionId: string): Promise<MarkerSearch>;
  /** Assignee and site origin, as the app. Origin comes from the issue self URL. */
  readIssueAssignment(issueId: string): Promise<{ assigneeAccountId?: string; origin: string }>;
  /** Assign an investigation issue, as the app. */
  assignIssue(issueId: string, accountId: string): Promise<void>;
  /** Internal ADF comment on the investigation issue, as the app. Never an RMA request. */
  postApproverComment(input: ApproverComment): Promise<{ id: string }>;
  linkIssues(inwardId: string, outwardId: string): Promise<{ id: string }>;
  findLink(as: AsWho, issueId: string, otherIssueId: string): Promise<MarkerSearch>;
  visibleIssueIds(issueIds: string[]): Promise<Set<string>>;
  canSeeIssue(issueId: string): Promise<boolean>;
  /** Display name for an account, as the invoking user. Empty when Jira returns none. */
  displayName(accountId: string): Promise<string>;
  /** CSV attachment on an issue the caller can see. Href is the attachment content URL. */
  attachIssueFile(issueId: string, filename: string, csv: string): Promise<{ id: string; filename: string; href: string }>;
  /** Issue key to id, as the invoking user. Undefined when Jira does not return the issue. */
  lookupIssueByKey?(issueKey: string): Promise<{ id: string; key: string } | undefined>;
  nowMs(): number;
  /** Test hook forwarded to the executor. Production leaves it unset. */
  afterWrite?(action: PlannedAction): void;
};
