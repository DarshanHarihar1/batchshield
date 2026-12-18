import api, { route } from '@forge/api';
import Resolver from '@forge/resolver';
import { validateLots } from './core/index';
import { findFieldIdsByName, getFieldOptions, searchIssueIds } from './adapters/jira';
import { serviceDeskForDemo } from './adapters/setup-jira';
import {
  getActivePolicy,
  getConfig,
  getDemoRun,
  getInvestigation,
  listCurrentLots,
  listTickets,
  putLot,
  putPolicy,
  setConfig,
} from './adapters/kvs';
import { approve, continueExecution } from './application/approve';
import { detectConfig, missingBsFields } from './application/config';
import { confirmEvidence } from './application/confirm';
import { advanceDemoRun, cleanupDemoRun, issueIsDemo } from './application/demo-run';
import { setContainment, setCutIn, setSafetyDecision } from './application/containment';
import { recordOutcome } from './application/outcome';
import { buildDemoSeed } from './application/demo-seed';
import { importLots } from './application/lots-import';
import { savePolicy } from './application/policy-edit';
import { ingestTicket } from './application/ingest-ticket';
import { advanceProvision } from './application/provision';
import { loadReadiness } from './application/readiness';
import { loadPortalRequest } from './application/setup-guide';
import { recompute } from './application/recompute';
import { ensureSignalFilter } from './application/signal-filter';
import { listUnresolved } from './application/unresolved';
import { draftEvidenceRequest } from './application/agent';
import { draftPanelMessage, panelView } from './application/viewer';
import { evidenceRequestWording } from './adapters/llm';
import { attachEvidencePack } from './application/evidence-pack';
import { lotsOverview } from './application/lot-status';
import { intakeDeps } from './triggers';
import { provisionIntakeForm } from './setup/intake-form';
import { buildDemoDeps, buildDeps, provisionDeps, readinessDeps, signalFilterDeps } from './wiring';

const resolver = new Resolver();

// Setup actions share this resolver with the issue panel. Forge signs the calling module's key,
// so a panel user cannot reach them; the setup page itself is shown to Jira admins only.
function setupOnly(name, handler) {
  resolver.define(name, (request) => {
    if (!request.context || request.context.moduleKey !== 'bs-setup') {
      throw new Error('Only available on the BatchShield setup page.');
    }
    return handler(request);
  });
}

function accountIdFrom(context) {
  return context && typeof context.accountId === 'string' ? context.accountId : '';
}

function issueIdFrom(context) {
  const issue = context && context.extension && context.extension.issue;
  const id = issue && issue.id;
  if (typeof id === 'string' && id.length > 0) return id;
  if (typeof id === 'number' && Number.isFinite(id)) return String(id);
  return '';
}

function payloadOf(payload) {
  return payload && typeof payload === 'object' ? payload : {};
}

resolver.define('bsLots', async () => lotsOverview(buildDeps()));

resolver.define('bsEvidencePack', async ({ payload, context }) => {
  const body = payloadOf(payload);
  const lotId = typeof body.lotId === 'string' ? body.lotId : '';
  return attachEvidencePack({ lotId, accountId: accountIdFrom(context) }, buildDeps());
});

resolver.define('bsPanel', async ({ context }) => {
  const issueId = issueIdFrom(context);
  if (!issueId) throw new Error('no issue');
  const view = await panelView(issueId, accountIdFrom(context), buildDeps());
  const demo = await issueIsDemo(issueId, { getDemoRun, getInvestigation });
  return demo ? { ...view, demo: true } : view;
});

// Same draft path as the Rovo action. Comments are posted as the signed-in user.
resolver.define('bsDraftEvidence', async ({ payload, context }) => {
  const body = payloadOf(payload);
  const panelIssue = issueIdFrom(context);
  if (!panelIssue) return { ok: false, reason: 'NO_ISSUE' };
  const issueId = panelIssue;
  const deps = buildDeps();
  if (!(await deps.canSeeIssue(issueId))) return { ok: false, reason: 'NOT_VISIBLE' };
  const serial = typeof body.serial === 'string' && body.serial.trim() ? body.serial : undefined;
  const result = await draftEvidenceRequest(
    {
      issueId,
      issueKey: '',
      accountId: accountIdFrom(context),
      ...(serial ? { serial } : {}),
    },
    deps,
    { evidenceRequestWording },
  );
  console.log(JSON.stringify({
    bs: 'draft',
    ok: result.ok,
    existing: result.ok ? result.existing : false,
    reason: result.ok ? '' : result.reason,
  }));
  if (!result.ok) return { ok: false, reason: result.reason };
  return { ok: true, existing: result.existing, message: draftPanelMessage(result.existing) };
});

