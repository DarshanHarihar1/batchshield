import {
  hashId,
  normalizeIntake,
  type NormalizedTicket,
  type RawTicket,
  type UntrustedExtraction,
} from '../core/index';
import type { BsConfig } from './config';

export type TicketRecord = {
  ticket: NormalizedTicket;
  descriptionDigest: string;
  extraction?: UntrustedExtraction;
  ingestedAt: string;
};

export type IngestDeps = {
  config: BsConfig;
  readIssue: (id: string) => Promise<any | null>;
  getTicket: (issueId: string) => Promise<TicketRecord | undefined>;
  putTicket: (record: TicketRecord) => Promise<void>;
  /** Forgets a stored request whose Jira issue no longer exists. */
  deleteTicket?: (issueId: string) => Promise<void>;
  gapFill: (
    text: { summary: string; description: string },
    codes: BsConfig['faultCodes'],
  ) => Promise<{ ok: true; facts: UntrustedExtraction } | { ok: false; error: string }>;
  now: () => string;
};

export type IngestResult = {
  outcome: 'STORED' | 'UNCHANGED' | 'REJECTED' | 'NOT_FOUND';
  reason?: string;
  /** True when a stored request was forgotten because its issue was deleted. */
  removed?: boolean;
  sourceVersion?: string;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function asId(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return '';
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Walk ADF text nodes. Paragraphs stay inline; other blocks join with newlines. */
function flattenAdf(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return adfNode(value);
}

function adfNode(node: unknown): string {
  if (typeof node === 'string') return node;
  if (Array.isArray(node)) return node.map((child) => adfNode(child)).join('');
  if (!isRecord(node)) return '';
  if (node.type === 'text' && typeof node.text === 'string') return node.text;
  if (!Array.isArray(node.content)) return '';
  const children = node.content.map((child) => adfNode(child));
  if (node.type === 'paragraph' || node.type === 'heading') return children.join('');
  return children.join('\n');
}

function customerText(issue: unknown): { summary: string; description: string } {
  const fields = isRecord(issue) && isRecord(issue.fields) ? issue.fields : {};
  return {
    summary: typeof fields.summary === 'string' ? fields.summary : '',
    description: flattenAdf(fields.description),
  };
}

function readRequestTypeId(fields: Record<string, unknown>, fieldId: string | undefined): string | undefined {
  if (!fieldId) return undefined;
  const holder = fields[fieldId];
  if (!isRecord(holder) || !isRecord(holder.requestType)) return undefined;
  const id = holder.requestType.id;
  if (typeof id === 'string' && id.length > 0) return id;
  if (typeof id === 'number' && Number.isFinite(id)) return String(id);
  return undefined;
}

export function toRawTicket(issue: unknown, config: BsConfig): RawTicket {
  const rec = isRecord(issue) ? issue : {};
  const fields = isRecord(rec.fields) ? rec.fields : {};
  const project = isRecord(fields.project) ? fields.project : {};
  const mapped: Record<string, unknown> = {};
  const fieldIds = config.mapping && config.mapping.fields ? Object.values(config.mapping.fields) : [];
  for (const fieldId of fieldIds) {
    if (typeof fieldId !== 'string' || fieldId.length === 0) continue;
    if (Object.prototype.hasOwnProperty.call(fields, fieldId)) mapped[fieldId] = fields[fieldId];
  }
  const raw: RawTicket = {
    issueId: asId(rec.id),
    key: typeof rec.key === 'string' ? rec.key : '',
    projectId: asId(project.id),
    created: typeof fields.created === 'string' ? fields.created : '',
    fields: mapped,
  };
  const requestTypeId = readRequestTypeId(fields, config.requestTypeFieldId);
  if (requestTypeId) raw.requestTypeId = requestTypeId;
  return raw;
}

export async function ingestTicket(issueId: string, deps: IngestDeps): Promise<IngestResult> {
  const issue = await deps.readIssue(issueId);
  if (!issue) {
    // readIssue returns null only on 404 as the app, so the issue was deleted.
    if (deps.deleteTicket && await deps.getTicket(issueId)) {
      await deps.deleteTicket(issueId);
      return { outcome: 'NOT_FOUND', removed: true };
    }
    return { outcome: 'NOT_FOUND' };
  }

  let raw: RawTicket;
  let first;
  try {
    raw = toRawTicket(issue, deps.config);
    first = normalizeIntake(raw, deps.config.mapping);
  } catch (error) {
    console.log(JSON.stringify({ bs: 'intake', key: issueId, error: errorText(error) }));
    return { outcome: 'REJECTED', reason: 'BAD_ISSUE' };
  }
  if (!first.accepted) return { outcome: 'REJECTED', reason: first.reason };

  let ticket = first.ticket;
  const needsFill = !ticket.serial || !ticket.batch || !ticket.faultCode;
  // Storage failures must throw. Field and model failures stay inside this function.
  const existing = await deps.getTicket(raw.issueId || issueId);

  let extraction: UntrustedExtraction | undefined;
  // Digest is recorded only for an extraction attempt. A complete form stores ''
  // so a later blank field still calls the model for that text once.
  let descriptionDigest = '';

  if (needsFill) {
    try {
      const text = customerText(issue);
      descriptionDigest = hashId(text.summary, text.description);
      if (existing && existing.descriptionDigest === descriptionDigest) {
        extraction = existing.extraction;
      } else {
        const filled = await deps.gapFill(text, deps.config.faultCodes);
        if (filled.ok) extraction = filled.facts;
        else console.log(JSON.stringify({ bs: 'intake', key: raw.key, gapFill: false, error: filled.error }));
      }
    } catch (error) {
      console.log(JSON.stringify({ bs: 'intake', key: raw.key, gapFill: false, error: errorText(error) }));
    }
    try {
      const again = normalizeIntake(raw, deps.config.mapping, extraction, {
        allowedFaultCodes: deps.config.faultCodes.map((entry) => entry.code),
      });
      if (!again.accepted) return { outcome: 'REJECTED', reason: again.reason };
      ticket = again.ticket;
    } catch (error) {
      console.log(JSON.stringify({ bs: 'intake', key: raw.key, error: errorText(error) }));
      return { outcome: 'REJECTED', reason: 'BAD_ISSUE' };
    }
  }

  if (existing && existing.ticket.sourceVersion === ticket.sourceVersion) {
    return { outcome: 'UNCHANGED', sourceVersion: ticket.sourceVersion };
  }

  const record: TicketRecord = {
    ticket,
    descriptionDigest,
    ingestedAt: deps.now(),
  };
  if (extraction) record.extraction = extraction;
  await deps.putTicket(record);
  return { outcome: 'STORED', sourceVersion: ticket.sourceVersion };
}
