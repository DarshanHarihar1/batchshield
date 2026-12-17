import api, { route } from '@forge/api';
import type { FieldMapping } from '../../../../packages/core/src/index';

type IssueReadConfig = {
  mapping: FieldMapping;
  requestTypeFieldId?: string;
};

function parseBody(text: string): unknown {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function errorDetail(body: unknown): string {
  if (!body || typeof body !== 'object') return '';
  const messages = (body as { errorMessages?: unknown }).errorMessages;
  if (!Array.isArray(messages)) return '';
  return messages.filter((item): item is string => typeof item === 'string').join('; ');
}

function httpError(status: number, body: unknown): Error {
  const detail = errorDetail(body);
  return new Error(detail ? `Jira ${status}: ${detail}` : `Jira ${status}`);
}

async function jiraGet(as: 'app' | 'user', path: ReturnType<typeof route>): Promise<{ status: number; body: unknown }> {
  const client = as === 'app' ? api.asApp() : api.asUser();
  const response = await client.requestJira(path, {
    method: 'GET',
    headers: { Accept: 'application/json' },
  });
  const text = await response.text();
  return { status: response.status, body: parseBody(text) };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function valuesOf(body: unknown): unknown[] {
  if (Array.isArray(body)) return body;
  if (isRecord(body) && Array.isArray(body.values)) return body.values;
  return [];
}

function pageDone(body: unknown, count: number, startAt: number): boolean {
  if (!isRecord(body)) return true;
  if (body.isLast === true) return true;
  if (count === 0) return true;
  if (typeof body.total === 'number') return startAt + count >= body.total;
  return false;
}

/**
 * Issue JSON for intake. 404 is null so the caller can say NOT_FOUND.
 * Other failures throw; the trigger logs them.
 */
export async function readIssueForIntake(issueIdOrKey: string, config: IssueReadConfig): Promise<any | null> {
  const fieldIds = new Set<string>(['summary', 'description', 'created', 'project']);
  for (const fieldId of Object.values(config.mapping.fields)) {
    if (typeof fieldId === 'string' && fieldId.length > 0) fieldIds.add(fieldId);
  }
  if (config.requestTypeFieldId) fieldIds.add(config.requestTypeFieldId);
  const fields = [...fieldIds].join(',');
  const got = await jiraGet(
    'app',
    route`/rest/api/3/issue/${issueIdOrKey}?fields=${fields}&expand=names`,
  );
  if (got.status === 404) return null;
  if (got.status < 200 || got.status >= 300) throw httpError(got.status, got.body);
  if (!isRecord(got.body)) throw new Error(`Jira ${got.status}: issue body was not an object`);
  return got.body;
}

/** Exact field name → id. First match wins when Jira has duplicates. */
export async function findFieldIdsByName(names: string[]): Promise<Record<string, string>> {
  const got = await jiraGet('app', route`/rest/api/3/field`);
  if (got.status < 200 || got.status >= 300) throw httpError(got.status, got.body);
  const wanted = new Set(names);
  const out: Record<string, string> = {};
  if (!Array.isArray(got.body)) return out;
  for (const field of got.body) {
    if (!isRecord(field)) continue;
    const name = field.name;
    const id = field.id;
    if (typeof name !== 'string' || typeof id !== 'string') continue;
    if (!wanted.has(name) || out[name] !== undefined) continue;
    out[name] = id;
  }
  return out;
}

async function pagedValues(pathFor: (startAt: number) => ReturnType<typeof route>): Promise<unknown[]> {
  const all: unknown[] = [];
  let startAt = 0;
  for (let page = 0; page < 50; page++) {
    const got = await jiraGet('app', pathFor(startAt));
    if (got.status === 404) return all;
    if (got.status < 200 || got.status >= 300) throw httpError(got.status, got.body);
    const values = valuesOf(got.body);
    all.push(...values);
    if (pageDone(got.body, values.length, startAt)) break;
    startAt += values.length;
  }
  return all;
}

/** Option `value` strings from the field's first context. */
export async function getFieldOptions(fieldId: string): Promise<string[]> {
  const contexts = await pagedValues(
    (startAt) => route`/rest/api/3/field/${fieldId}/context?startAt=${startAt}&maxResults=${100}`,
  );
  const first = contexts.find((item) => isRecord(item) && (typeof item.id === 'string' || typeof item.id === 'number'));
  if (!isRecord(first)) return [];
  const contextId = String(first.id);
  const options = await pagedValues(
    (startAt) => route`/rest/api/3/field/${fieldId}/context/${contextId}/option?startAt=${startAt}&maxResults=${100}`,
  );
  const values: string[] = [];
  for (const option of options) {
    if (isRecord(option) && typeof option.value === 'string') values.push(option.value);
  }
  return values;
}

/**
 * Issue ids for a JQL query, in the query's order.
 * GET /rest/api/3/search/jql, following nextPageToken.
 */
export async function searchIssueIds(jql: string): Promise<string[]> {
  const ids: string[] = [];
  let token: string | undefined;
  for (let page = 0; page < 1000; page++) {
    const path = token
      ? route`/rest/api/3/search/jql?jql=${jql}&maxResults=${100}&fields=${'summary'}&nextPageToken=${token}`
      : route`/rest/api/3/search/jql?jql=${jql}&maxResults=${100}&fields=${'summary'}`;
    const got = await jiraGet('user', path);
    if (got.status < 200 || got.status >= 300) throw httpError(got.status, got.body);
    const issues = isRecord(got.body) && Array.isArray(got.body.issues) ? got.body.issues : [];
    for (const issue of issues) {
      if (isRecord(issue) && (typeof issue.id === 'string' || typeof issue.id === 'number')) ids.push(String(issue.id));
    }
    const next = isRecord(got.body) && typeof got.body.nextPageToken === 'string' ? got.body.nextPageToken : '';
    const isLast = isRecord(got.body) && got.body.isLast === true;
    if (isLast || !next || next === token) break;
    token = next;
  }
  return ids;
}
