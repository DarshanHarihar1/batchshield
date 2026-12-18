import { randomUUID } from 'node:crypto';
import {
  EVIDENCE_LABEL,
  STATE_TEXT,
  buildBriefFacts,
  chaseFacts,
  evidenceSourceText,
  evidenceStatusText,
  explainUnit,
  routingDecision,
  hashId,
  normalizeSerial,
  templateBrief,
  templateEvidenceRequest,
  ticketEvidence,
  type BriefFacts,
  type ChaseFacts,
  type EvidenceItem,
  type GuidanceView,
  type Investigation,
  type Lot,
  type OutcomeKind,
  type Unit,
  type UnitDecision,
  type UnitExplanation,
} from '../core/index';
import type { AppDeps } from './deps';
import { loadWorld, planPair, seesEveryUnitIssue, siblingLots, type World } from './recompute';

export type WordingResult = { ok: true; text: string } | { ok: false; error: string };

export type EvidenceWording = {
  evidenceRequestWording(facts: ChaseFacts): Promise<WordingResult>;
};

export type BriefWording = {
  briefWording(facts: unknown): Promise<WordingResult>;
};

export type AgentRequest = {
  issueId: string;
  issueKey: string;
  accountId: string;
  serial?: string;
  lotId?: string;
};

export type ActionInput = {
  issueId: string;
  issueKey: string;
  accountId: string;
  serial?: string;
  lotId?: string;
  inputIssueKey?: string;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

/** Action payload. Jira context wins over issueKey. Serial is kept as typed, including spaces. */
export function actionInputFrom(payload: unknown, context: unknown): ActionInput {
  const body = isRecord(payload) ? payload : {};
  const ctx = isRecord(body.context) ? body.context : {};
  const jira = isRecord(ctx.jira) ? ctx.jira : {};
  const rawId = jira.issueId;
  const account = isRecord(context) ? context.accountId : '';
  const input: ActionInput = {
    issueId: rawId === undefined || rawId === null ? '' : String(rawId),
    issueKey: typeof jira.issueKey === 'string' ? jira.issueKey : '',
    accountId: typeof account === 'string' ? account : '',
  };
  if (typeof body.serial === 'string' && body.serial.trim()) input.serial = body.serial;
  if (typeof body.lotId === 'string' && body.lotId.trim()) input.lotId = body.lotId.trim();
  if (typeof body.issueKey === 'string' && body.issueKey.trim()) input.inputIssueKey = body.issueKey.trim();
  return input;
}

function requestOf(issueId: string, issueKey: string, input: ActionInput): AgentRequest {
  const request: AgentRequest = { issueId, issueKey, accountId: input.accountId };
  if (input.serial) request.serial = input.serial;
  if (input.lotId) request.lotId = input.lotId;
  return request;
}

async function findIssueIdByKey(deps: AppDeps, issueKey: string): Promise<string | undefined> {
  if (deps.lookupIssueByKey) {
    const found = await deps.lookupIssueByKey(issueKey);
    if (found?.id) return found.id;
  }
  const tickets = await deps.listTickets();
  const ticket = tickets.find((record) => record.ticket.key === issueKey);
  if (ticket) return ticket.ticket.issueId;
  const investigations = await deps.listInvestigations();
  for (const investigation of investigations) {
    if (investigation.investigationIssueKey === issueKey && investigation.investigationIssueId) {
      return investigation.investigationIssueId;
    }
    if (investigation.safetyIssueKey === issueKey && investigation.safetyIssueId) {
      return investigation.safetyIssueId;
    }
  }
  return undefined;
}

/**
 * Jira context issue, then issueKey looked up as the user, then serial or lotId.
 * An issueKey that is unknown or not visible does not fall through.
 */
export async function resolveAgentRequest(
  input: ActionInput,
  deps: AppDeps,
): Promise<{ ok: true; request: AgentRequest } | { ok: false; reason: 'NO_ISSUE' | 'NOT_VISIBLE' }> {
  if (input.issueId) {
    if (!(await deps.canSeeIssue(input.issueId))) return { ok: false, reason: 'NOT_VISIBLE' };
    return { ok: true, request: requestOf(input.issueId, input.issueKey, input) };
  }
  const key = input.inputIssueKey ?? '';
  if (!key) return { ok: true, request: requestOf('', '', input) };
  const issueId = await findIssueIdByKey(deps, key);
  if (!issueId) return { ok: false, reason: 'NO_ISSUE' };
  if (!(await deps.canSeeIssue(issueId))) return { ok: false, reason: 'NOT_VISIBLE' };
  return { ok: true, request: requestOf(issueId, key, input) };
}

export type SpokenEvidence = {
  label: string;
  status: string;
  value: string | null;
  source: string | null;
  sourceRef: string | null;
  confirmed: boolean;
  ticketKey: string | null;
};

/** Agent-facing explanation. States, reasons, and sources are words, never raw codes. */
export type SpokenExplanation = {
  serial: string;
  state: string;
  rules: string[];
  exclusion?: string;
  missing: string[];
  evidence: SpokenEvidence[];
  tickets: string[];
  policy: string | null;
  note?: string;
};

type ExplainedUnit = {
  explanation: SpokenExplanation;
  guidance: string;
  outcome: string | null;
  investigationKey?: string;
};

export function unitsExplained(count: number): string {
  return count === 1 ? '1 unit explained.' : `${count} units explained.`;
}

function presentExplanation(explanation: UnitExplanation): SpokenExplanation {
  const spoken: SpokenExplanation = {
    serial: explanation.serial,
    state: explanation.stateText,
    rules: explanation.rules.map((rule) => rule.text),
    missing: explanation.missing.map((item) => item.label),
    evidence: explanation.evidence.map((row) => ({
      label: row.label,
      status: evidenceStatusText(row.status),
      value: row.value,
      source: row.source ? evidenceSourceText(row.source) : null,
      sourceRef: row.sourceRef,
      confirmed: row.confirmed,
      ticketKey: row.ticketKey,
    })),
    tickets: explanation.tickets,
    policy: explanation.policy,
  };
  if (explanation.exclusion) spoken.exclusion = explanation.exclusion;
  return spoken;
}

export type ExplainResult =
  | { ok: true; units: ExplainedUnit[] }
  | { ok: false; reason: 'NOT_VISIBLE' | 'NO_UNIT' | 'NO_ISSUE' };

export type DraftResult =
  | { ok: true; existing: true; commentId: string }
  | { ok: true; existing: false; commentId: string; draft: string }
  | { ok: false; reason: 'NOTHING_TO_ASK'; internalChecks: string[] }
  | { ok: false; reason: 'NOT_VISIBLE' | 'NO_UNIT' | 'NO_ISSUE' | 'UNCONFIRMED' };

export type SafetyBriefResult =
  | { ok: true; existing: true }
  | { ok: true; existing: false; issueKey: string }
  | { ok: false; reason: 'NOT_VISIBLE' | 'NO_INVESTIGATION' | 'NO_SAFETY_ISSUE' | 'UNCONFIRMED' };

function guidanceWords(view: GuidanceView | undefined): string {
  if (view === 'ACTIVE') return 'active';
  if (view === 'UNDER_REVIEW') return 'under review';
  if (view === 'WITHDRAWN') return 'withdrawn';
  return 'none';
}

function outcomeWords(kind: OutcomeKind | undefined): string | null {
  if (kind === 'REPAIRED_WITH_KIT') return 'repaired with kit';
  if (kind === 'REPLACEMENT_REQUIRED') return 'replacement required';
  if (kind === 'UNRESOLVED') return 'unresolved';
  if (kind === 'NO_TROUBLE_FOUND') return 'no trouble found';
  return null;
}

function selectUnits(world: World, request: AgentRequest): Unit[] {
  if (request.serial !== undefined && request.serial.trim() !== '') {
    const serial = normalizeSerial(request.serial);
    if (!serial) return [];
    const unit = world.units.find((item) => item.serial === serial);
    return unit ? [unit] : [];
  }
  if (!request.issueId) return [];
  return world.units.filter((unit) => unit.issueIds.includes(request.issueId));
}

async function seesUnit(deps: AppDeps, unit: Unit): Promise<boolean> {
  if (unit.issueIds.length === 0) return true;
  const visible = await deps.visibleIssueIds([...unit.issueIds]);
  return unit.issueIds.every((id) => visible.has(id));
}

function lotOf(world: World, unit: Unit): Lot | undefined {
  if (unit.lot.status !== 'RESOLVED') return undefined;
  const lotId = unit.lot.lotId;
  return world.lots.find((lot) => lot.lotId === lotId);
}

function unitEvidence(world: World, unit: Unit): EvidenceItem[] {
  const ids = new Set(unit.issueIds);
  const fromTickets = world.tickets
    .filter((record) => ids.has(record.ticket.issueId))
    .flatMap((record) => ticketEvidence(record.ticket));
  const extra = world.extra.filter((item) => ids.has(item.issueId));
  return [...fromTickets, ...extra];
}

function decisionOf(world: World, unit: Unit): UnitDecision | undefined {
  return world.decisions.find((decision) => decision.unitId === unit.unitId);
}

async function openInvestigation(deps: AppDeps, lotId: string): Promise<Investigation | undefined> {
  const id = await deps.getOpenInvestigationId(lotId);
  if (!id) return undefined;
  const investigation = await deps.getInvestigation(id);
  if (!investigation || investigation.status !== 'OPEN') return undefined;
  return investigation;
}

async function unitWords(
  deps: AppDeps,
  world: World,
  unit: Unit,
): Promise<{ guidance: string; outcome: string | null; investigationKey?: string }> {
  const lotId = unit.lot.status === 'RESOLVED' ? unit.lot.lotId : undefined;
  if (!lotId) return { guidance: 'none', outcome: null };
  const investigation = await openInvestigation(deps, lotId);
  if (!investigation) return { guidance: 'none', outcome: null };
  const ledger = await deps.listLedger(investigation.investigationId);
  const outcomes = await deps.listOutcomes(investigation.investigationId);
  const paired = planPair(world, investigation, ledger, outcomes);
  const row: { guidance: string; outcome: string | null; investigationKey?: string } = {
    guidance: guidanceWords(paired?.plan.guidance[unit.unitId]),
    outcome: outcomeWords(paired?.plan.outcomes[unit.unitId]),
  };
  if (investigation.investigationIssueId && investigation.investigationIssueKey) {
    if (await deps.canSeeIssue(investigation.investigationIssueId)) {
      row.investigationKey = investigation.investigationIssueKey;
    }
  }
  return row;
}

export async function explainUnits(request: AgentRequest, deps: AppDeps): Promise<ExplainResult> {
  if (!request.issueId && !(request.serial && request.serial.trim())) return { ok: false, reason: 'NO_ISSUE' };
  const world = await loadWorld(deps, deps.nowMs());
  if (!world) return { ok: false, reason: 'NO_UNIT' };
  const units = selectUnits(world, request);
  if (units.length === 0) return { ok: false, reason: 'NO_UNIT' };
  for (const unit of units) {
    if (!(await seesUnit(deps, unit))) return { ok: false, reason: 'NOT_VISIBLE' };
  }

  const explained: ExplainedUnit[] = [];
  for (const unit of units) {
    const lot = lotOf(world, unit);
    const stored = decisionOf(world, unit);
    if (!stored) return { ok: false, reason: 'NO_UNIT' };
    const lotId = unit.lot.status === 'RESOLVED' ? unit.lot.lotId : undefined;
    const investigation = lotId ? await openInvestigation(deps, lotId) : undefined;
    const decision = investigation ? routingDecision(unit, stored, investigation) : stored;
    const policy = lot ? world.policies.get(lot.componentFamily) : undefined;
    const words = await unitWords(deps, world, unit);
    const explanation = presentExplanation(explainUnit(unit, decision, policy, unitEvidence(world, unit)));
    const note = await cutInNote(deps, world, investigation, decision.reasonCodes.includes('BUILT_AFTER_FIX'));
    if (note) explanation.note = note;
    const row: ExplainedUnit = {
      explanation,
      guidance: words.guidance,
      outcome: words.outcome,
    };
    if (words.investigationKey) row.investigationKey = words.investigationKey;
    explained.push(row);
  }
  return { ok: true, units: explained };
}

async function cutInNote(
  deps: AppDeps,
  world: World,
  investigation: Investigation | undefined,
  escape: boolean,
): Promise<string | undefined> {
  const fromSerial = investigation?.cutIn?.fromSerial;
  if (!fromSerial || !investigation) return undefined;
  if (escape) return 'Built after the fix — the fix may not have worked.';
  if (await seesEveryUnitIssue(deps, world, investigation.lotId)) return `Fix cut-in at serial ${fromSerial}.`;
  return 'A fix cut-in is recorded for this lot.';
}

function internalLabels(decision: UnitDecision): string[] {
  if (decision.state !== 'NEEDS_EVIDENCE') return [];
  return decision.missingKeys.filter((key) => key === 'REPLACEMENT_SHIPPED').map((key) => EVIDENCE_LABEL[key]);
}

function acceptableDraft(text: string): boolean {
  const trimmed = text.trim();
  return trimmed.length > 0 && trimmed.length < 1200 && !trimmed.includes('[BS:');
}

function draftBody(facts: ChaseFacts, text: string): string {
  const lines = [
    `BatchShield draft customer request [BS:${facts.chaseId}]`,
    'Check it, then paste it into "Reply to customer":',
    '',
    text,
  ];
  if (facts.internalChecks.length > 0) {
    const labels = facts.internalChecks.map((key) => EVIDENCE_LABEL[key]);
    lines.push('', `Also check internally: ${labels.join(', ')}`);
  }
  return lines.join('\n');
}

async function draftText(facts: ChaseFacts, wording: EvidenceWording): Promise<string> {
  try {
    const result = await wording.evidenceRequestWording(facts);
    if (result.ok && acceptableDraft(result.text)) return result.text.replace(/\*\*/g, '').trim();
  } catch {
    // The template is the reply when the model is unavailable or the text is unusable.
  }
  return templateEvidenceRequest(facts);
}

export async function draftEvidenceRequest(
  request: AgentRequest,
  deps: AppDeps,
  wording: EvidenceWording,
): Promise<DraftResult> {
  if (!request.issueId && !(request.serial && request.serial.trim())) return { ok: false, reason: 'NO_ISSUE' };
  const world = await loadWorld(deps, deps.nowMs());
  if (!world) return { ok: false, reason: 'NO_UNIT' };
  const units = selectUnits(world, request);
  const unit = units.length === 1 ? units[0] : undefined;
  if (!unit) return { ok: false, reason: 'NO_UNIT' };
  if (!(await seesUnit(deps, unit))) return { ok: false, reason: 'NOT_VISIBLE' };

  const lot = lotOf(world, unit);
  const decision = decisionOf(world, unit);
  if (!lot || !decision) return { ok: false, reason: 'NO_UNIT' };
  const facts = chaseFacts(unit, decision, lot, unitEvidence(world, unit));
  if (!facts) return { ok: false, reason: 'NOTHING_TO_ASK', internalChecks: internalLabels(decision) };

  const target = unit.issueIds.includes(request.issueId) ? request.issueId : unit.canonicalIssueId;
  const lockId = `draft:${facts.chaseId}`;
  for (let attempt = 0; attempt < 25; attempt += 1) {
    const owner = randomUUID();
    const got = await deps.acquireLock(lockId, owner, deps.nowMs());
    if (got === 'BUSY') {
      const peek = await deps.findCommentsByMarker('user', target, facts.chaseId);
      const found = peek.complete ? peek.found[0] : undefined;
      if (found) return { ok: true, existing: true, commentId: found.id };
      await new Promise((resolve) => {
        setTimeout(resolve, 20);
      });
      continue;
    }
    try {
      const search = await deps.findCommentsByMarker('user', target, facts.chaseId);
      if (!search.complete) return { ok: false, reason: 'UNCONFIRMED' };
      const existing = search.found[0];
      if (existing) return { ok: true, existing: true, commentId: existing.id };
      const text = await draftText(facts, wording);
      const posted = await deps.postInternalComment(target, draftBody(facts, text));
      return { ok: true, existing: false, commentId: posted.id, draft: text };
    } finally {
      await deps.releaseLock(lockId, owner);
    }
  }
  const last = await deps.findCommentsByMarker('user', target, facts.chaseId);
  const comment = last.complete ? last.found[0] : undefined;
  if (comment) return { ok: true, existing: true, commentId: comment.id };
  return { ok: false, reason: 'UNCONFIRMED' };
}

async function investigationForIssue(deps: AppDeps, world: World, issueId: string): Promise<Investigation | undefined> {
  const stored = await deps.listInvestigations();
  for (const investigation of stored) {
    if (investigation.status !== 'OPEN') continue;
    if (investigation.investigationIssueId === issueId || investigation.safetyIssueId === issueId) return investigation;
    const inLot = world.units.some((unit) =>
      unit.lot.status === 'RESOLVED' && unit.lot.lotId === investigation.lotId && unit.issueIds.includes(issueId),
    );
    if (inLot) return investigation;
  }
  return undefined;
}

function stableFacts(facts: BriefFacts): Omit<BriefFacts, 'checkedAt'> {
  const { checkedAt, ...rest } = facts;
  void checkedAt;
  return rest;
}

function plainBrief(facts: BriefFacts): unknown {
  const counts: Record<string, number> = {};
  for (const state of Object.keys(facts.stateCounts) as Array<keyof BriefFacts['stateCounts']>) {
    counts[STATE_TEXT[state]] = facts.stateCounts[state];
  }
  return {
    ...facts,
    unitsInScope: facts.unitsInScope.map((unit) => ({ serial: unit.serial, state: STATE_TEXT[unit.state] })),
    units: facts.units.map((unit) => ({
      serial: unit.serial,
      state: STATE_TEXT[unit.state],
      missing: unit.missing.map((key) => EVIDENCE_LABEL[key]),
      ticketKeys: unit.ticketKeys,
    })),
    siblings: facts.siblings.map((sibling) => ({
      ...sibling,
      status: sibling.status.replaceAll('_', ' ').toLowerCase(),
    })),
    stateCounts: counts,
  };
}

async function summaryOf(facts: BriefFacts, wording: BriefWording): Promise<string> {
  try {
    const result = await wording.briefWording(plainBrief(facts));
    if (!result.ok) return '';
    return result.text.trim();
  } catch {
    return '';
  }
}

function briefBody(briefId: string, facts: BriefFacts, summary: string): string {
  const rest = templateBrief(briefId, facts).split('\n').slice(1).join('\n');
  const lines = [`BatchShield brief update [BS:${briefId}]`];
  if (summary) lines.push(`Summary (AI-written from the facts below): ${summary}`);
  lines.push(rest);
  return lines.join('\n');
}

export async function updateSafetyBrief(
  request: AgentRequest,
  deps: AppDeps,
  wording: BriefWording,
): Promise<SafetyBriefResult> {
  const lotId = request.lotId?.trim() ?? '';
  if (!request.issueId && !lotId) return { ok: false, reason: 'NO_INVESTIGATION' };
  const world = await loadWorld(deps, deps.nowMs());
  if (!world) return { ok: false, reason: 'NO_INVESTIGATION' };
  const investigation = request.issueId
    ? await investigationForIssue(deps, world, request.issueId)
    : await openInvestigation(deps, lotId);
  if (!investigation) return { ok: false, reason: 'NO_INVESTIGATION' };
  if (!(await seesEveryUnitIssue(deps, world, investigation.lotId))) return { ok: false, reason: 'NOT_VISIBLE' };
  if (!investigation.safetyIssueId) return { ok: false, reason: 'NO_SAFETY_ISSUE' };
  if (!(await deps.canSeeIssue(investigation.safetyIssueId))) return { ok: false, reason: 'NOT_VISIBLE' };

  const lot = world.lots.find((item) => item.lotId === investigation.lotId);
  const signal = world.signals.find((item) => item.lotId === investigation.lotId);
  if (!lot || !signal) return { ok: false, reason: 'NO_INVESTIGATION' };
  const policy = world.policies.get(lot.componentFamily);
  const siblings: Array<ReturnType<typeof siblingLots>[number]> = [];
  for (const sibling of siblingLots(world, lot)) {
    if (await seesEveryUnitIssue(deps, world, sibling.lotId)) siblings.push(sibling);
  }
  const shared = world.componentSignals.find(
    (item) => item.status === 'SUSPECTED' && item.lotIds.includes(lot.lotId),
  );
  const facts = buildBriefFacts(
    lot,
    signal,
    world.units,
    world.decisions,
    policy,
    siblings,
    shared ? { supplier: shared.supplier, componentLot: shared.componentLot } : undefined,
  );
  const briefId = hashId('brief', investigation.investigationId, stableFacts(facts));
  const search = await deps.findCommentsByMarker('user', investigation.safetyIssueId, briefId);
  if (!search.complete) return { ok: false, reason: 'UNCONFIRMED' };
  if (search.found.length > 0) return { ok: true, existing: true };

  const summary = await summaryOf(facts, wording);
  await deps.postComment(investigation.safetyIssueId, briefBody(briefId, facts, summary));
  return { ok: true, existing: false, issueKey: investigation.safetyIssueKey ?? '' };
}
