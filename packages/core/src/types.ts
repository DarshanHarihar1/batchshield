// BatchShield core contract. Pure data: no Forge, no network, no clock.
// Source: PLAN.md §5–6 and docs/reviews/sol-engineering-breakdown.md §3–4.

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
}

export type UnresolvedReason = 'SERIAL_MISSING' | 'LOT_UNKNOWN' | 'LOT_CONFLICT';

export interface UnresolvedTicket {
  issueId: Id;
  ticketKey: string;
  reason: UnresolvedReason;
  /** Set when a batch resolved a lot but there is no serial: associated, never counted. */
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
  approvedBy: Id;
  approvedAt: ISODateTime;
}

export type ReasonCode =
  | 'CONFLICT' // row 1
  | 'EXCLUDED_BY_RULE' // row 2
  | 'ALREADY_REPLACED' // row 3
  | 'WRONG_COMPONENT' // row 4
  | 'FAULT_NOT_COVERED' // row 4
  | 'POLICY_MISSING' // row 5
  | 'POLICY_RETIRED' // row 5
  | 'POLICY_REVIEW_DUE' // row 5
  | 'EVIDENCE_REQUIRED' // row 6
  | 'ALL_EVIDENCE_CONFIRMED'; // row 7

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
