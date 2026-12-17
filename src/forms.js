import api, { route } from '@forge/api';

// Forms REST calls 412 without this header. Required on every call.
const FORMS_HEADERS = {
  'X-ExperimentalApi': 'opt-in',
  'Content-Type': 'application/json',
  Accept: 'application/json',
};

const FORM_NAME = 'BatchShield RMA intake (S7)';
const PROJECT_KEY = 'RMA';
const REQUEST_TYPE_ID = 323;
const DEFAULT_PROJECT_KEYS = ['RMA', 'CLSD'];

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

// List payloads are an array, or an object wrapping one. Anything else is unknown.
function templatesFrom(body) {
  if (Array.isArray(body)) return body;
  if (body && typeof body === 'object') {
    if (Array.isArray(body.values)) return body.values;
    if (Array.isArray(body.forms)) return body.forms;
  }
  return null;
}

function templateName(template) {
  if (!template || typeof template !== 'object') return '';
  if (typeof template.name === 'string') return template.name;
  const nested = template.design && template.design.settings && template.design.settings.name;
  return typeof nested === 'string' ? nested : '';
}

export async function formsCall(method, path, body) {
  try {
    const options = { method, headers: FORMS_HEADERS };
    if (body !== undefined) {
      options.body = JSON.stringify(body);
    }
    const response = await api.asUser().requestJira(path, options);
    const text = await response.text();
    return { status: response.status, body: parseBody(text) };
  } catch (error) {
    console.log('formsCall failed', method, errorText(error));
    return { status: 0, body: errorText(error) };
  }
}

export async function inspectForms(projectKeys = DEFAULT_PROJECT_KEYS) {
  const keys = Array.isArray(projectKeys) ? projectKeys : DEFAULT_PROJECT_KEYS;
  const lists = {};
  let sample = null;

  for (const key of keys) {
    const list = await formsCall('GET', route`/forms/project/${key}/form`);
    lists[key] = list;
    if (sample !== null) continue;

    const templates = templatesFrom(list.body);
    const first = Array.isArray(templates)
      ? templates.find((template) => template && template.id != null)
      : null;
    if (!first) continue;

    let detail;
    try {
      detail = await formsCall('GET', route`/forms/project/${key}/form/${String(first.id)}`);
    } catch (error) {
      sample = { status: 0, body: errorText(error) };
      continue;
    }

    if (detail.body && typeof detail.body === 'object' && Object.prototype.hasOwnProperty.call(detail.body, 'design')) {
      sample = detail.body.design;
    } else {
      sample = detail;
    }
  }

  return { lists, sample };
}

// Layout node shape is the best known ProForma ADF extension. Unverified until inspectForms.
function s7FormRequest() {
  const question = (id) => ({
    type: 'extension',
    attrs: {
      extensionType: 'com.thinktilt.proforma',
      extensionKey: 'question',
      parameters: { id },
    },
  });

  return {
    design: {
      settings: {
        name: FORM_NAME,
        submit: { lock: false, pdf: false },
      },
      questions: {
        1: {
          type: 'ts',
          label: 'Serial number',
          jiraField: 'customfield_10844',
          validation: { rq: true },
        },
        2: {
          type: 'cs',
          label: 'Fault code',
          jiraField: 'customfield_10845',
          choices: [
            { id: '10503', label: 'F01 No power' },
            { id: '10504', label: 'F02 Overheat' },
            { id: '10505', label: 'F03 Boot loop' },
          ],
          validation: { rq: true },
        },
      },
      sections: {},
      conditions: {},
      layout: [
        {
          version: 1,
          type: 'doc',
          content: [question(1), question(2)],
        },
      ],
    },
    publish: {
      portal: {
        portalRequestTypeIds: [REQUEST_TYPE_ID],
        submitOnCreate: true,
        validateOnCreate: true,
      },
      jira: {
        issueCreateRequestTypeIds: [REQUEST_TYPE_ID],
        issueCreateIssueTypeIds: [],
        recommendedIssueRequestTypeIds: [],
        submitOnCreate: true,
        validateOnCreate: true,
      },
    },
  };
}

export async function createS7Form() {
  const list = await formsCall('GET', route`/forms/project/${PROJECT_KEY}/form`);
  const templates = templatesFrom(list.body);
  if (!Array.isArray(templates)) {
    return list;
  }
  const existing = templates.find((template) => templateName(template) === FORM_NAME);
  if (existing) return existing;

  // 4xx body is the Forms error payload, unchanged.
  return formsCall('POST', route`/forms/project/${PROJECT_KEY}/form`, s7FormRequest());
}
