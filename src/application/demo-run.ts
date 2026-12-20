import { randomUUID } from 'node:crypto';
import type { EvidenceItem, EvidenceKey, EvidenceValue, Investigation, Lot, Policy } from '../core/index';
import type { BsConfig } from './config';
import { confirmEvidence } from './confirm';
import {
  DEMO_CONFIRMATIONS,
  DEMO_REQUESTS,
  DEMO_SIGNAL_LOT,
  EU_PROJECT_KEY,
  buildDemoSeed,
  demoConfirmationSource,
  demoDate,
  demoMarker,
  demoRequestProjectKey,
  type DemoRequest,
} from './demo-seed';
import type { AppDeps, AsWho } from './deps';
import type { IngestResult } from './ingest-ticket';
import { recompute } from './recompute';

export type DemoCreated = { n: number; issueId: string; key: string };

export type DemoRunRecord = {
  runId: string;
  startedAt: string;
  by: string;
  projectKey: string;
  steps: string[];
  created: DemoCreated[];
  preexistingInvestigationIds: string[];
  openedInvestigationIds: string[];
  /** Set when this run ensured the RMA-EU desk. `created` is true only if this run created the project. */
  rmaeu?: { projectId: string; created: boolean };
  cleanedAt?: string;
};

export type CustomerRequestDraft = {
  projectKey: string;
  serviceDeskId: string;
  requestTypeId: string;
  summary: string;
  description: string;
  labels: string[];
  fields: Record<string, unknown>;
};

export type DemoRunDeps = AppDeps & {
  putLot(lot: Lot): Promise<void>;
  putPolicy(policy: Policy): Promise<void>;
  setConfig(config: BsConfig): Promise<void>;
  getDemoRun(): Promise<DemoRunRecord | undefined>;
  putDemoRun(record: DemoRunRecord): Promise<void>;
  deleteTicket(issueId: string): Promise<void>;
  deleteEvidenceForIssues(issueIds: string[]): Promise<void>;
  deleteInvestigation(id: string): Promise<void>;
  createCustomerRequest(draft: CustomerRequestDraft): Promise<{ id: string; key: string }>;
  findDemoRequest(projectKey: string, runId: string, marker: string): Promise<{ id: string; key: string } | undefined>;
  deleteIssue(as: AsWho, issueId: string): Promise<void>;
  ingest(issueId: string): Promise<IngestResult>;
  serviceDesk(projectKey: string): Promise<{ serviceDeskId: string; requestTypeId: string } | { error: string }>;
  prepareEuDesk(input: { leadAccountId: string }): Promise<{ projectId: string; created: boolean } | { error: string }>;
  addFieldsToScreens(projectKey: string, fieldIds: string[]): Promise<void>;
  ensureRequestType(projectKey: string): Promise<void>;
  deleteProject(key: string): Promise<void>;
};

export type DemoRunProgress = {
  runId: string;
  done: number;
  total: number;
  step: string;
  ready: boolean;
  investigationKey?: string;
  safetyReviewKey?: string;
  confirmed?: number;
  error?: string;
};

const TOTAL = DEMO_REQUESTS.length;
const CONFIRM_BUDGET_MS = 16_000;

function jiraDateTime(iso: string): string {
  return iso.replace(/Z$/, '+0000');
}

function hasStep(record: DemoRunRecord, step: string): boolean {
  return record.steps.includes(step);
}

function addStep(record: DemoRunRecord, step: string) {
  if (!record.steps.includes(step)) record.steps.push(step);
}

function progress(record: DemoRunRecord, step: string, extra?: { error?: string; ready?: boolean; investigationKey?: string; safetyReviewKey?: string }): DemoRunProgress {
  const row: DemoRunProgress = {
    runId: record.runId,
    done: record.created.length,
    total: TOTAL,
    step,
    ready: extra?.ready === true,
  };
  if (extra?.error) row.error = extra.error;
  if (extra?.investigationKey) row.investigationKey = extra.investigationKey;
  if (extra?.safetyReviewKey) row.safetyReviewKey = extra.safetyReviewKey;
  return row;
}

function requestFields(spec: DemoRequest, config: BsConfig, reportedAt: string): Record<string, unknown> {
  const mapped = config.mapping.fields;
  const out: Record<string, unknown> = {};
  const put = (id: string | undefined, value: unknown) => {
    if (!id || value === undefined) return;
    out[id] = value;
  };
  put(mapped.serial, spec.serial);
  put(mapped.batch, spec.batch);
  if (spec.faultCode) put(mapped.faultCode, { value: spec.faultCode });
  if (spec.installer) put(mapped.installerCertified, { value: spec.installer });
  put(mapped.reportedAt, jiraDateTime(reportedAt));
  return out;
}

