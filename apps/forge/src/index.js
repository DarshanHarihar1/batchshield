import api, { route } from '@forge/api';
import Resolver from '@forge/resolver';
import { kvs } from '@forge/kvs';
import { createS7Form, inspectForms } from './forms.js';
import { INV_PROJECT } from './triggers.js';
import { probe } from './probe';
import { runLockTest } from './lock.js';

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

resolver.define('s7Inspect', async () => inspectForms());

resolver.define('s7Create', async () => createS7Form());

resolver.define('coreProbe', async () => ({ core: probe() }));

function parseBody(text) {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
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
