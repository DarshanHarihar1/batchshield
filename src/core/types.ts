// BatchShield core contract. Pure data: no Forge, no network, no clock.
// Domain types shared by the rules engine and the app.

export type Id = string;
export type ISODateTime = string;
export type TriBool = true | false | 'unknown';
export type MoneyCents = number;

export type EvidenceKey =
  | 'SERIAL'
  | 'FAULT_CODE'
  | 'INSTALLER_CERTIFIED'
  | 'PHYSICAL_DAMAGE'
  | 'REPLACEMENT_SHIPPED';

export const EVIDENCE_KEYS: readonly EvidenceKey[] = [
  'SERIAL',
  'FAULT_CODE',
  'INSTALLER_CERTIFIED',
  'PHYSICAL_DAMAGE',
  'REPLACEMENT_SHIPPED',
];

export type EvidenceSource =
  | 'REQUEST_FORM'
  | 'CUSTOMER_TEXT' // LLM extraction from the description; always unconfirmed
  | 'DEVICE_LOG'
  | 'AGENT_CONFIRMED'
  | 'TECH_INSPECTION';

// ---------- intake ----------

/** Jira issue as the adapter reads it. `fields` holds raw values keyed by Jira field id. */
export interface RawTicket {
  issueId: Id;
  key: string;
  projectId: Id;
  requestTypeId?: Id;
  created: ISODateTime;
  fields: Record<string, unknown>;
}

export type MappedField =
  | 'serial'
  | 'model'
  | 'batch'
  | 'inWarranty'
  | 'repairType'
  | 'faultCode'
  | 'faultDescription'
  | 'softwareVersion'
  | 'installerCertified'
  | 'damageReport'
  | 'reportedAt'; // demo only, labelled "Reported at"

export interface FieldMapping {
  projectIds: Id[];
  /** Empty or absent = any request type in the accepted projects. */
  requestTypeIds?: Id[];
  fields: Partial<Record<MappedField, string>>; // MappedField -> Jira field id
}

/** LLM gap-fill output. Untrusted: validated, fills blanks only, never confirmed. */
export interface UntrustedExtraction {
  serial?: string | null;
  batch?: string | null;
  faultCode?: string | null;
}

export interface Sourced<T> {
  value: T;
  source: 'REQUEST_FORM' | 'CUSTOMER_TEXT';
}

export interface NormalizedTicket {
  issueId: Id;
  key: string;
  projectId: Id;
  createdAt: ISODateTime;
  /** createdAt unless the demo "Reported at" field holds a valid date. Used for observedAt. */
  reportedAt: ISODateTime;
  serial?: Sourced<string>;
  batch?: Sourced<string>;
  faultCode?: Sourced<string>;
  installerCertified: TriBool; // from the form only
  attributes: {
    model?: string;
    inWarranty: TriBool;
    repairType?: string;
    faultDescription?: string;
    softwareVersion?: string;
    damageReport?: string; // narrative only; never becomes PHYSICAL_DAMAGE without a confirmation
  };
  /** Digest of every normalized value above. Same input -> same version. */
  sourceVersion: string;
}

export type IntakeResult =
  | { accepted: true; ticket: NormalizedTicket }
  | { accepted: false; reason: 'PROJECT_NOT_CONFIGURED' | 'REQUEST_TYPE_NOT_CONFIGURED' };

// ---------- lots ----------

export interface Lot {
  lotId: Id; // the batch number, e.g. "B26-09"
  revision: string;
  product: string;
  componentFamily: string;
  serialPrefix?: string;
  serialFrom?: string;
  serialTo?: string;
  shippedUnits: number;
  shipStart: ISODateTime;
  shipEnd?: ISODateTime;
  baselineRatePerWindow: number; // e.g. 0.005
  windowDays: number; // e.g. 90
  countRule: { faultCodes: string[] } | { all: true };
  unitReplacementCents: MoneyCents;
  fieldKitCents: MoneyCents;
  /** Component supplier. Absent on lots stored before this field existed. */
  supplier?: string;
  /** Supplier's lot id for the component. Absent on lots stored before this field existed. */
  componentLot?: string;
  source: string;
  effectiveDate: string;
  importedBy: Id;
  importedAt: ISODateTime;
  demoRunId?: Id;
}