function summaryFor(spec: DemoRequest): string {
  const label = spec.serial?.trim() || spec.batch || `request ${spec.n}`;
  return `[Demo] ${label}`;
}

function already(items: readonly EvidenceItem[], issueId: string, key: EvidenceKey, value: EvidenceValue): boolean {
  const mine = items.filter((item) => item.issueId === issueId && item.key === key && item.confirmed && !item.retractedAt);
  const superseded = new Set(mine.flatMap((item) => item.supersedes));
  return mine.some((item) => item.value === value && !superseded.has(item.evidenceId));
}

async function rememberOpened(record: DemoRunRecord, deps: DemoRunDeps): Promise<void> {
  const current = await deps.listInvestigations();
  const preexisting = new Set(record.preexistingInvestigationIds);
  // Only the demo's own lots: a real lot that opens during the run must survive cleanup.
  const demoLots = new Set(buildDemoSeed(record.startedAt, record.by).lots.map((lot) => lot.lotId));
  record.openedInvestigationIds = current
    .filter((inv) => demoLots.has(inv.lotId) && !preexisting.has(inv.investigationId))
    .map((inv) => inv.investigationId);
}

async function signalInvestigation(deps: DemoRunDeps): Promise<Investigation | undefined> {
  const all = await deps.listInvestigations();
  return all.find((inv) => inv.lotId === DEMO_SIGNAL_LOT && inv.status === 'OPEN');
}

function withKeys(inv: Investigation | undefined): { investigationKey?: string; safetyReviewKey?: string } {
  return {
    ...(inv?.investigationIssueKey ? { investigationKey: inv.investigationIssueKey } : {}),
    ...(inv?.safetyIssueKey ? { safetyReviewKey: inv.safetyIssueKey } : {}),
  };
}

const DEMO_LOCK = 'demo-run';

function demoLockTtl(nowMs: number, deadlineMs: number): number {
  const remainingSec = Math.ceil((deadlineMs - nowMs) / 1000);
  return Math.max(30, remainingSec + 15);
}

export async function advanceDemoRun(
  input: { accountId: string; projectKey: string; deadlineMs: number },
  deps: DemoRunDeps,
): Promise<DemoRunProgress> {
  if (!input.accountId) {
    return { runId: '', done: 0, total: TOTAL, step: 'lots', ready: false, error: 'no account id' };
  }
  const owner = randomUUID();
  const lockAt = deps.nowMs();
  const got = await deps.acquireLock(DEMO_LOCK, owner, lockAt, demoLockTtl(lockAt, input.deadlineMs));
  if (got === 'BUSY') {
    const stored = await deps.getDemoRun();
    if (!stored) return { runId: '', done: 0, total: TOTAL, step: 'lots', ready: false };
    const step = stored.steps.length > 0 ? stored.steps[stored.steps.length - 1]! : 'lots';
    return progress(stored, step, { ready: stored.steps.includes('ready') });
  }
  try {
    return await advanceDemoRunBody(input, deps);
  } finally {
    await deps.releaseLock(DEMO_LOCK, owner);
  }
}

