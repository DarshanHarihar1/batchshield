import api, { route } from '@forge/api';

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
  } catch (error) {
    console.log(JSON.stringify({
      eventType: event && event.eventType,
      error: errorText(error),
    }));
  }
}