export type LotResolution =
  | { status: 'RESOLVED'; lotId: Id; method: 'BATCH' | 'SERIAL_RANGE' | 'SERIAL_PREFIX' }
  | { status: 'UNKNOWN'; reason: string }
  | { status: 'CONFLICT'; reason: string; candidateLotIds: Id[] };

// ---------- evidence ----------

export type EvidenceValue = string | TriBool;

export interface EvidenceItem {
  evidenceId: Id;
  key: EvidenceKey;
  /** SERIAL and FAULT_CODE hold strings; the other keys hold TriBool. */
  value: EvidenceValue;
  issueId: Id;
  ticketKey: string;
  source: EvidenceSource;
  sourceRef?: string;
  sourceVersion: string;
  observedAt: ISODateTime;
  confirmed: boolean;
  confirmedBy?: Id;
  confirmedAt?: ISODateTime;
  supersedes: Id[];
  retractedAt?: ISODateTime;
}

export interface EffectiveEvidence {
  key: EvidenceKey;
  status: 'CONFIRMED' | 'UNCONFIRMED' | 'MISSING' | 'CONFLICT';
  value?: EvidenceValue;
  evidenceIds: Id[]; // the active items that produced this status
  issueIds: Id[];
}

// ---------- units ----------

export type UnitState = 'ELIGIBLE' | 'EXCLUDED' | 'NOT_COVERED' | 'NEEDS_EVIDENCE';

export interface UnitConflict {
  kind: 'LOT' | 'IDENTITY' | 'EVIDENCE';
  key?: EvidenceKey;
  evidenceIds: Id[];
  reason: string;
}

export interface Unit {
  unitId: Id; // hashId(installationId, serial)
  serial: string;
  lot: LotResolution;
  observedAt: ISODateTime; // earliest reportedAt of its tickets
  issueIds: Id[]; // sorted by (reportedAt, issueId)
  ticketKeys: string[]; // same order as issueIds
  canonicalIssueId: Id; // earliest reportedAt, then smallest issueId (numeric compare when both numeric)
  evidenceIds: Id[];
  effectiveEvidence: EffectiveEvidence[]; // one per EVIDENCE_KEYS entry, in that order
  conflicts: UnitConflict[];
  /**
   * Confirmed warranty from the request form. Absent means unknown.
   * Mixed yes and no on the same unit is unknown and does not block a kit.
   */
  inWarranty?: TriBool;
}

export type UnresolvedReason = 'SERIAL_MISSING' | 'LOT_UNKNOWN' | 'LOT_CONFLICT';

export interface UnresolvedTicket {
  issueId: Id;
  ticketKey: string;
  reason: UnresolvedReason;
  /** Set when a batch resolved a lot but there is no serial, or the serial fails that one lot's format: associated, never counted. */
  lotId?: Id;
  unitId?: Id; // set for LOT_UNKNOWN / LOT_CONFLICT (the unit exists, it just isn't counted)
}

// ---------- policy & decisions ----------

export interface Policy {
  policyId: Id;
  revision: string;
  contentHash: string;
  status: 'ACTIVE' | 'RETIRED';
  reviewDueAt: ISODateTime;
  sopTitle: string;
  sopUrl?: string;
  componentFamily: string;
  coveredFaultCodes: string[];
  requiredEvidence: EvidenceKey[]; // all five
  exclusions: { ruleId: Id; key: EvidenceKey; value: string | boolean; label: string }[];
  safetyRelevant: boolean;
  remedy: { kitSku: string; actor: 'AUTHORISED_TECH'; summary: string };
  investigationOwnerAccountId: Id;
  safetyReviewerAccountId: Id;
  approverAccountId: Id;
  /** When true, a confirmed out-of-warranty unit can still be kit-eligible. Absent means false. */
  allowGoodwill?: boolean;
  approvedBy: Id;
  approvedAt: ISODateTime;
}