resolver.define('bsConfirm', async ({ payload, context }) => {
  const body = payloadOf(payload);
  const panelIssue = issueIdFrom(context);
  const given = body.issueId !== undefined && body.issueId !== null && String(body.issueId).length > 0;
  const issueId = given ? String(body.issueId) : panelIssue;
  if (!issueId) return { ok: false, error: 'NO_ISSUE' };
  const deps = buildDeps();
  if (given && !(await deps.canSeeIssue(issueId))) return { ok: false, error: 'NOT_VISIBLE' };
  const input = { issueId, key: body.key, value: body.value, source: body.source, viewerIssueId: panelIssue };
  if (typeof body.sourceRef === 'string') input.sourceRef = body.sourceRef;
  return confirmEvidence(input, accountIdFrom(context), deps);
});

resolver.define('bsRecordOutcome', async ({ payload, context }) => {
  const body = payloadOf(payload);
  const result = await recordOutcome(
    { serial: body.serial, outcome: body.outcome },
    issueIdFrom(context),
    accountIdFrom(context),
    buildDeps(),
  );
  console.log(JSON.stringify({ bs: 'outcome', ...result }));
  return result;
});

resolver.define('bsApprove', async ({ payload, context }) => {
  const body = payloadOf(payload);
  const proposalId = typeof body.proposalId === 'string' ? body.proposalId : '';
  const result = await approve({ proposalId, issueId: issueIdFrom(context) }, accountIdFrom(context), buildDeps());
  console.log(JSON.stringify({ bs: 'approve', result }));
  return result;
});

resolver.define('bsSetContainment', async ({ payload, context }) => {
  const body = payloadOf(payload);
  const result = await setContainment(
    { status: body.status, note: body.note, ranges: body.ranges, gapReason: body.gapReason },
    issueIdFrom(context),
    accountIdFrom(context),
    buildDeps(),
  );
  console.log(JSON.stringify({ bs: 'containment', ...result }));
  return result;
});

resolver.define('bsSetCutIn', async ({ payload, context }) => {
  const body = payloadOf(payload);
  const result = await setCutIn(
    {
      fromSerial: body.fromSerial,
      effectiveAt: body.effectiveAt,
      note: body.note,
      clear: body.clear === true,
    },
    issueIdFrom(context),
    accountIdFrom(context),
    buildDeps(),
  );
  console.log(JSON.stringify({ bs: 'cut-in', ...result }));
  return result;
});

resolver.define('bsSetSafety', async ({ payload, context }) => {
  const body = payloadOf(payload);
  const result = await setSafetyDecision(
    { status: body.status },
    issueIdFrom(context),
    accountIdFrom(context),
    buildDeps(),
  );
  console.log(JSON.stringify({ bs: 'safety', ...result }));
  return result;
});

resolver.define('bsContinue', async ({ payload, context }) => {
  const body = payloadOf(payload);
  const investigationId = typeof body.investigationId === 'string' ? body.investigationId : '';
  const result = await continueExecution({ investigationId, issueId: issueIdFrom(context) }, accountIdFrom(context), buildDeps());
  console.log(JSON.stringify({ bs: 'continue', result }));
  return result;
});

// Creates the customer intake form on the RMA request type (picks the request type named like "return"/"RMA").
setupOnly('bsProvisionIntake', async ({ payload }) => {
  const body = payloadOf(payload);
  const projectKey = (typeof body.projectKey === 'string' && body.projectKey.trim()) || 'RMA';
  const config = await getConfig();
  if (!config) return { ok: false, reason: 'Run Configure first' };
  const types = await userJson(route`/rest/servicedeskapi/servicedesk/projectKey:${projectKey}/requesttype?limit=${100}`);
  const values = types && Array.isArray(types.values) ? types.values : [];
  const pick = values.find((t) => /return|rma/i.test(String(t.name))) ?? values[0];
  if (!pick) return { ok: false, reason: 'No request types in ' + projectKey };
  const result = await provisionIntakeForm(projectKey, Number(pick.id), config.mapping);
  return { requestType: { id: pick.id, name: pick.name }, ...result };
});

