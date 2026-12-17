import { randomBytes } from 'node:crypto';
import api, { route } from '@forge/api';
import { HttpStatusError } from '../application/http-error';
import { approverCommentDoc } from '../application/notify';
import type { ApproverComment, AsWho, IssueDraft, MarkerSearch } from '../application/deps';

type RoutePath = ReturnType<typeof route>;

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
  const messages = body.errorMessages;
  if (!Array.isArray(messages)) return '';
  return messages.filter((item): item is string => typeof item === 'string').join('; ');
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

function reject(status: number, body: unknown): HttpStatusError {
  const detail = errorDetail(body);
  return new HttpStatusError(status, detail ? `Jira ${status}: ${detail}` : `Jira ${status}`);
}

function marker(actionId: string): string {
  return `[BS:${actionId}]`;
}

function jqlString(value: string): string {
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

/** One ADF paragraph per line. The marker lives in the plain text. */
function adfDoc(body: string): { type: 'doc'; version: 1; content: unknown[] } {
  const lines = body.split('\n');
  return {
    type: 'doc',
    version: 1,
    content: lines.map((line) => ({
      type: 'paragraph',
      content: line.length > 0 ? [{ type: 'text', text: line }] : [],
    })),
  };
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

function idOf(value: unknown): string {
  if (typeof value === 'string' && value.length > 0) return value;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return '';
}

export async function createIssue(as: AsWho, draft: IssueDraft): Promise<{ id: string; key: string }> {
  const got = await call(as, 'POST', route`/rest/api/3/issue`, {
    fields: {
      project: { key: draft.projectKey },
      issuetype: { name: draft.issueTypeName },
      summary: draft.summary,
      description: adfDoc(draft.body),
    },
  });
  if (got.status < 200 || got.status >= 300) throw reject(got.status, got.body);
  const id = isRecord(got.body) ? idOf(got.body.id) : '';
  const key = isRecord(got.body) && typeof got.body.key === 'string' ? got.body.key : '';
  if (!id || !key) throw new Error('Jira issue create returned no id');
  return { id, key };
}

export async function findIssuesByMarker(as: AsWho, projectKey: string, actionId: string): Promise<MarkerSearch> {
  const jql = `project = ${jqlString(projectKey)} AND description ~ ${jqlString(actionId)}`;
  const found: { id: string; key: string }[] = [];
  let token = '';
  const needle = marker(actionId);
  for (let page = 0; page < 100; page++) {
    let got: { status: number; body: unknown };
    try {
      got = await call(as, 'POST', route`/rest/api/3/search/jql`, {
        jql,
        maxResults: 100,
        fields: ['description'],
        ...(token ? { nextPageToken: token } : {}),
      });
    } catch {
      return { complete: false, found };
    }
    if (got.status < 200 || got.status >= 300) return { complete: false, found };
    const issues = isRecord(got.body) && Array.isArray(got.body.issues) ? got.body.issues : [];
    for (const issue of issues) {
      if (!isRecord(issue)) continue;
      const id = idOf(issue.id);
      const key = typeof issue.key === 'string' ? issue.key : '';
      const fields = isRecord(issue.fields) ? issue.fields : {};
      const text = adfText(fields.description);
      if (id && text.includes(needle)) found.push({ id, key });
    }
    const next = isRecord(got.body) && typeof got.body.nextPageToken === 'string' ? got.body.nextPageToken : '';
    const isLast = isRecord(got.body) && got.body.isLast === true;
    if (isLast || !next || next === token) return { complete: true, found };
    token = next;
  }
  return { complete: false, found };
}

function actionIdIn(body: string): string {
  const match = /\[BS:([^\]]+)\]/.exec(body);
  return match && match[1] ? match[1] : '';
}

/** Plain comment for investigation-project issues. No service-desk internal flag. */
export async function postComment(issueId: string, body: string): Promise<{ id: string }> {
  const got = await call('user', 'POST', route`/rest/api/2/issue/${issueId}/comment`, { body });
  if (got.status < 200 || got.status >= 300) throw reject(got.status, got.body);
  const id = isRecord(got.body) ? idOf(got.body.id) : '';
  if (!id) throw new Error('Jira comment create returned no id');
  return { id };
}

export async function postInternalComment(issueId: string, body: string): Promise<{ id: string }> {
  // Platform API + sd.public.comment works for every JSM issue, including ones with no request type
  // (the servicedeskapi request endpoint 404s on those). The marker property rides along in the same call.
  const actionId = actionIdIn(body);
  const properties: { key: string; value: unknown }[] = [{ key: 'sd.public.comment', value: { internal: true } }];
  if (actionId) properties.push({ key: 'batchshield.actionId', value: { actionId } });
  const got = await call('user', 'POST', route`/rest/api/2/issue/${issueId}/comment`, { body, properties });
  if (got.status < 200 || got.status >= 300) throw reject(got.status, got.body);
  const id = isRecord(got.body) ? idOf(got.body.id) : '';
  if (!id) throw new Error('Jira comment create returned no id');
  return { id };
}

function originOf(self: string): string {
  try {
    return new URL(self).origin;
  } catch {
    return '';
  }
}

/** Assignee and site origin, as the app. `self` is the issue URL Jira returns. */
export async function readIssueAssignment(issueId: string): Promise<{ assigneeAccountId?: string; origin: string }> {
  const got = await call('app', 'GET', route`/rest/api/3/issue/${issueId}?fields=assignee`);
  if (got.status < 200 || got.status >= 300) throw reject(got.status, got.body);
  const self = isRecord(got.body) && typeof got.body.self === 'string' ? got.body.self : '';
  const fields = isRecord(got.body) && isRecord(got.body.fields) ? got.body.fields : {};
  const assignee = isRecord(fields.assignee) ? fields.assignee : undefined;
  const accountId = assignee && typeof assignee.accountId === 'string' ? assignee.accountId : '';
  return { origin: originOf(self), ...(accountId ? { assigneeAccountId: accountId } : {}) };
}

/** PUT assignee. 204 is success. Scope is the existing write:jira-work grant. */
export async function assignIssue(issueId: string, accountId: string): Promise<void> {
  const got = await call('app', 'PUT', route`/rest/api/3/issue/${issueId}/assignee`, { accountId });
  if (got.status < 200 || got.status >= 300) throw reject(got.status, got.body);
}

/** ADF comment as the app. Internal via sd.public.comment. No jsdPublic flag. */
export async function postApproverComment(input: ApproverComment): Promise<{ id: string }> {
  const actionId = /^\[BS:(.+)\]$/.exec(input.marker)?.[1] ?? '';
  const properties: { key: string; value: unknown }[] = [{ key: 'sd.public.comment', value: { internal: true } }];
  if (actionId) properties.push({ key: 'batchshield.actionId', value: { actionId } });
  const got = await call('app', 'POST', route`/rest/api/3/issue/${input.issueId}/comment`, {
    body: approverCommentDoc(input),
    properties,
  });
  if (got.status < 200 || got.status >= 300) throw reject(got.status, got.body);
  const id = isRecord(got.body) ? idOf(got.body.id) : '';
  if (!id) throw new Error('Jira comment create returned no id');
  return { id };
}

export async function findCommentsByMarker(as: AsWho, issueId: string, actionId: string): Promise<MarkerSearch> {
  const found: { id: string }[] = [];
  const needle = marker(actionId);
  let startAt = 0;
  for (let page = 0; page < 100; page++) {
    let got: { status: number; body: unknown };
    try {
      got = await call(as, 'GET', route`/rest/api/2/issue/${issueId}/comment?startAt=${startAt}&maxResults=${100}`);
    } catch {
      return { complete: false, found };
    }
    if (got.status < 200 || got.status >= 300) return { complete: false, found };
    const comments = isRecord(got.body) && Array.isArray(got.body.comments) ? got.body.comments : [];
    for (const comment of comments) {
      if (!isRecord(comment)) continue;
      const id = idOf(comment.id);
      const text = typeof comment.body === 'string' ? comment.body : adfText(comment.body);
      if (id && text.includes(needle)) found.push({ id });
    }
    const total = isRecord(got.body) && typeof got.body.total === 'number' ? got.body.total : startAt + comments.length;
    startAt += comments.length;
    if (comments.length === 0 || startAt >= total) return { complete: true, found };
  }
  return { complete: false, found };
}

export async function findLink(as: AsWho, issueId: string, otherIssueId: string): Promise<MarkerSearch> {
  let got: { status: number; body: unknown };
  try {
    got = await call(as, 'GET', route`/rest/api/3/issue/${issueId}?fields=issuelinks`);
  } catch {
    return { complete: false, found: [] };
  }
  if (got.status < 200 || got.status >= 300) return { complete: false, found: [] };
  const fields = isRecord(got.body) && isRecord(got.body.fields) ? got.body.fields : {};
  const links = Array.isArray(fields.issuelinks) ? fields.issuelinks : [];
  const found: { id: string }[] = [];
  for (const link of links) {
    if (!isRecord(link)) continue;
    const id = idOf(link.id);
    const inward = isRecord(link.inwardIssue) ? idOf(link.inwardIssue.id) : '';
    const outward = isRecord(link.outwardIssue) ? idOf(link.outwardIssue.id) : '';
    if (id && (inward === otherIssueId || outward === otherIssueId)) found.push({ id });
  }
  return { complete: true, found };
}

export async function linkIssues(inwardId: string, outwardId: string): Promise<{ id: string }> {
  const got = await call('app', 'POST', route`/rest/api/3/issueLink`, {
    type: { name: 'Relates' },
    inwardIssue: { id: inwardId },
    outwardIssue: { id: outwardId },
  });
  if (got.status < 200 || got.status >= 300) throw reject(got.status, got.body);
  const looked = await findLink('app', inwardId, outwardId);
  if (!looked.complete || looked.found.length !== 1) throw new Error('link id not found after create');
  const id = looked.found[0]?.id;
  if (!id) throw new Error('link id not found after create');
  return { id };
}

function chunkJql(ids: string[]): string {
  const parts = ids.map((id) => (/^\d+$/.test(id) ? id : jqlString(id)));
  return `id in (${parts.join(',')})`;
}

export async function visibleIssueIds(issueIds: string[]): Promise<Set<string>> {
  const visible = new Set<string>();
  const unique = [...new Set(issueIds.filter((id) => id.length > 0))];
  for (let index = 0; index < unique.length; index += 50) {
    const chunk = unique.slice(index, index + 50);
    let token = '';
    for (let page = 0; page < 100; page++) {
      const got = await call('user', 'POST', route`/rest/api/3/search/jql`, {
        jql: chunkJql(chunk),
        maxResults: 100,
        fields: ['id'],
        ...(token ? { nextPageToken: token } : {}),
      });
      if (got.status < 200 || got.status >= 300) throw reject(got.status, got.body);
      const issues = isRecord(got.body) && Array.isArray(got.body.issues) ? got.body.issues : [];
      for (const issue of issues) {
        if (!isRecord(issue)) continue;
        const id = idOf(issue.id);
        if (id) visible.add(id);
      }
      const next = isRecord(got.body) && typeof got.body.nextPageToken === 'string' ? got.body.nextPageToken : '';
      const isLast = isRecord(got.body) && got.body.isLast === true;
      if (isLast || !next || next === token) break;
      token = next;
    }
  }
  return visible;
}

export async function canSeeIssue(issueId: string): Promise<boolean> {
  const got = await call('user', 'GET', route`/rest/api/3/issue/${issueId}?fields=id`);
  if (got.status === 200) return true;
  if (got.status >= 500) throw reject(got.status, got.body);
  return false;
}

/** Display name as the invoking user. Empty when the account is missing or Jira returns none. */
export async function displayName(accountId: string): Promise<string> {
  if (!accountId) return '';
  const got = await call('user', 'GET', route`/rest/api/3/user?accountId=${accountId}`);
  if (got.status >= 500) throw reject(got.status, got.body);
  if (got.status !== 200 || !isRecord(got.body)) return '';
  return typeof got.body.displayName === 'string' ? got.body.displayName.trim() : '';
}

/**
 * Multipart body for one file part named `file`.
 * requestJira takes a string body, so the boundary travels in Content-Type.
 */
export function multipartFile(filename: string, content: string): { body: string; contentType: string } {
  let boundary = `BatchShield${randomBytes(12).toString('hex')}`;
  while (content.includes(boundary)) boundary = `BatchShield${randomBytes(12).toString('hex')}`;
  const safeName = filename.replace(/[\r\n"]/g, '_');
  const body = [
    `--${boundary}`,
    `Content-Disposition: form-data; name="file"; filename="${safeName}"`,
    'Content-Type: text/csv; charset=utf-8',
    '',
    content,
    `--${boundary}--`,
    '',
  ].join('\r\n');
  return { body, contentType: `multipart/form-data; boundary=${boundary}` };
}

/**
 * POST /rest/api/3/issue/{id}/attachments as the invoking user.
 * X-Atlassian-Token: no-check is required. Scope is the existing write:jira-work grant.
 */
export async function attachIssueFile(
  issueId: string,
  filename: string,
  csv: string,
): Promise<{ id: string; filename: string; href: string }> {
  const form = multipartFile(filename, csv);
  const response = await client('user').requestJira(route`/rest/api/3/issue/${issueId}/attachments`, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': form.contentType,
      'X-Atlassian-Token': 'no-check',
    },
    body: form.body,
  });
  const text = await response.text();
  const body = parseBody(text);
  if (response.status < 200 || response.status >= 300) throw reject(response.status, body);
  const rows = Array.isArray(body) ? body : [];
  const match = rows.find((item) => isRecord(item) && item.filename === filename) ?? rows[0];
  if (!isRecord(match)) throw new Error('Jira attachment create returned no file');
  const id = idOf(match.id);
  const href = typeof match.content === 'string' ? match.content : '';
  const savedName = typeof match.filename === 'string' && match.filename ? match.filename : filename;
  if (!id || !href) throw new Error('Jira attachment create returned no file');
  return { id, filename: savedName, href };
}

/** As the invoking user. A miss is undefined; stored tickets still identify a hidden issue. */
export async function lookupIssueByKey(issueKey: string): Promise<{ id: string; key: string } | undefined> {
  const got = await call('user', 'GET', route`/rest/api/3/issue/${issueKey}?fields=id`);
  if (got.status >= 500) throw reject(got.status, got.body);
  if (got.status !== 200 || !isRecord(got.body)) return undefined;
  const id = idOf(got.body.id);
  if (!id) return undefined;
  const key = typeof got.body.key === 'string' && got.body.key ? got.body.key : issueKey;
  return { id, key };
}