export type ReasonCode =
  | 'CONFLICT' // row 1
  | 'EXCLUDED_BY_RULE' // row 2
  | 'ALREADY_REPLACED' // row 3
  | 'WRONG_COMPONENT' // row 4
  | 'FAULT_NOT_COVERED' // row 4
  | 'OUT_OF_WARRANTY' // confirmed out of warranty, and goodwill is not allowed
  | 'POLICY_MISSING' // row 5
  | 'POLICY_RETIRED' // row 5
  | 'POLICY_REVIEW_DUE' // row 5
  | 'EVIDENCE_REQUIRED' // row 6
  | 'ALL_EVIDENCE_CONFIRMED' // row 7
  | 'BUILT_AFTER_FIX'; // unit serial is at or after the recorded fix cut-in

export interface UnitDecision {
  unitId: Id;
  state: UnitState;
  reasonCodes: ReasonCode[];
  /** Row 6: required keys that are MISSING, UNCONFIRMED, unknown, or confirmed to a non-qualifying value. In EVIDENCE_KEYS order. */
  missingKeys: EvidenceKey[];
  /** Row 2: the exclusion rule that applied, quoted. */
  exclusion?: { ruleId: Id; label: string };
  policyRevision?: string;
}

// ---------- signal ----------

export interface SignalCalculation {
  status: 'NORMAL' | 'SUSPECTED' | 'INSUFFICIENT_DATA';
  lotId: Id;
  lotRevision: string;
  countRuleKey: string; // faultCodes joined with "+", or "ALL"
  windowStart: ISODateTime;
  checkedAt: ISODateTime; // = now
  n: number;
  shippedUnits: number;
  exposureDays: number;
  baselineRatePerWindow: number;
  expectedCount: number | null; // null when INSUFFICIENT_DATA
  multiplier: number | null; // unrounded
  countedUnitIds: Id[]; // sorted by (observedAt, unitId)
  firstReportAt?: ISODateTime; // earliest observedAt among counted units
  /** observedAt of the counted unit whose arrival first satisfied the threshold (see computeSignal). */
  thresholdCrossedAt?: ISODateTime;
  insufficientReason?: string;
}

// ---------- investigations, plans, execution ----------
// Pure data.

export type ActionKind =
  | 'CREATE_INVESTIGATION' // issue in the restricted investigation project (APP, automatic)
  | 'CREATE_SAFETY_REVIEW' // issue in the restricted investigation project (APP, automatic)
  | 'LINK_SAFETY_REVIEW' // investigation issue <-> safety issue (APP, automatic)
  | 'LINK_REQUEST' // RMA issue <-> investigation issue (APP, automatic)
  | 'ROUTE_UNIT' // internal comment on the unit's canonical RMA (USER approver, approval)
  | 'WITHDRAW_GUIDANCE' // internal comment on the same RMA (USER approver, approval)
  | 'CREATE_REVIEW_TASK' // issue in the investigation project (USER approver, approval)
  | 'CHASE_EVIDENCE' // agent draft; never emitted by planInvestigation
  | 'NOTIFY_APPROVER'; // one internal note on the investigation issue per pending proposal (APP)

export interface PlannedAction {
  actionId: Id;
  kind: ActionKind;
  investigationId: Id;
  unitId?: Id;
  serial?: string;
  policyRevision?: string;
  /** RMA issue id: comment target, or the RMA end of LINK_REQUEST. Absent for issue creation and LINK_SAFETY_REVIEW. */
  targetIssueId?: Id;
  /** Issue creation only. */
  summary?: string;
  /** Plain text. Issues and comments: contains `[BS:<actionId>]`. Links: ''. */
  body: string;
  visibility: 'INTERNAL' | 'RESTRICTED_PROJECT';
  executionAs: 'APP' | 'USER';
  approvalRequired: boolean;
  /** Action ids that must be APPLIED first (links depend on the issue creations). */
  dependsOn: Id[];
  withdrawsActionId?: Id;
  /** ROUTE_UNIT only: 0 first time; previous cycle + 1 after a completed withdrawal. */
  routingCycle?: number;
  /** ROUTE_UNIT only: lot.unitReplacementCents - lot.fieldKitCents. */
  estimateCents?: MoneyCents;
  /** See actionDigestOf: what an approval or a ledger entry binds. */
  actionDigest: string;
}