async function advanceDemoRunBody(
  input: { accountId: string; projectKey: string; deadlineMs: number },
  deps: DemoRunDeps,
): Promise<DemoRunProgress> {
  const projectKey = input.projectKey.trim() || 'RMA';
  let stored = await deps.getDemoRun();
  if (!stored || stored.cleanedAt || stored.projectKey !== projectKey) {
    const existing = await deps.listInvestigations();
    stored = {
      runId: randomUUID().replace(/-/g, ''),
      startedAt: new Date(deps.nowMs()).toISOString(),
      by: input.accountId,
      projectKey,
      steps: [],
      created: [],
      preexistingInvestigationIds: existing.map((inv) => inv.investigationId),
      openedInvestigationIds: [],
    };
    await deps.putDemoRun(stored);
  }
  const record = stored;
  const later = (step: string) => deps.nowMs() >= input.deadlineMs ? step : '';

  if (hasStep(record, 'ready')) {
    const inv = await signalInvestigation(deps);
    return progress(record, 'ready', { ready: !!inv?.safetyIssueId, ...withKeys(inv) });
  }

  if (later('lots')) return progress(record, 'lots');

  if (!hasStep(record, 'lots')) {
    const config = await deps.getConfig();
    if (!config) return progress(record, 'lots', { error: 'Run Configure first' });
    const seeded = buildDemoSeed(record.startedAt, input.accountId);
    for (const lot of seeded.lots) await deps.putLot(lot);
    await deps.putPolicy(seeded.policy);
    if (!config.faultCodes.some((option) => option.code === 'E-RLY-07')) {
      await deps.setConfig({ ...config, faultCodes: [...config.faultCodes, { code: 'E-RLY-07' }] });
    }
    addStep(record, 'lots');
    await deps.putDemoRun(record);
  }

  if (later('rmaeu')) return progress(record, 'rmaeu');

  if (!hasStep(record, 'rmaeu')) {
    const config = await deps.getConfig();
    if (!config) return progress(record, 'rmaeu', { error: 'Run Configure first' });
    const prepared = await deps.prepareEuDesk({ leadAccountId: input.accountId });
    if ('error' in prepared) return progress(record, 'rmaeu', { error: prepared.error });
    record.rmaeu = {
      projectId: prepared.projectId,
      created: prepared.created || record.rmaeu?.created === true,
    };
    if (!config.mapping.projectIds.includes(prepared.projectId)) {
      await deps.setConfig({
        ...config,
        mapping: {
          ...config.mapping,
          projectIds: [...config.mapping.projectIds, prepared.projectId],
        },
      });
    }
    await deps.putDemoRun(record);
    if (deps.nowMs() >= input.deadlineMs) return progress(record, 'rmaeu');
    try {
      const fieldIds = Object.values(config.mapping.fields).filter((id): id is string => typeof id === 'string' && id.length > 0);
      await deps.addFieldsToScreens(EU_PROJECT_KEY, fieldIds);
      await deps.ensureRequestType(EU_PROJECT_KEY);
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error);
      return progress(record, 'rmaeu', { error: text });
    }
    addStep(record, 'rmaeu');
    await deps.putDemoRun(record);
  }

  if (later('create')) return progress(record, 'create');

  if (record.created.length < TOTAL) {
    const config = await deps.getConfig();
    if (!config) return progress(record, 'create', { error: 'Run Configure first' });
    const desks = new Map<string, { serviceDeskId: string; requestTypeId: string }>();
    for (const spec of DEMO_REQUESTS) {
      if (record.created.some((item) => item.n === spec.n)) continue;
      if (deps.nowMs() >= input.deadlineMs) return progress(record, 'create');
      const deskKey = demoRequestProjectKey(spec, projectKey);
      let desk = desks.get(deskKey);
      if (!desk) {
        const loaded = await deps.serviceDesk(deskKey);
        if ('error' in loaded) return progress(record, 'create', { error: loaded.error });
        desk = loaded;
        desks.set(deskKey, desk);
      }
      const marker = demoMarker(record.runId, spec.n);
      const found = await deps.findDemoRequest(deskKey, record.runId, marker);
      if (found) {
        record.created.push({ n: spec.n, issueId: found.id, key: found.key });
        await deps.putDemoRun(record);
        continue;
      }
      const made = await deps.createCustomerRequest({
        projectKey: deskKey,
        serviceDeskId: desk.serviceDeskId,
        requestTypeId: desk.requestTypeId,
        summary: summaryFor(spec),
        description: `Demo return ${spec.n}\n${marker}`,
        labels: ['bs-demo'],
        fields: requestFields(spec, config, demoDate(record.startedAt, spec.dayOffset)),
      });
      record.created.push({ n: spec.n, issueId: made.id, key: made.key });
      await deps.putDemoRun(record);
    }
    addStep(record, 'create');
    await deps.putDemoRun(record);
  }

  if (later('ingest')) return progress(record, 'ingest');

  for (const created of hasStep(record, 'ingest') ? [] : record.created) {
    if (deps.nowMs() >= input.deadlineMs) return progress(record, 'ingest');
    if (await deps.getTicket(created.issueId)) continue;
    const result = await deps.ingest(created.issueId);
    if (result.outcome === 'REJECTED' || result.outcome === 'NOT_FOUND') {
      return progress(record, 'ingest', { error: result.reason || result.outcome });
    }
  }
  if (!hasStep(record, 'ingest')) {
    addStep(record, 'ingest');
    await deps.putDemoRun(record);
  }

  if (later('confirm')) return progress(record, 'confirm');

  const byN = new Map(record.created.map((item) => [item.n, item]));
  let confirmed = 0;
  for (const spec of DEMO_CONFIRMATIONS) {
    if (deps.nowMs() + CONFIRM_BUDGET_MS >= input.deadlineMs) {
      await rememberOpened(record, deps);
      await deps.putDemoRun(record);
      return { ...progress(record, 'confirm'), confirmed };
    }
    const created = byN.get(spec.n);
    if (!created) return progress(record, 'confirm', { error: `request ${spec.n} was not created` });
    const extra = await deps.listExtraEvidence();
    if (already(extra, created.issueId, spec.key, spec.value)) {
      confirmed += 1;
      continue;
    }
    const result = await confirmEvidence({
      issueId: created.issueId,
      key: spec.key,
      value: spec.value,
      source: demoConfirmationSource(spec.key),
    }, input.accountId, deps);
    if (!result.ok) {
      await rememberOpened(record, deps);
      await deps.putDemoRun(record);
      return progress(record, 'confirm', { error: result.error });
    }
    confirmed += 1;
  }
  addStep(record, 'confirm');
  await rememberOpened(record, deps);
  await deps.putDemoRun(record);

  if (later('recompute')) return progress(record, 'recompute');

  await recompute(deps, { nowMs: deps.nowMs(), runAutomatic: true, deadlineMs: input.deadlineMs });
  await rememberOpened(record, deps);
  const inv = await signalInvestigation(deps);
  const ready = !!inv?.safetyIssueId && record.created.length === TOTAL && hasStep(record, 'confirm');
  if (ready) addStep(record, 'ready');
  await deps.putDemoRun(record);
  return progress(record, ready ? 'ready' : 'recompute', { ready, ...withKeys(inv) });
}

