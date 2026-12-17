import api, { route } from '@forge/api';
import { kvs } from '@forge/kvs';
import Resolver from '@forge/resolver';
import {
  buildUnits,
  computeSignal,
  decideUnit,
  validateLots,
} from '../../../packages/core/src/index';
import { findFieldIdsByName, getFieldOptions, searchIssueIds } from './adapters/jira';
import {
  getActivePolicy,
  getConfig,
  listCurrentLots,
  listExtraEvidence,
  listTickets,
  putLot,
  putPolicy,
  setConfig,
} from './adapters/kvs';
import { detectConfig, missingBsFields } from './application/config';
import { buildDemoSeed } from './application/demo-seed';
import { ingestTicket } from './application/ingest-ticket';
import { runLockTest } from './lock.js';
import { intakeDeps } from './triggers';

// ponytail: spike constant; the real setup stores the investigation project key in config.
const INV_PROJECT = 'BSI';

const resolver = new Resolver();

// Issue panel context. extension.issue.key is the work item this panel is on.
resolver.define('getInfo', async ({ context }) => {
  return {
    issueKey: context.extension.issue.key,
    accountId: context.accountId,
    lastNote: await kvs.get('spike:last-note'),
  };
});

resolver.define('runLockTest', async () => {
  return runLockTest();
});

resolver.define('bsConfigure', async ({ payload }) => {
  const rawKey = payload && typeof payload.projectKey === 'string' ? payload.projectKey.trim() : '';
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
  await setConfig(config);
  return { config, missingFields: missingBsFields(config.mapping) };
});

resolver.define('bsLoadDemoLots', async ({ context }) => {
  const accountId = context && typeof context.accountId === 'string' ? context.accountId : '';
  if (!accountId) throw new Error('no account id');
  const { lots, policy } = buildDemoSeed(new Date().toISOString(), accountId);
  const check = validateLots(lots);
  if (!check.ok) throw new Error(check.errors.join('; '));
  for (const lot of lots) await putLot(lot);
  await putPolicy(policy);
  return { lots, policy };
});

resolver.define('bsReingest', async () => {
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
  return { counts, total: ids.length };
});

resolver.define('bsState', async () => {
  const config = await getConfig();
  const records = await listTickets();
  const extra = await listExtraEvidence();
  const lots = await listCurrentLots();
  const now = new Date().toISOString();
  const installationId = config && config.installationId ? config.installationId : '';
  const built = buildUnits(records.map((record) => record.ticket), extra, lots, installationId);
  const lotById = new Map(lots.map((lot) => [lot.lotId, lot]));
  const policies = new Map();
  const units = [];
  for (const unit of built.units) {
    const lot = unit.lot.status === 'RESOLVED' ? lotById.get(unit.lot.lotId) : undefined;
    let policy;
    if (lot) {
      if (policies.has(lot.componentFamily)) policy = policies.get(lot.componentFamily);
      else {
        policy = await getActivePolicy(lot.componentFamily);
        policies.set(lot.componentFamily, policy);
      }
    }
    const decision = decideUnit(unit, lot, policy, now);
    units.push({
      serial: unit.serial,
      unitId: unit.unitId,
      lot: unit.lot,
      observedAt: unit.observedAt,
      ticketKeys: unit.ticketKeys,
      state: decision.state,
      reasonCodes: decision.reasonCodes,
      missingKeys: decision.missingKeys,
      evidence: unit.effectiveEvidence.map((item) => ({
        key: item.key,
        status: item.status,
        value: item.value,
      })),
    });
  }
  return {
    tickets: records.length,
    units,
    unresolved: built.unresolved,
    signals: lots.map((lot) => computeSignal(lot, built.units, now)),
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

function invKeysFrom(body) {
  const links = body && body.fields && Array.isArray(body.fields.issuelinks)
    ? body.fields.issuelinks
    : [];
  const keys = [];
  for (const link of links) {
    const candidates = [
      link && link.inwardIssue && link.inwardIssue.key,
      link && link.outwardIssue && link.outwardIssue.key,
    ];
    for (const candidate of candidates) {
      if (typeof candidate === 'string' && candidate.startsWith(`${INV_PROJECT}-`) && keys.indexOf(candidate) === -1) {
        keys.push(candidate);
      }
    }
  }
  return keys;
}

async function readIssue(auth, path) {
  const response = await auth.requestJira(path, {
    method: 'GET',
    headers: { Accept: 'application/json' },
  });
  const text = await response.text();
  return { status: response.status, body: parseBody(text) };
}

function storedKey(value) {
  if (typeof value === 'string' && value.length > 0) return value;
  if (value && typeof value === 'object' && typeof value.key === 'string') return value.key;
  return null;
}

// Compares the app's view of the restricted INV link with the signed-in user's.
// The summary read stays asUser so a hidden issue is a status, not a leaked body.
resolver.define('s8Check', async ({ context }) => {
  const issue = context && context.extension && context.extension.issue;
  const rmaKey = issue && typeof issue.key === 'string' ? issue.key : null;
  const result = {
    rmaKey,
    appSees: [],
    userSees: [],
    storedInvKey: null,
    userGetStatus: null,
    userGetSummary: null,
  };
  if (!rmaKey) return result;

  const linksPath = route`/rest/api/3/issue/${rmaKey}?fields=issuelinks`;
  try {
    const asApp = await readIssue(api.asApp(), linksPath);
    if (asApp.status >= 200 && asApp.status < 300) result.appSees = invKeysFrom(asApp.body);
  } catch {
    result.appSees = [];
  }
  try {
    const asUser = await readIssue(api.asUser(), linksPath);
    if (asUser.status >= 200 && asUser.status < 300) result.userSees = invKeysFrom(asUser.body);
  } catch {
    result.userSees = [];
  }

  try {
    result.storedInvKey = storedKey(await kvs.get(`spike:s8:${rmaKey}`));
  } catch {
    result.storedInvKey = null;
  }

  if (result.storedInvKey) {
    try {
      const got = await readIssue(
        api.asUser(),
        route`/rest/api/3/issue/${result.storedInvKey}?fields=summary`,
      );
      result.userGetStatus = got.status;
      if (got.status === 200 && got.body && typeof got.body === 'object') {
        const summary = got.body.fields && got.body.fields.summary;
        result.userGetSummary = typeof summary === 'string' ? summary : null;
      }
    } catch {
      result.userGetStatus = 0;
    }
  }

  return result;
});

export const handler = resolver.getDefinitions();