export type LedgerStatus = 'INTENT' | 'APPLIED' | 'UNCERTAIN' | 'FAILED' | 'BLOCKED';

export interface LedgerEntry {
  actionId: Id;
  investigationId: Id;
  kind: ActionKind;
  actionDigest: string;
  status: LedgerStatus;
  proposalId?: Id;
  approvalId?: Id;
  actor: 'APP' | 'USER';
  actorAccountId?: Id;
  targetIssueId?: Id;
  /** Issue id, comment id or link id once APPLIED. */
  artifactId?: Id;
  artifactKey?: string; // issue key for created issues
  attempts: number;
  updatedAt: ISODateTime;
  lastErrorCode?: string;
}

/** Stored guidance per unit. UNDER_REVIEW is never stored: it is derived on every plan (see GuidanceView). */
export interface GuidanceRecord {
  unitId: Id;
  serial: string;
  routeActionId: Id;
  routingCycle: number; // 0 for the first route; +1 for a route after a completed withdrawal
  policyRevision: string;
  state: 'ACTIVE' | 'WITHDRAWN';
  appliedAt: ISODateTime;
  estimateCents: MoneyCents;
  withdrawalActionId?: Id;
  withdrawnAt?: ISODateTime;
}

export type GuidanceView = 'ACTIVE' | 'UNDER_REVIEW' | 'WITHDRAWN';

export interface CutIn {
  fromSerial: string;
  effectiveAt?: ISODateTime;
  note?: string;
  setBy: Id;
  setByName?: string;
  setAt: ISODateTime;
}

export interface Investigation {
  investigationId: Id;
  streamId: Id;
  lotId: Id;
  componentFamily: string;
  countRuleKey: string;
  episode: number;
  status: 'OPEN' | 'RESOLVED';
  investigationIssueId?: Id;
  investigationIssueKey?: string;
  safetyIssueId?: Id;
  safetyIssueKey?: string;
  openedAt: ISODateTime;
  /** Frozen at opening: the signal that opened it. */
  detection: {
    detectedAt: ISODateTime;
    n: number;
    expectedCount: number;
    multiplier: number;
    firstReportAt?: ISODateTime;
    thresholdCrossedAt?: ISODateTime;
  };
  latestProposalId?: Id;
  /** Person's hold on the lot. Never set by recompute. CONTAINED is a person's choice. */
  containment?: Containment;
  /** First fixed serial. Never set by recompute. Units at or after it are escapes. */
  cutIn?: CutIn;
  /** Person's safety read. Never set by recompute. Not a regulatory filing. */
  safetyDecision?: SafetyDecision;
  /** Last pack attached for these facts. The same digest does not attach again. */
  evidencePack?: { digest: string; filename: string; href: string };
  lastCheckedAt: ISODateTime;
  guidance: Record<Id, GuidanceRecord>;
  /** WITHDRAWN records replaced by a later routing cycle (kept for money history). */
  guidanceHistory: GuidanceRecord[];
}

export interface MoneySummary {
  perUnitCents: MoneyCents;
  /** ROUTE_UNIT actions in the current remedy plan (not yet applied). */
  proposedCents: MoneyCents;
  proposedUnitIds: Id[];
  /** ACTIVE guidance whose unit is still eligible, excluding no trouble found. */
  appliedCents: MoneyCents;
  /** ACTIVE guidance whose unit is no longer eligible (derived UNDER_REVIEW). */
  underReviewCents: MoneyCents;
  /** WITHDRAWN guidance (history). */
  withdrawnCents: MoneyCents;
  /** ACTIVE guidance whose recorded outcome is repaired with the kit. Shown as the realised estimate. */
  confirmedCents: MoneyCents;
}

export type ContainmentStatus = 'NONE' | 'QUARANTINE' | 'INSPECT_BEFORE_USE' | 'CONTAINED';

export interface Containment {
  status: ContainmentStatus;
  note?: string;
  setBy: Id;
  /** Display name at the time it was set, for the panel. */
  setByName?: string;
  setAt: ISODateTime;
  /** Serial ranges this hold covers. Absent means the hold names no units. A range with no ends is the whole lot. */
  ranges?: { lotId: Id; fromSerial?: string; toSerial?: string }[];
  /** Why a hold was saved even though the certificate still has a gap. */
  gapReason?: string;
}