const DEMO_BUDGET_MS = 20_000;

setupOnly('bsProvision', async ({ payload, context }) => {
  const started = Date.now();
  const body = payloadOf(payload);
  const projectKey = (typeof body.projectKey === 'string' && body.projectKey.trim()) || 'RMA';
  const rawInv = typeof body.investigationProjectKey === 'string' ? body.investigationProjectKey.trim() : '';
  return advanceProvision({
    accountId: accountIdFrom(context),
    projectKey,
    investigationProjectKey: rawInv || 'BSI',
    deadlineMs: started + DEMO_BUDGET_MS,
  }, provisionDeps());
});

setupOnly('bsConfigure', async ({ payload }) => {
  const body = payloadOf(payload);
  const rawKey = typeof body.projectKey === 'string' ? body.projectKey.trim() : '';
  const projectKey = rawKey || 'RMA';
  const project = await userJson(route`/rest/api/3/project/${projectKey}`);
  const projectId = project && (typeof project.id === 'string' || typeof project.id === 'number')
    ? String(project.id)
    : '';
  if (!projectId) throw new Error('project id missing');
  const config = await detectConfig(projectId, {
    findFieldIdsByName,
    getFieldOptions,
    getConfig,
  });
  const rawInv = typeof body.investigationProjectKey === 'string' ? body.investigationProjectKey.trim() : '';
  config.investigationProjectKey = rawInv || 'BSI';
  await setConfig(config);
  const invKey = config.investigationProjectKey || 'BSI';
  let filter;
  let filterError = '';
  try {
    filter = await ensureSignalFilter(invKey, signalFilterDeps);
  } catch (error) {
    filterError = error instanceof Error ? error.message : String(error);
  }
  return {
    config,
    missingFields: missingBsFields(config.mapping),
    ...(filter ? { filter } : {}),
    ...(filterError ? { filterError } : {}),
  };
});

setupOnly('bsPortalRequest', async ({ payload }) => {
  const body = payloadOf(payload);
  const projectKey = (typeof body.projectKey === 'string' && body.projectKey.trim()) || 'RMA';
  return loadPortalRequest(projectKey, { serviceDesk: serviceDeskForDemo });
});

setupOnly('bsReadiness', async ({ payload, context }) => {
  const body = payloadOf(payload);
  const projectKey = (typeof body.projectKey === 'string' && body.projectKey.trim()) || 'RMA';
  const givenInv = typeof body.investigationProjectKey === 'string' ? body.investigationProjectKey.trim() : '';
  const config = await getConfig();
  const investigationProjectKey = givenInv || (config && config.investigationProjectKey) || 'BSI';
  return loadReadiness(projectKey, investigationProjectKey, accountIdFrom(context), readinessDeps());
});

setupOnly('bsDemoRun', async ({ payload, context }) => {
  const started = Date.now();
  const body = payloadOf(payload);
  const projectKey = (typeof body.projectKey === 'string' && body.projectKey.trim()) || 'RMA';
  return advanceDemoRun({
    accountId: accountIdFrom(context),
    projectKey,
    deadlineMs: started + DEMO_BUDGET_MS,
  }, buildDemoDeps());
});

setupOnly('bsDemoState', async () => {
  const run = await getDemoRun();
  if (!run || run.cleanedAt) return { done: 0, ready: false };
  return { done: run.created.length, ready: run.steps.includes('ready') };
});

setupOnly('bsDemoCleanup', async () => {
  const started = Date.now();
  return cleanupDemoRun({ deadlineMs: started + DEMO_BUDGET_MS }, buildDemoDeps());
});

setupOnly('bsImportLots', async ({ payload, context }) => {
  const body = payloadOf(payload);
  const csv = typeof body.csv === 'string' ? body.csv : '';
  const accountId = accountIdFrom(context);
  if (!accountId) return { ok: false, errors: ['no account id'] };
  return importLots(csv, accountId, new Date().toISOString(), { putLot, listCurrentLots });
});