export async function cleanupDemoRun(
  input: { deadlineMs: number },
  deps: DemoRunDeps,
): Promise<{ already: boolean }> {
  const owner = randomUUID();
  const lockAt = deps.nowMs();
  const got = await deps.acquireLock(DEMO_LOCK, owner, lockAt, demoLockTtl(lockAt, input.deadlineMs));
  if (got === 'BUSY') return { already: false };
  try {
    return await cleanupDemoRunBody(input, deps);
  } finally {
    await deps.releaseLock(DEMO_LOCK, owner);
  }
}

async function cleanupDemoRunBody(
  input: { deadlineMs: number },
  deps: DemoRunDeps,
): Promise<{ already: boolean }> {
  const record = await deps.getDemoRun();
  if (!record || record.cleanedAt) return { already: true };

  while (record.created.length > 0) {
    if (deps.nowMs() >= input.deadlineMs) {
      await deps.putDemoRun(record);
      return { already: false };
    }
    const item = record.created[0];
    if (!item) break;
    await deps.deleteIssue('user', item.issueId);
    await deps.deleteTicket(item.issueId);
    await deps.deleteEvidenceForIssues([item.issueId]);
    record.created = record.created.slice(1);
    await deps.putDemoRun(record);
  }

  while (record.openedInvestigationIds.length > 0) {
    if (deps.nowMs() >= input.deadlineMs) {
      await deps.putDemoRun(record);
      return { already: false };
    }
    const id = record.openedInvestigationIds[0];
    if (!id) break;
    const inv = await deps.getInvestigation(id);
    if (inv?.investigationIssueId) await deps.deleteIssue('app', inv.investigationIssueId);
    if (inv?.safetyIssueId && inv.safetyIssueId !== inv.investigationIssueId) {
      await deps.deleteIssue('app', inv.safetyIssueId);
    }
    await deps.deleteInvestigation(id);
    record.openedInvestigationIds = record.openedInvestigationIds.slice(1);
    await deps.putDemoRun(record);
  }

  if (record.rmaeu?.created) {
    if (deps.nowMs() >= input.deadlineMs) {
      await deps.putDemoRun(record);
      return { already: false };
    }
    await deps.deleteProject(EU_PROJECT_KEY);
    const config = await deps.getConfig();
    const euId = record.rmaeu.projectId;
    if (config && euId && config.mapping.projectIds.includes(euId)) {
      await deps.setConfig({
        ...config,
        mapping: {
          ...config.mapping,
          projectIds: config.mapping.projectIds.filter((id) => id !== euId),
        },
      });
    }
    record.rmaeu = { projectId: euId, created: false };
    await deps.putDemoRun(record);
  }

  if (deps.nowMs() >= input.deadlineMs) return { already: false };
  await recompute(deps, { nowMs: deps.nowMs(), runAutomatic: true, deadlineMs: input.deadlineMs });
  record.cleanedAt = new Date(deps.nowMs()).toISOString();
  await deps.putDemoRun(record);
  return { already: false };
}

export async function issueIsDemo(
  issueId: string,
  deps: {
    getDemoRun(): Promise<DemoRunRecord | undefined>;
    getInvestigation(id: string): Promise<Investigation | undefined>;
  },
): Promise<boolean> {
  if (!issueId) return false;
  const run = await deps.getDemoRun();
  if (!run || run.cleanedAt) return false;
  if (run.created.some((item) => item.issueId === issueId)) return true;
  for (const id of run.openedInvestigationIds) {
    const inv = await deps.getInvestigation(id);
    if (!inv) continue;
    if (inv.investigationIssueId === issueId || inv.safetyIssueId === issueId) return true;
  }
  return false;
}
