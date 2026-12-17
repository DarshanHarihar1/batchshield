import api, { route } from '@forge/api';
import { kvs } from '@forge/kvs';
import { briefWording, gapFill } from './llm.js';

// ponytail: spike constant; the real setup stores the investigation project key in config.
export const INV_PROJECT = 'BSI';

// Product triggers have no user, so these reads run as the app.
const FORMS_HEADERS = {
  'X-ExperimentalApi': 'opt-in',
  'Content-Type': 'application/json',
  Accept: 'application/json',
};

function errorText(error) {
  return error instanceof Error ? error.message : String(error);
}

function parseBody(text) {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

async function appGet(path, headers) {
  const response = await api.asApp().requestJira(path, { method: 'GET', headers });
  const text = await response.text();
  return { status: response.status, body: parseBody(text) };
}

async function appPost(path, body) {
  const response = await api.asApp().requestJira(path, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, body: parseBody(text) };
}

// Description is Atlassian document format. Keep every text node, in order.
function flattenAdf(value) {
  if (typeof value === 'string') return value;
  if (!value || typeof value !== 'object') return '';
  const parts = [];
  walkAdf(value, parts);
  return parts.join('');
}

function walkAdf(node, parts) {
  if (Array.isArray(node)) {
    for (const item of node) walkAdf(item, parts);
    return;
  }
  if (!node || typeof node !== 'object') return;
  if (typeof node.text === 'string') parts.push(node.text);
  if (Array.isArray(node.content)) {
    for (const child of node.content) walkAdf(child, parts);
  }
}

function textFromIssue(body) {
  const fields = body && body.fields && typeof body.fields === 'object' ? body.fields : {};
  return {
    summary: typeof fields.summary === 'string' ? fields.summary : '',
    description: flattenAdf(fields.description),
  };
}

async function customerText(key, issueBody) {
  if (issueBody && issueBody.fields) return textFromIssue(issueBody);
  const loaded = await appGet(
    route`/rest/api/3/issue/${key}?fields=summary,description`,
    { Accept: 'application/json' },
  );
  if (loaded.status < 200 || loaded.status >= 300 || !loaded.body || typeof loaded.body !== 'object') {
    return { error: `issue read failed (${loaded.status})` };
  }
  return textFromIssue(loaded.body);
}

async function runS3(key, issueBody) {
  let gapFillResult = { ok: false, error: 'not run', ms: 0 };
  let brief = { ok: false, error: 'not run', ms: 0 };
  try {
    const text = await customerText(key, issueBody);
    if (text.error) {
      gapFillResult = { ok: false, error: text.error, ms: 0 };
      brief = { ok: false, error: text.error, ms: 0 };
    } else {
      gapFillResult = await gapFill({ summary: text.summary, description: text.description });
      brief = gapFillResult.ok
        ? await briefWording(gapFillResult.facts)
        : { ok: false, error: gapFillResult.error || 'gap-fill failed', ms: 0 };
    }
  } catch (error) {
    const message = errorText(error);
    if (gapFillResult.error === 'not run') gapFillResult = { ok: false, error: message, ms: 0 };
    if (brief.error === 'not run') brief = { ok: false, error: message, ms: 0 };
  }
  console.log(JSON.stringify({ s3: true, key, gapFill: gapFillResult, brief }));
}

function safetyIssue(key) {
  return {
    fields: {
      project: { key: INV_PROJECT },
      issuetype: { name: 'Task' },
      summary: `Product safety review (S8 spike) for ${key}`,
      description: {
        type: 'doc',
        version: 1,
        content: [
          {
            type: 'paragraph',
            content: [{ type: 'text', text: 'Created by BatchShield trigger as app.' }],
          },
        ],
      },
    },
  };
}

async function runS8(key) {
  let createStatus = 0;
  let createBody = null;
  let invKey = null;
  let linkStatus = 0;
  let linkBody = null;
  try {
    const create = await appPost(route`/rest/api/3/issue`, safetyIssue(key));
    createStatus = create.status;
    createBody = create.body;
    if (create.body && typeof create.body === 'object' && typeof create.body.key === 'string') {
      invKey = create.body.key;
    }
    if (!invKey) {
      linkBody = 'create did not return an issue key';
    } else {
      try {
        await kvs.set(`spike:s8:${key}`, invKey);
      } catch (error) {
        console.log(JSON.stringify({ s8: true, key, storeError: errorText(error) }));
      }
      const link = await appPost(route`/rest/api/3/issueLink`, {
        type: { name: 'Relates' },
        inwardIssue: { key: invKey },
        outwardIssue: { key },
      });
      linkStatus = link.status;
      linkBody = link.body;
    }
  } catch (error) {
    const message = errorText(error);
    if (createStatus === 0 && createBody == null) createBody = message;
    if (linkBody == null) linkBody = message;
  }
  const createLog = { status: createStatus };
  if (invKey) createLog.key = invKey;
  else createLog.body = createBody;
  console.log(JSON.stringify({
    s8: true,
    key,
    create: createLog,
    link: { status: linkStatus, body: linkBody },
  }));
}

// Created events can be delivered more than once. The marker is written
// before the LLM calls and the INV issue so a redelivery does not duplicate them.
async function runCreatedSpikes(key, issueBody) {
  const marker = `spike:s3s8:${key}`;
  try {
    const seen = await kvs.get(marker);
    if (seen !== undefined && seen !== null) return;
    await kvs.set(marker, { at: new Date().toISOString() });
  } catch (error) {
    console.log(JSON.stringify({ s3s8: false, key, error: errorText(error) }));
    return;
  }
  await runS3(key, issueBody);
  await runS8(key);
}

function loggedValue(value) {
  if (value && typeof value === 'object' && !Array.isArray(value) && 'value' in value) {
    return value.value;
  }
  return value;
}

function bsFieldsFrom(issue) {
  const names = issue && issue.names && typeof issue.names === 'object' ? issue.names : {};
  const fields = issue && issue.fields && typeof issue.fields === 'object' ? issue.fields : {};
  const bsFields = {};
  for (const [fieldId, name] of Object.entries(names)) {
    if (typeof name === 'string' && name.startsWith('BS ')) {
      const raw = fields[fieldId];
      bsFields[name] = raw === undefined ? null : loggedValue(raw);
    }
  }
  return {
    created: fields.created === undefined ? null : fields.created,
    bsFields,
  };
}

function formList(body) {
  if (Array.isArray(body)) return body;
  if (body && typeof body === 'object') {
    if (Array.isArray(body.values)) return body.values;
    if (Array.isArray(body.forms)) return body.forms;
  }
  return [];
}

function formSummaries(body) {
  return formList(body).map((form) => ({
    id: form && typeof form === 'object' ? form.id : undefined,
    name: form && typeof form === 'object' ? form.name : undefined,
  }));
}

export async function onIssueEvent(event, context) {
  void context;
  try {
    const key = event && event.issue && event.issue.key;
    if (typeof key !== 'string' || !key.startsWith('RMA-')) return;

    let issueResult;
    try {
      issueResult = await appGet(
        route`/rest/api/3/issue/${key}?expand=names`,
        { Accept: 'application/json' },
      );
    } catch (error) {
      issueResult = { status: 0, body: errorText(error) };
    }

    const issueOk = issueResult.status >= 200
      && issueResult.status < 300
      && issueResult.body
      && typeof issueResult.body === 'object';
    const extracted = issueOk
      ? bsFieldsFrom(issueResult.body)
      : { created: null, bsFields: {} };

    const fieldLog = {
      eventType: event.eventType,
      key,
      receivedAt: new Date().toISOString(),
      created: extracted.created,
      bsFields: extracted.bsFields,
    };
    if (!issueOk) {
      fieldLog.issueStatus = issueResult.status;
      fieldLog.issueBody = issueResult.body;
    }
    console.log(JSON.stringify(fieldLog));

    let formsResult;
    try {
      formsResult = await appGet(route`/forms/issue/${key}/form`, FORMS_HEADERS);
    } catch (error) {
      formsResult = { status: 0, body: errorText(error) };
    }

    const formsOk = formsResult.status >= 200 && formsResult.status < 300;
    const formsLog = {
      key,
      formsStatus: formsResult.status,
      forms: formSummaries(formsResult.body),
    };
    if (!formsOk) formsLog.formsBody = formsResult.body;
    console.log(JSON.stringify(formsLog));

    if (event.eventType === 'avi:jira:created:issue') {
      await runCreatedSpikes(key, issueOk ? issueResult.body : null);
    }
  } catch (error) {
    console.log(JSON.stringify({
      eventType: event && event.eventType,
      error: errorText(error),
    }));
  }
}