setupOnly('bsSavePolicy', async ({ payload }) => {
  const body = payloadOf(payload);
  const text = (value) => (typeof value === 'string' ? value : '');
  return savePolicy({
    approverAccountId: text(body.approverAccountId),
    investigationOwnerAccountId: text(body.investigationOwnerAccountId),
    safetyReviewerAccountId: text(body.safetyReviewerAccountId),
    sopTitle: text(body.sopTitle),
    revision: text(body.revision),
    reviewDueAt: text(body.reviewDueAt),
  }, { listCurrentLots, getActivePolicy, putPolicy });
});

setupOnly('bsUnresolved', async () => listUnresolved(buildDeps()));

setupOnly('bsLoadDemoLots', async ({ context }) => {
  const accountId = accountIdFrom(context);
  if (!accountId) throw new Error('no account id');
  const { lots, policy } = buildDemoSeed(new Date().toISOString(), accountId);
  const check = validateLots(lots);
  if (!check.ok) throw new Error(check.errors.join('; '));
  for (const lot of lots) await putLot(lot);
  await putPolicy(policy);
  return { lots, policy };
});

setupOnly('bsReingest', async () => {
  const started = Date.now();
  const config = await getConfig();
  const counts = { STORED: 0, UNCHANGED: 0, REJECTED: 0, NOT_FOUND: 0 };
  if (!config) return { counts, total: 0, error: 'no-config' };
  const ids = [];
  for (const projectId of config.mapping.projectIds) {
    const found = await searchIssueIds(`project = ${projectId} ORDER BY created ASC`);
    ids.push(...found);
  }
  const deps = intakeDeps(config);
  // Stored requests whose issue is gone are re-read too, so a deleted request stops counting.
  const known = new Set(ids.map(String));
  for (const record of await listTickets()) {
    const id = record && record.ticket ? String(record.ticket.issueId || '') : '';
    if (id && !known.has(id)) ids.push(id);
  }
  for (const id of ids) {
    const result = await ingestTicket(id, deps);
    counts[result.outcome] += 1;
  }
  const now = Date.now();
  // Resolvers are capped at 25 s; whatever automatic work is left resumes on the next recompute.
  const snap = await recompute(buildDeps(), { nowMs: now, runAutomatic: true, deadlineMs: started + 22_000 });
  return { counts, total: ids.length, investigations: snap.investigations.length };
});

setupOnly('bsState', async () => {
  const records = await listTickets();
  const now = Date.now();
  const snap = await recompute(buildDeps(), { nowMs: now, runAutomatic: true, deadlineMs: now + 15_000 });
  const decisionById = new Map(snap.decisions.map((decision) => [decision.unitId, decision]));
  const units = snap.units.map((unit) => {
    const decision = decisionById.get(unit.unitId);
    return {
      serial: unit.serial,
      unitId: unit.unitId,
      lot: unit.lot,
      observedAt: unit.observedAt,
      ticketKeys: unit.ticketKeys,
      state: decision ? decision.state : null,
      reasonCodes: decision ? decision.reasonCodes : [],
      missingKeys: decision ? decision.missingKeys : [],
      evidence: unit.effectiveEvidence.map((item) => ({
        key: item.key,
        status: item.status,
        value: item.value === undefined ? null : item.value,
      })),
    };
  });
  return {
    tickets: records.length,
    units,
    unresolved: snap.unresolved,
    signals: snap.signals,
    investigations: snap.investigations.map((view) => ({
      investigation: view.investigation,
      plan: view.plan,
      proposal: view.proposal || null,
      approval: view.approval || null,
      busy: view.busy === true,
    })),
  };
});

function parseBody(text) {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

async function userJson(path) {
  const response = await api.asUser().requestJira(path, {
    method: 'GET',
    headers: { Accept: 'application/json' },
  });
  const text = await response.text();
  const body = parseBody(text);
  if (response.status < 200 || response.status >= 300) {
    const messages = body && Array.isArray(body.errorMessages) ? body.errorMessages.join('; ') : '';
    throw new Error(messages ? `Jira ${response.status}: ${messages}` : `Jira ${response.status}`);
  }
  return body;
}

export const handler = resolver.getDefinitions();
