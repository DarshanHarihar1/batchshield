import api, { route } from '@forge/api';
import type { AsWho } from '../application/deps';
import type { CustomerRequestDraft } from '../application/demo-run';
import { RMA_REQUEST_TYPE_NAME, pickRequestIssueType } from '../application/demo-seed';
import type { PermissionGrant } from '../application/provision';
import type { RequestTypeInfo } from '../application/readiness';
import type { SavedFilter } from '../application/signal-filter';
import { isIntakeFormName } from '../setup/intake-form';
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

async function call(
  as: AsWho,
  method: string,
  path: RoutePath,
  payload?: unknown,
  headers?: Record<string, string>,
): Promise<{ status: number; body: unknown }> {
  const response = await client(as).requestJira(path, {
    method,
    headers: {
      Accept: 'application/json',
      ...(payload !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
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
  const portalId = idOf(value.portalId);
  return portalId ? { id, name, groupIds: groupIdsOf(value), portalId } : { id, name, groupIds: groupIdsOf(value) };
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
): Promise<{ serviceDeskId: string; requestTypeId: string; portalId?: string } | { error: string }> {
  const desk = await readServiceDesk(projectKey);
  if (!desk) return { error: `Could not read the service desk for ${projectKey}` };
  if (!desk.serviceDesk || !desk.serviceDeskId) return { error: `${projectKey} is not a service desk` };
  const match = desk.requestTypes.find((type) => type.name === RMA_REQUEST_TYPE_NAME);
  if (!match) return { error: `Request type ${RMA_REQUEST_TYPE_NAME} was not found` };
  // Portal URLs use the portal id, which can differ from the service desk id; request creation uses the service desk id.
  return { serviceDeskId: desk.serviceDeskId, requestTypeId: match.id, ...(match.portalId ? { portalId: match.portalId } : {}) };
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

type ProjectScreen = {
  screenId: string;
  tabs: { id: string; fieldIds: string[] }[];
};

/** Screens used by the project, with the fields on each tab. Null when the walk could not be read. */
async function loadProjectScreens(projectKey: string): Promise<ProjectScreen[] | null> {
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
    if (screenIds.size === 0) return null;
    const screens: ProjectScreen[] = [];
    for (const screenId of screenIds) {
      const tabs = await call('user', 'GET', route`/rest/api/3/screens/${screenId}/tabs`);
      if (!ok(tabs.status) || !Array.isArray(tabs.body)) return null;
      const parsed: ProjectScreen['tabs'] = [];
      for (const tab of tabs.body) {
        if (!isRecord(tab)) continue;
        const tabId = idOf(tab.id);
        if (!tabId) continue;
        const tabFields = await call('user', 'GET', route`/rest/api/3/screens/${screenId}/tabs/${tabId}/fields`);
        if (!ok(tabFields.status) || !Array.isArray(tabFields.body)) return null;
        const fieldIds: string[] = [];
        for (const field of tabFields.body) {
          if (!isRecord(field)) continue;
          const fieldId = idOf(field.id);
          if (fieldId) fieldIds.push(fieldId);
        }
        parsed.push({ id: tabId, fieldIds });
      }
      screens.push({ screenId, tabs: parsed });
    }
    return screens;
  } catch {
    return null;
  }
}

/** Field ids on the project screens. Null when the screens could not be read. */
export async function fieldsOnScreens(projectKey: string): Promise<string[] | null> {
  const screens = await loadProjectScreens(projectKey);
  if (!screens || screens.length === 0 || screens.length > 8) return null;
  if (screens.some((screen) => screen.tabs.length > 8)) return null;
  const fields = new Set<string>();
  for (const screen of screens) {
    for (const tab of screen.tabs) {
      for (const fieldId of tab.fieldIds) fields.add(fieldId);
    }
  }
  return [...fields];
}

/** Adds any missing field to the first tab of every screen the project uses. */
export async function addFieldsToProjectScreens(projectKey: string, fieldIds: string[]): Promise<number> {
  const wanted = fieldIds.filter((id) => id.length > 0);
  if (wanted.length === 0) return 0;
  const screens = await loadProjectScreens(projectKey);
  if (!screens || screens.length === 0) throw new Error(`Could not read the screens for ${projectKey}`);
  let added = 0;
  for (const screen of screens) {
    const tab = screen.tabs[0];
    if (!tab) throw new Error(`Screen ${screen.screenId} has no tab`);
    const present = new Set(screen.tabs.flatMap((item) => item.fieldIds));
    for (const fieldId of wanted) {
      if (present.has(fieldId)) continue;
      const got = await call('user', 'POST', route`/rest/api/3/screens/${screen.screenId}/tabs/${tab.id}/fields`, { fieldId });
      if (!ok(got.status)) throw fail(got.status, got.body);
      present.add(fieldId);
      added += 1;
    }
  }
  return added;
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
  const match = templates.find((template) => isIntakeFormName(formName(template)));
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

const SERVICE_TEMPLATE = 'com.atlassian.servicedesk:company-managed-general-service-project';
const BUSINESS_TEMPLATE = 'com.atlassian.jira-core-project-templates:jira-core-simplified-task-tracking';

export type JiraProjectInfo = {
  id: string;
  key: string;
  name: string;
  projectTypeKey: string;
  style: string;
};

function projectFrom(body: unknown, fallbackKey: string): JiraProjectInfo | null {
  if (!isRecord(body)) return null;
  const id = idOf(body.id);
  if (!id) return null;
  return {
    id,
    key: typeof body.key === 'string' ? body.key : fallbackKey,
    name: typeof body.name === 'string' ? body.name : '',
    projectTypeKey: typeof body.projectTypeKey === 'string' ? body.projectTypeKey : '',
    style: typeof body.style === 'string' ? body.style : '',
  };
}

export async function readProject(key: string): Promise<JiraProjectInfo | null> {
  const got = await call('user', 'GET', route`/rest/api/3/project/${key}`);
  if (got.status === 404) return null;
  if (!ok(got.status)) throw fail(got.status, got.body);
  const project = projectFrom(got.body, key);
  if (!project) throw new Error('project id missing');
  return project;
}

export async function createProject(input: {
  key: string;
  name: string;
  projectTypeKey: 'service_desk' | 'business';
  leadAccountId: string;
}): Promise<JiraProjectInfo> {
  const got = await call('user', 'POST', route`/rest/api/3/project`, {
    key: input.key,
    name: input.name,
    projectTypeKey: input.projectTypeKey,
    projectTemplateKey: input.projectTypeKey === 'service_desk' ? SERVICE_TEMPLATE : BUSINESS_TEMPLATE,
    leadAccountId: input.leadAccountId,
  });
  if (!ok(got.status)) throw fail(got.status, got.body);
  const created = projectFrom(got.body, input.key) ?? await readProject(input.key);
  if (!created) throw new Error(`Project ${input.key} was not created`);
  if (!created.style) {
    const read = await readProject(input.key);
    if (read) return read;
  }
  return created;
}

/** Deletes for good when the project is empty; otherwise moves it to the trash. */
export async function deleteProject(key: string): Promise<void> {
  // A trashed project keeps its key and name, so a later demo run could not create it again.
  const search = await call('user', 'POST', route`/rest/api/3/search/jql`, {
    jql: `project = "${key}"`,
    maxResults: 1,
    fields: ['id'],
  });
  if (search.status === 400 || search.status === 404) return;
  if (!ok(search.status)) throw fail(search.status, search.body);
  const empty = isRecord(search.body) && Array.isArray(search.body.issues) && search.body.issues.length === 0;
  const undo = empty ? 'false' : 'true';
  const got = await call('user', 'DELETE', route`/rest/api/3/project/${key}?enableUndo=${undo}`);
  if (got.status === 404 || ok(got.status)) return;
  throw fail(got.status, got.body);
}

/** Brings a trashed project back. Null when there is nothing to restore. */
export async function restoreProject(key: string): Promise<JiraProjectInfo | null> {
  const got = await call('user', 'POST', route`/rest/api/3/project/${key}/restore`);
  if (got.status === 400 || got.status === 404) return null;
  if (!ok(got.status)) throw fail(got.status, got.body);
  return readProject(key);
}

export type JiraFieldInfo = { id: string; name: string; customType: string };

function fieldFrom(value: unknown): JiraFieldInfo | undefined {
  if (!isRecord(value) || typeof value.name !== 'string') return undefined;
  const id = idOf(value.id);
  if (!id) return undefined;
  const schema = isRecord(value.schema) ? value.schema : undefined;
  const customType = schema && typeof schema.custom === 'string' ? schema.custom : '';
  return { id, name: value.name, customType };
}

export async function listFieldsAsUser(): Promise<JiraFieldInfo[]> {
  // /field is cached and misses fields created moments ago; /field/search does not.
  const fields: JiraFieldInfo[] = [];
  for (let startAt = 0, page = 0; page < 50; page++) {
    const got = await call('user', 'GET', route`/rest/api/3/field/search?type=custom&startAt=${startAt}&maxResults=${50}`);
    if (!ok(got.status)) throw fail(got.status, got.body);
    const values = valuesOf(got.body);
    for (const field of values) {
      const parsed = fieldFrom(field);
      if (parsed) fields.push(parsed);
    }
    if (values.length === 0 || (isRecord(got.body) && got.body.isLast === true)) break;
    startAt += values.length;
  }
  return fields;
}

export async function createCustomField(name: string, type: string, searcherKey: string): Promise<JiraFieldInfo> {
  const got = await call('user', 'POST', route`/rest/api/3/field`, { name, type, searcherKey });
  if (!ok(got.status)) throw fail(got.status, got.body);
  const field = fieldFrom(got.body);
  if (!field) throw new Error(`Field ${name} was not created`);
  if (!field.customType) field.customType = type;
  return field;
}

async function optionValues(fieldId: string, contextId: string): Promise<string[]> {
  const values: string[] = [];
  let startAt = 0;
  for (let page = 0; page < 20; page++) {
    const got = await call(
      'user',
      'GET',
      route`/rest/api/3/field/${fieldId}/context/${contextId}/option?startAt=${startAt}&maxResults=${100}`,
    );
    if (!ok(got.status)) throw fail(got.status, got.body);
    const pageValues = valuesOf(got.body);
    for (const option of pageValues) {
      if (isRecord(option) && typeof option.value === 'string') values.push(option.value);
    }
    const isLast = isRecord(got.body) && got.body.isLast === true;
    if (isLast || pageValues.length === 0) break;
    startAt += pageValues.length;
  }
  return values;
}

async function firstContextId(fieldId: string): Promise<string> {
  const got = await call('user', 'GET', route`/rest/api/3/field/${fieldId}/context?startAt=${0}&maxResults=${50}`);
  if (!ok(got.status)) throw fail(got.status, got.body);
  const first = valuesOf(got.body).find((item) => isRecord(item) && idOf(item.id));
  if (isRecord(first)) return idOf(first.id);
  const created = await call('user', 'POST', route`/rest/api/3/field/${fieldId}/context`, {
    name: 'BatchShield',
    issueTypeIds: [],
    projectIds: [],
  });
  if (!ok(created.status)) throw fail(created.status, created.body);
  const id = isRecord(created.body) ? idOf(created.body.id) : '';
  if (!id) throw new Error('field context was not created');
  return id;
}

export async function fieldOptionValues(fieldId: string): Promise<string[]> {
  const got = await call('user', 'GET', route`/rest/api/3/field/${fieldId}/context?startAt=${0}&maxResults=${50}`);
  if (got.status === 404) return [];
  if (!ok(got.status)) throw fail(got.status, got.body);
  const first = valuesOf(got.body).find((item) => isRecord(item) && idOf(item.id));
  if (!isRecord(first)) return [];
  return optionValues(fieldId, idOf(first.id));
}

export async function addFieldOptions(fieldId: string, options: string[]): Promise<void> {
  if (options.length === 0) return;
  const contextId = await firstContextId(fieldId);
  const got = await call('user', 'POST', route`/rest/api/3/field/${fieldId}/context/${contextId}/option`, {
    options: options.map((value) => ({ value })),
  });
  if (!ok(got.status)) throw fail(got.status, got.body);
}

export async function projectIssueTypes(projectId: string): Promise<{ id: string; name: string; subtask: boolean }[]> {
  const got = await call('user', 'GET', route`/rest/api/3/issuetype/project?projectId=${projectId}`);
  if (!ok(got.status) || !Array.isArray(got.body)) throw fail(got.status, got.body);
  const types: { id: string; name: string; subtask: boolean }[] = [];
  for (const item of got.body) {
    if (!isRecord(item)) continue;
    const id = idOf(item.id);
    const name = typeof item.name === 'string' ? item.name : '';
    if (!id || !name) continue;
    types.push({ id, name, subtask: item.subtask === true });
  }
  return types;
}

export async function createRequestType(
  serviceDeskId: string,
  issueTypeId: string,
): Promise<{ id: string; name: string }> {
  const got = await call('user', 'POST', route`/rest/servicedeskapi/servicedesk/${serviceDeskId}/requesttype`, {
    name: RMA_REQUEST_TYPE_NAME,
    description: 'Return a faulty unit',
    issueTypeId,
  }, { 'X-ExperimentalApi': 'opt-in' });
  if (!ok(got.status) || !isRecord(got.body)) throw fail(got.status, got.body);
  const id = idOf(got.body.id);
  const name = typeof got.body.name === 'string' ? got.body.name : RMA_REQUEST_TYPE_NAME;
  if (!id) throw new Error('Request type was not created');
  return { id, name };
}

export async function ensureServiceRequestType(projectKey: string): Promise<void> {
  const desk = await readServiceDesk(projectKey);
  if (!desk || !desk.serviceDesk || !desk.serviceDeskId) throw new Error(`${projectKey} is not a service desk`);
  if (desk.requestTypes.some((type) => type.name === RMA_REQUEST_TYPE_NAME)) return;
  const project = await readProject(projectKey);
  if (!project) throw new Error(`Project ${projectKey} was not found`);
  const issueType = pickRequestIssueType(await projectIssueTypes(project.id));
  if (!issueType) throw new Error(`No request issue type in ${projectKey}`);
  await createRequestType(desk.serviceDeskId, issueType.id);
}

function groupFrom(value: unknown): { name: string; groupId: string } | undefined {
  if (!isRecord(value) || typeof value.name !== 'string' || value.name.length === 0) return undefined;
  const groupId = typeof value.groupId === 'string' ? value.groupId : '';
  return { name: value.name, groupId };
}

async function findGroup(name: string): Promise<{ name: string; groupId: string } | undefined> {
  const got = await call('user', 'GET', route`/rest/api/3/group/bulk?groupName=${name}`);
  if (!ok(got.status)) throw fail(got.status, got.body);
  const match = valuesOf(got.body).map(groupFrom).find((group) => group?.name === name);
  return match;
}

export async function ensureGroup(name: string): Promise<{ name: string; groupId: string; created: boolean }> {
  const existing = await findGroup(name);
  if (existing) return { ...existing, created: false };
  const got = await call('user', 'POST', route`/rest/api/3/group`, { name });
  if (!ok(got.status)) {
    const again = await findGroup(name);
    if (again) return { ...again, created: false };
    throw fail(got.status, got.body);
  }
  const created = groupFrom(got.body) ?? await findGroup(name);
  if (!created) throw new Error(`Group ${name} was not created`);
  return { ...created, created: true };
}

export async function listProjectRoles(): Promise<{ id: string; name: string }[]> {
  const got = await call('user', 'GET', route`/rest/api/3/role`);
  if (!ok(got.status)) throw fail(got.status, got.body);
  const list = Array.isArray(got.body) ? got.body : valuesOf(got.body);
  const roles: { id: string; name: string }[] = [];
  for (const item of list) {
    // Roles with a scope belong to one team-managed project and cannot go in a permission scheme.
    if (!isRecord(item) || item.scope) continue;
    const id = idOf(item.id);
    const name = typeof item.name === 'string' ? item.name : '';
    if (id && name) roles.push({ id, name });
  }
  return roles;
}

function grantsFrom(body: unknown): PermissionGrant[] {
  if (!isRecord(body) || !Array.isArray(body.permissions)) return [];
  const grants: PermissionGrant[] = [];
  for (const item of body.permissions) {
    if (!isRecord(item) || typeof item.permission !== 'string' || !isRecord(item.holder)) continue;
    const type = item.holder.type;
    if (type !== 'projectRole' && type !== 'group' && type !== 'user') continue;
    const parameter = typeof item.holder.parameter === 'string' ? item.holder.parameter : idOf(item.holder.parameter);
    if (!parameter) continue;
    const value = typeof item.holder.value === 'string' ? item.holder.value : '';
    grants.push({
      permission: item.permission,
      holder: value ? { type, parameter, value } : { type, parameter },
    });
  }
  return grants;
}

// Jira rejects a holder with both `parameter` and `value`, and reads users only from `parameter`.
function holderBody(holder: PermissionGrant['holder']): { type: string; parameter: string } {
  return { type: holder.type, parameter: holder.parameter };
}

export async function listPermissionSchemes(): Promise<{ id: string; name: string; grants: PermissionGrant[] }[]> {
  const got = await call('user', 'GET', route`/rest/api/3/permissionscheme?expand=${'all'}`);
  if (!ok(got.status) || !isRecord(got.body)) throw fail(got.status, got.body);
  const list = Array.isArray(got.body.permissionSchemes) ? got.body.permissionSchemes : valuesOf(got.body);
  const schemes: { id: string; name: string; grants: PermissionGrant[] }[] = [];
  for (const item of list) {
    if (!isRecord(item)) continue;
    const id = idOf(item.id);
    const name = typeof item.name === 'string' ? item.name : '';
    if (!id || !name) continue;
    schemes.push({ id, name, grants: grantsFrom(item) });
  }
  return schemes;
}

export async function createPermissionScheme(name: string, grants: PermissionGrant[]): Promise<{ id: string }> {
  const got = await call('user', 'POST', route`/rest/api/3/permissionscheme`, {
    name,
    description: 'Restricted BatchShield investigations.',
    permissions: grants.map((grant) => ({ permission: grant.permission, holder: holderBody(grant.holder) })),
  });
  if (!ok(got.status) || !isRecord(got.body)) throw fail(got.status, got.body);
  const id = idOf(got.body.id);
  if (!id) throw new Error('Permission scheme was not created');
  return { id };
}

export async function addPermissionGrant(schemeId: string, grant: PermissionGrant): Promise<void> {
  const got = await call('user', 'POST', route`/rest/api/3/permissionscheme/${schemeId}/permission`, {
    permission: grant.permission,
    holder: holderBody(grant.holder),
  });
  if (got.status === 400) {
    const detail = errorDetail(got.body).toLowerCase();
    if (detail.includes('already') || detail.includes('same permission')) return;
  }
  if (!ok(got.status)) throw fail(got.status, got.body);
}

export async function assignedPermissionScheme(projectKey: string): Promise<string | null> {
  const got = await call('user', 'GET', route`/rest/api/3/project/${projectKey}/permissionscheme`);
  if (got.status === 404) return null;
  if (!ok(got.status) || !isRecord(got.body)) throw fail(got.status, got.body);
  return idOf(got.body.id) || null;
}

export async function assignPermissionScheme(projectKey: string, schemeId: string): Promise<void> {
  const id = /^\d+$/.test(schemeId) ? Number(schemeId) : schemeId;
  const got = await call('user', 'PUT', route`/rest/api/3/project/${projectKey}/permissionscheme`, { id });
  if (!ok(got.status)) throw fail(got.status, got.body);
}
