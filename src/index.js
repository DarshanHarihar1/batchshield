import api, { route } from '@forge/api';
import Resolver from '@forge/resolver';
import { validateLots } from './core/index';
import { findFieldIdsByName, getFieldOptions, searchIssueIds } from './adapters/jira';
import {
  getConfig,
  listTickets,
  putLot,
  putPolicy,
  setConfig,
} from './adapters/kvs';
import { approve, continueExecution } from './application/approve';
import { detectConfig, missingBsFields } from './application/config';
import { confirmEvidence } from './application/confirm';
import { recordOutcome } from './application/outcome';
import { buildDemoSeed } from './application/demo-seed';
import { ingestTicket } from './application/ingest-ticket';
import { recompute } from './application/recompute';
import { panelView } from './application/viewer';
import { intakeDeps } from './triggers';
import { provisionIntakeForm } from './setup/intake-form';
import { buildDeps } from './wiring';

const resolver = new Resolver();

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

resolver.define('bsPanel', async ({ context }) => {
  const issueId = issueIdFrom(context);
  if (!issueId) throw new Error('no issue');
  return panelView(issueId, accountIdFrom(context), buildDeps());
});

resolver.define('bsConfirm', async ({ payload, context }) => {
  const body = payloadOf(payload);
  const panelIssue = issueIdFrom(context);
  const given = body.issueId !== undefined && body.issueId !== null && String(body.issueId).length > 0;
  const issueId = given ? String(body.issueId) : panelIssue;
  if (!issueId) return { ok: false, error: 'NO_ISSUE' };
  const deps = buildDeps();
  if (given && !(await deps.canSeeIssue(issueId))) return { ok: false, error: 'NOT_VISIBLE' };
  const input = { issueId, key: body.key, value: body.value, source: body.source };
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
  const result = await approve({ proposalId }, accountIdFrom(context), buildDeps());
  console.log(JSON.stringify({ bs: 'approve', result }));
  return result;
});

resolver.define('bsContinue', async ({ payload, context }) => {
  const body = payloadOf(payload);
  const investigationId = typeof body.investigationId === 'string' ? body.investigationId : '';
  const result = await continueExecution({ investigationId }, accountIdFrom(context), buildDeps());
  console.log(JSON.stringify({ bs: 'continue', result }));
  return result;
});

// Creates the customer intake form on the RMA request type (picks the request type named like "return"/"RMA").
resolver.define('bsProvisionIntake', async ({ payload }) => {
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

resolver.define('bsConfigure', async ({ payload }) => {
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
  return { config, missingFields: missingBsFields(config.mapping) };
});

resolver.define('bsLoadDemoLots', async ({ context }) => {
  const accountId = accountIdFrom(context);
  if (!accountId) throw new Error('no account id');
  const { lots, policy } = buildDemoSeed(new Date().toISOString(), accountId);
  const check = validateLots(lots);
  if (!check.ok) throw new Error(check.errors.join('; '));
  for (const lot of lots) await putLot(lot);
  await putPolicy(policy);
  return { lots, policy };
});

resolver.define('bsReingest', async () => {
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
  for (const id of ids) {
    const result = await ingestTicket(id, deps);
    counts[result.outcome] += 1;
  }
  const now = Date.now();
  // Resolvers are capped at 25 s; whatever automatic work is left resumes on the next recompute.
  const snap = await recompute(buildDeps(), { nowMs: now, runAutomatic: true, deadlineMs: started + 22_000 });
  return { counts, total: ids.length, investigations: snap.investigations.length };
});

resolver.define('bsState', async () => {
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
