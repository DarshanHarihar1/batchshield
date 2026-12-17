import api, { route } from '@forge/api';
import type { AsWho } from '../application/deps';
import type { CustomerRequestDraft } from '../application/demo-run';
import { RMA_REQUEST_TYPE_NAME } from '../application/demo-seed';
import type { RequestTypeInfo } from '../application/readiness';
import type { SavedFilter } from '../application/signal-filter';
import { INTAKE_FORM_NAME } from '../setup/intake-form';
// @ts-ignore -- plain JS module
import { formsCall } from '../forms.js';

type RoutePath = ReturnType<typeof route>;

type DeskInfo = {
  serviceDesk: boolean;
  serviceDeskId: string;
  requestTypes: RequestTypeInfo[];
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function parseBody(text: string): unknown {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function errorDetail(body: unknown): string {
  if (!isRecord(body)) return '';
  const parts: string[] = [];
  if (Array.isArray(body.errorMessages)) {
    parts.push(...body.errorMessages.filter((item): item is string => typeof item === 'string'));
  }
  if (typeof body.errorMessage === 'string') parts.push(body.errorMessage);
  if (isRecord(body.errors)) {
    for (const [field, text] of Object.entries(body.errors)) {
      if (typeof text === 'string') parts.push(`${field}: ${text}`);
    }
  }
  return parts.join('; ');
}

function idOf(value: unknown): string {
  if (typeof value === 'string' && value.length > 0) return value;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return '';
}

function client(as: AsWho) {
  return as === 'app' ? api.asApp() : api.asUser();
}

async function call(as: AsWho, method: string, path: RoutePath, payload?: unknown): Promise<{ status: number; body: unknown }> {
  const response = await client(as).requestJira(path, {
    method,
    headers: {
      Accept: 'application/json',
      ...(payload !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(payload !== undefined ? { body: JSON.stringify(payload) } : {}),
  });
  const text = await response.text();
  return { status: response.status, body: parseBody(text) };
}

function ok(status: number): boolean {
  return status >= 200 && status < 300;
}

function fail(status: number, body: unknown): Error {
  const detail = errorDetail(body);
  return new Error(detail ? `Jira ${status}: ${detail}` : `Jira ${status}`);
}

function jqlString(value: string): string {
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

function adfText(node: unknown): string {
  if (typeof node === 'string') return node;
  if (typeof node === 'number' && Number.isFinite(node)) return String(node);
  if (Array.isArray(node)) return node.map((child) => adfText(child)).join('');
  if (!isRecord(node)) return '';
  if (node.type === 'text' && typeof node.text === 'string') return node.text;
  if (!Array.isArray(node.content)) return '';
  const children = node.content.map((child) => adfText(child));
  if (node.type === 'paragraph' || node.type === 'heading') return children.join('');
  return children.join('\n');
}

function valuesOf(body: unknown): unknown[] {
  if (Array.isArray(body)) return body;
  if (isRecord(body) && Array.isArray(body.values)) return body.values;
  return [];
}

function groupIdsOf(value: Record<string, unknown>): string[] {
  const ids: string[] = [];
  if (Array.isArray(value.groupIds)) {
    for (const item of value.groupIds) {
      const id = idOf(item);
      if (id) ids.push(id);
    }
  }
  if (Array.isArray(value.groups)) {
    for (const item of value.groups) {
      if (!isRecord(item)) continue;
      const id = idOf(item.id) || idOf(item.groupId);
      if (id) ids.push(id);
    }
  }
  return [...new Set(ids)];
}

function requestTypeFrom(value: Record<string, unknown>): RequestTypeInfo | undefined {
  const id = idOf(value.id);
  const name = typeof value.name === 'string' ? value.name : '';
  if (!id || !name) return undefined;
  return { id, name, groupIds: groupIdsOf(value) };
}

function groupsPresent(value: Record<string, unknown>): boolean {
  return Array.isArray(value.groupIds) || Array.isArray(value.groups);
}

async function listRequestTypes(serviceDeskId: string): Promise<RequestTypeInfo[]> {
  const types: RequestTypeInfo[] = [];
  let start = 0;
  for (let page = 0; page < 10; page++) {
    const got = await call(
      'user',
      'GET',
      route`/rest/servicedeskapi/servicedesk/${serviceDeskId}/requesttype?start=${start}&limit=${100}`,
    );
    if (!ok(got.status)) return types;
    const values = valuesOf(got.body);
    for (const value of values) {
      if (!isRecord(value)) continue;
      const type = requestTypeFrom(value);
      if (!type) continue;
      if (!groupsPresent(value) && type.name === RMA_REQUEST_TYPE_NAME) {
        const detail = await call(
          'user',
          'GET',
          route`/rest/servicedeskapi/servicedesk/${serviceDeskId}/requesttype/${type.id}`,
        );
        if (ok(detail.status) && isRecord(detail.body)) type.groupIds = groupIdsOf(detail.body);
      }
      types.push(type);
    }
    const isLast = isRecord(got.body) && got.body.isLast === true;
    if (isLast || values.length < 100) break;
    start += values.length;
  }
  return types;
}

/** Service desk and its request types. Null when the read failed. 404 is not a service desk. */
export async function readServiceDesk(projectKey: string): Promise<DeskInfo | null> {
  try {
    const got = await call('user', 'GET', route`/rest/servicedeskapi/servicedesk/projectKey:${projectKey}`);
    if (got.status === 404) return { serviceDesk: false, serviceDeskId: '', requestTypes: [] };
    if (!ok(got.status) || !isRecord(got.body)) return null;
    const serviceDeskId = idOf(got.body.id);
    if (!serviceDeskId) return { serviceDesk: true, serviceDeskId: '', requestTypes: [] };
    const requestTypes = await listRequestTypes(serviceDeskId);
    return { serviceDesk: true, serviceDeskId, requestTypes };
  } catch {
    return null;
  }
}

export async function serviceDeskForDemo(
  projectKey: string,
): Promise<{ serviceDeskId: string; requestTypeId: string } | { error: string }> {
  const desk = await readServiceDesk(projectKey);
  if (!desk) return { error: `Could not read the service desk for ${projectKey}` };
  if (!desk.serviceDesk || !desk.serviceDeskId) return { error: `${projectKey} is not a service desk` };
  const match = desk.requestTypes.find((type) => type.name === RMA_REQUEST_TYPE_NAME);
  if (!match) return { error: `Request type ${RMA_REQUEST_TYPE_NAME} was not found` };
  return { serviceDeskId: desk.serviceDeskId, requestTypeId: match.id };
}

function screenIdsOf(body: unknown): string[] {
  const ids: string[] = [];
  for (const value of valuesOf(body)) {
    if (!isRecord(value) || !isRecord(value.screens)) continue;
    for (const key of ['default', 'edit', 'create', 'view']) {
      const id = idOf(value.screens[key]);
      if (id) ids.push(id);
    }
  }
  return ids;
}

/** Field ids on the project screens. Null when the screens could not be read. */
export async function fieldsOnScreens(projectKey: string): Promise<string[] | null> {
  try {
    const project = await call('user', 'GET', route`/rest/api/3/project/${projectKey}`);
    if (!ok(project.status) || !isRecord(project.body)) return null;
    const projectId = idOf(project.body.id);
    if (!projectId) return null;
    const assigned = await call('user', 'GET', route`/rest/api/3/issuetypescreenscheme/project?projectId=${projectId}`);
    if (!ok(assigned.status)) return null;
    const scheme = valuesOf(assigned.body).find((value) => isRecord(value) && isRecord(value.issueTypeScreenScheme));
    const schemeId = isRecord(scheme) && isRecord(scheme.issueTypeScreenScheme) ? idOf(scheme.issueTypeScreenScheme.id) : '';
    if (!schemeId) return null;
    const mapping = await call(
      'user',
      'GET',
      route`/rest/api/3/issuetypescreenscheme/mapping?issueTypeScreenSchemeId=${schemeId}`,
    );
    if (!ok(mapping.status)) return null;
    const screenSchemeIds = [...new Set(valuesOf(mapping.body).map((value) => isRecord(value) ? idOf(value.screenSchemeId) : '').filter((id) => id.length > 0))];
    if (screenSchemeIds.length === 0) return null;
    const screenIds = new Set<string>();
    for (const id of screenSchemeIds) {
      const schemeBody = await call('user', 'GET', route`/rest/api/3/screenscheme?id=${id}`);
      if (!ok(schemeBody.status)) return null;
      for (const screenId of screenIdsOf(schemeBody.body)) screenIds.add(screenId);
    }
    if (screenIds.size === 0 || screenIds.size > 8) return null;
    const fields = new Set<string>();
    for (const screenId of screenIds) {
      const tabs = await call('user', 'GET', route`/rest/api/3/screens/${screenId}/tabs`);
      if (!ok(tabs.status) || !Array.isArray(tabs.body)) return null;
      if (tabs.body.length > 8) return null;
      for (const tab of tabs.body) {
        if (!isRecord(tab)) continue;
        const tabId = idOf(tab.id);
        if (!tabId) continue;
        const tabFields = await call('user', 'GET', route`/rest/api/3/screens/${screenId}/tabs/${tabId}/fields`);
        if (!ok(tabFields.status) || !Array.isArray(tabFields.body)) return null;
        for (const field of tabFields.body) {
          if (!isRecord(field)) continue;
          const fieldId = idOf(field.id);
          if (fieldId) fields.add(fieldId);
        }
      }
    }
    return [...fields];
  } catch {
    return null;
  }
}

function formName(template: unknown): string {
  if (!isRecord(template)) return '';
  if (typeof template.name === 'string') return template.name;
  const design = isRecord(template.design) ? template.design : undefined;
  const settings = design && isRecord(design.settings) ? design.settings : undefined;
  return settings && typeof settings.name === 'string' ? settings.name : '';
}

function formId(template: unknown): string {
  if (!isRecord(template)) return '';
  return idOf(template.id);
}

function templatesFrom(body: unknown): unknown[] {
  if (Array.isArray(body)) return body;
  if (!isRecord(body)) return [];
  if (Array.isArray(body.values)) return body.values;
  if (Array.isArray(body.forms)) return body.forms;
  return [];
}

function publishCovers(node: unknown, requestTypeId: string): boolean {
  if (Array.isArray(node)) return node.some((item) => String(item) === requestTypeId || publishCovers(item, requestTypeId));
  if (!isRecord(node)) return false;
  return Object.values(node).some((value) => publishCovers(value, requestTypeId));
}

/** True when the intake form is published to this request type. */
export async function intakeFormCovers(projectKey: string, requestTypeId: string): Promise<boolean> {
  const list = await formsCall('GET', route`/forms/project/${projectKey}/form`);
  if (!list || !ok(list.status)) return false;
  const templates = templatesFrom(list.body);
  const match = templates.find((template) => formName(template) === INTAKE_FORM_NAME);
  if (!match) return false;
  const publish = isRecord(match) ? match.publish : undefined;
  if (publishCovers(publish, requestTypeId)) return true;
  const id = formId(match);
  if (!id) return false;
  const detail = await formsCall('GET', route`/forms/project/${projectKey}/form/${id}`);
  if (!detail || !ok(detail.status) || !isRecord(detail.body)) return false;
  return publishCovers(detail.body.publish, requestTypeId);
}

export async function appCanCreateIssues(projectKey: string): Promise<boolean> {
  try {
    const got = await call('app', 'GET', route`/rest/api/3/mypermissions?permissions=CREATE_ISSUES&projectKey=${projectKey}`);
    if (!ok(got.status) || !isRecord(got.body) || !isRecord(got.body.permissions)) return false;
    const create = got.body.permissions.CREATE_ISSUES;
    return isRecord(create) && create.havePermission === true;
  } catch {
    return false;
  }
}

/** Null when the account's groups could not be read. */
export async function accountGroups(accountId: string): Promise<string[] | null> {
  if (!accountId) return null;
  try {
    const got = await call('user', 'GET', route`/rest/api/3/user/groups?accountId=${accountId}`);
    if (!ok(got.status)) return null;
    const list = Array.isArray(got.body) ? got.body : [];
    const names: string[] = [];
    for (const item of list) {
      if (isRecord(item) && typeof item.name === 'string' && item.name.length > 0) names.push(item.name);
    }
    return names;
  } catch {
    return null;
  }
}

export async function createCustomerRequest(draft: CustomerRequestDraft): Promise<{ id: string; key: string }> {
  const got = await call('user', 'POST', route`/rest/servicedeskapi/request`, {
    serviceDeskId: draft.serviceDeskId,
    requestTypeId: draft.requestTypeId,
    // The request type exposes only Summary; its intake form carries the rest. Set them by issue edit.
    requestFieldValues: { summary: draft.summary },
  });
  if (!ok(got.status)) throw fail(got.status, got.body);
  if (!isRecord(got.body)) throw new Error('Jira request create returned no issue');
  const id = idOf(got.body.issueId) || idOf(got.body.id);
  const key = typeof got.body.issueKey === 'string' ? got.body.issueKey : typeof got.body.key === 'string' ? got.body.key : '';
  if (!id || !key) throw new Error('Jira request create returned no issue');
  const description = {
    type: 'doc',
    version: 1,
    content: draft.description.split('\n').map((line) => ({ type: 'paragraph', content: [{ type: 'text', text: line }] })),
  };
  const edited = await call('user', 'PUT', route`/rest/api/3/issue/${id}`, {
    fields: { description, labels: draft.labels, ...draft.fields },
  });
  if (!ok(edited.status)) throw fail(edited.status, edited.body);
  return { id, key };
}

/** Issue already written for this demo marker, if the search can see it. */
export async function findDemoRequest(
  projectKey: string,
  runId: string,
  marker: string,
): Promise<{ id: string; key: string } | undefined> {
  const jql = `project = ${jqlString(projectKey)} AND labels = "bs-demo" AND text ~ ${jqlString(runId)}`;
  let token = '';
  for (let page = 0; page < 5; page++) {
    const got = await call('user', 'POST', route`/rest/api/3/search/jql`, {
      jql,
      maxResults: 50,
      fields: ['description'],
      ...(token ? { nextPageToken: token } : {}),
    });
    if (!ok(got.status)) throw fail(got.status, got.body);
    const issues = isRecord(got.body) && Array.isArray(got.body.issues) ? got.body.issues : [];
    for (const issue of issues) {
      if (!isRecord(issue)) continue;
      const id = idOf(issue.id);
      const key = typeof issue.key === 'string' ? issue.key : '';
      const fields = isRecord(issue.fields) ? issue.fields : {};
      if (id && key && adfText(fields.description).includes(marker)) return { id, key };
    }
    const next = isRecord(got.body) && typeof got.body.nextPageToken === 'string' ? got.body.nextPageToken : '';
    const isLast = isRecord(got.body) && got.body.isLast === true;
    if (isLast || !next || next === token) return undefined;
    token = next;
  }
  throw new Error('demo request search did not finish');
}

export async function deleteIssue(as: AsWho, issueId: string): Promise<void> {
  const got = await call(as, 'DELETE', route`/rest/api/3/issue/${issueId}`);
  if (got.status === 404 || ok(got.status)) return;
  throw fail(got.status, got.body);
}

function filterFrom(value: unknown, fallbackJql: string): SavedFilter | undefined {
  if (!isRecord(value)) return undefined;
  const id = idOf(value.id);
  const name = typeof value.name === 'string' ? value.name : '';
  if (!id || !name) return undefined;
  const jql = typeof value.jql === 'string' ? value.jql : fallbackJql;
  return { id, name, jql };
}

export async function findFilters(name: string): Promise<SavedFilter[]> {
  const got = await call('user', 'GET', route`/rest/api/3/filter/search?filterName=${name}&expand=jql`);
  if (!ok(got.status)) throw fail(got.status, got.body);
  return valuesOf(got.body).map((value) => filterFrom(value, '')).filter((filter): filter is SavedFilter => !!filter);
}

export async function createFilter(name: string, jql: string): Promise<SavedFilter> {
  const got = await call('user', 'POST', route`/rest/api/3/filter`, { name, jql });
  if (!ok(got.status)) throw fail(got.status, got.body);
  const filter = filterFrom(got.body, jql);
  if (!filter) throw new Error('Jira filter create returned no id');
  return filter;
}

export async function updateFilter(id: string, name: string, jql: string): Promise<SavedFilter> {
  const got = await call('user', 'PUT', route`/rest/api/3/filter/${id}`, { name, jql });
  if (!ok(got.status)) throw fail(got.status, got.body);
  const filter = filterFrom(got.body, jql);
  if (!filter) return { id, name, jql };
  return filter;
}