export type SafetyDecisionStatus = 'NOT_ASSESSED' | 'NOT_SAFETY' | 'POSSIBLE_REPORTABLE';

export interface SafetyDecision {
  status: SafetyDecisionStatus;
  setBy: Id;
  setByName?: string;
  setAt: ISODateTime;
}

export type OutcomeKind = 'REPAIRED_WITH_KIT' | 'REPLACEMENT_REQUIRED' | 'UNRESOLVED' | 'NO_TROUBLE_FOUND';

export interface OutcomeRecord {
  investigationId: Id;
  unitId: Id;
  serial: string;
  routeActionId: Id;
  outcome: OutcomeKind;
  recordedBy: Id;
  recordedAt: ISODateTime;
}

export interface PlanInput {
  investigation: Investigation;
  lot: Lot;
  policy?: Policy;
  /** computeSignal(lot, units, now): LINK_REQUEST covers the issues of signal.countedUnitIds. */
  signal: SignalCalculation;
  /** All units; the plan uses those whose lot resolved to investigation.lotId. */
  units: readonly Unit[];
  /** decideUnit result for every unit above (matched by unitId). */
  decisions: readonly UnitDecision[];
  /** Ledger entries of this investigation. */
  ledger: readonly LedgerEntry[];
  /** Repair outcomes. Omitted means none, which leaves confirmed money at 0. */
  outcomes?: readonly OutcomeRecord[];
  /** Suspected shared part batch that includes this lot. Printed on the safety brief. Display only. */
  sharedPart?: { supplier: string; componentLot: string };
  /** Other lots printed on the safety assessment brief. */
  siblings?: readonly {
    lotId: string;
    n: number;
    shippedUnits: number;
    multiplier: number | null;
    status: string;
  }[];
}

export interface PlanResult {
  /** Automatic APP actions still to do, in execution order. */
  automatic: PlannedAction[];
  /** Approval-required USER actions still to do, in execution order (withdrawals + review tasks, then routes; by unitId). */
  remedy: PlannedAction[];
  /** Ledger INTENT/UNCERTAIN action ids: reconcile by marker; never emitted again. */
  reconcile: Id[];
  /** Same action id already APPLIED/BLOCKED with a different digest. */
  blocked: { actionId: Id; reason: 'DIGEST_CHANGED' | 'LEDGER_BLOCKED' }[];
  /** Guidance view per unitId that has a GuidanceRecord. */
  guidance: Record<Id, GuidanceView>;
  underReview: { unitId: Id; serial: string; reasonCodes: ReasonCode[] }[];
  /** Latest outcome for each ACTIVE guidance record, keyed by unitId. Older cycles are absent. */
  outcomes: Record<Id, OutcomeKind>;
  /** hashId over the in-lot units' decision inputs and the policy identity. */
  evidenceDigest: string;
  /** hashId over remedy actions' (actionId, actionDigest) in order. */
  actionsDigest: string;
  money: MoneySummary;
}

export interface Proposal {
  proposalId: Id;
  investigationId: Id;
  supersedes?: Id;
  evidenceDigest: string;
  actionsDigest: string;
  actions: PlannedAction[]; // the remedy actions at creation
  estimate: { proposedCents: MoneyCents; unitIds: Id[] };
  createdAt: ISODateTime;
  expiresAt: ISODateTime;
}

export interface Approval {
  approvalId: Id;
  proposalId: Id;
  investigationId: Id;
  evidenceDigest: string;
  actionsDigest: string;
  approvedBy: Id;
  approvedAt: ISODateTime;
}

export type ApprovalCheck =
  | { ok: true }
  | {
      ok: false;
      reason:
        | 'NOT_APPROVER'
        | 'PARTIAL_VIEW'
        | 'NO_PROPOSAL'
        | 'SUPERSEDED'
        | 'EXPIRED'
        | 'ALREADY_APPROVED'
        | 'STALE'; // current plan digests differ from the proposal's
    };
