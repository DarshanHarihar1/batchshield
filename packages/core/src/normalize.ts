import { hashId } from './identity';
import type {
  EvidenceItem,
  EvidenceKey,
  EvidenceValue,
  FieldMapping,
  IntakeResult,
  MappedField,
  NormalizedTicket,
  RawTicket,
  Sourced,
  TriBool,
  UntrustedExtraction,
} from './types';

const SERIAL_RE = /^[A-Z0-9-]{2,40}$/;
const isSerial = (value: string) => SERIAL_RE.test(value);

export function normalizeSerial(v: unknown): string | undefined {
  if (typeof v !== 'string') return undefined;
  const serial = v.trim().toUpperCase().replace(/\s+/g, '');
  return serial === '' ? undefined : serial;
}

export function normalizeCode(v: unknown): string | undefined {
  const text = typeof v === 'string' ? v : isSelect(v) ? v.value : undefined;
  if (text === undefined) return undefined;
  const token = text.trim().split(/\s+/)[0];
  if (!token) return undefined;
  return token.toUpperCase();
}

export function toTriBool(v: unknown): TriBool {
  if (typeof v === 'boolean') return v;
  if (isSelect(v)) return toTriBool(v.value);
  if (typeof v === 'number' && Number.isFinite(v)) return toTriBool(String(v));
  if (typeof v !== 'string') return 'unknown';
  const s = v.trim().toLowerCase();
  if (s === 'y' || s === 'yes' || s === 'true' || s === 'certified' || s === '1') return true;
  if (s === 'n' || s === 'no' || s === 'false' || s === '0' || s === 'not certified') return false;
  return 'unknown';
}

export function normalizeIntake(
  raw: RawTicket,
  mapping: FieldMapping,
  extraction?: UntrustedExtraction,
  opts?: { allowedFaultCodes?: string[] },
): IntakeResult {
  if (!mapping.projectIds.includes(raw.projectId)) {
    return { accepted: false, reason: 'PROJECT_NOT_CONFIGURED' };
  }
  const requestTypes = mapping.requestTypeIds;
  if (requestTypes && requestTypes.length > 0 && (raw.requestTypeId === undefined || !requestTypes.includes(raw.requestTypeId))) {
    return { accepted: false, reason: 'REQUEST_TYPE_NOT_CONFIGURED' };
  }

  const allow = opts?.allowedFaultCodes;
  const serial = pickSourced(readField(raw, mapping, 'serial'), extraction?.serial, sourceSerial, isSerial);
  const batch = pickSourced(readField(raw, mapping, 'batch'), extraction?.batch, sourceSerial, isSerial);
  const faultCode = pickSourced(readField(raw, mapping, 'faultCode'), extraction?.faultCode, sourceCode, allowFault(allow));

  const createdAt = asIso(raw.created) ?? raw.created;
  const reportedField = asIso(readField(raw, mapping, 'reportedAt'));
  const reportedAt = reportedField ?? createdAt;

  const attributes: NormalizedTicket['attributes'] = {
    inWarranty: triField(readField(raw, mapping, 'inWarranty')),
  };
  const model = trimmedText(readField(raw, mapping, 'model'));
  const repairType = trimmedText(readField(raw, mapping, 'repairType'));
  const faultDescription = trimmedText(readField(raw, mapping, 'faultDescription'));
  const softwareVersion = trimmedText(readField(raw, mapping, 'softwareVersion'));
  const damageReport = trimmedText(readField(raw, mapping, 'damageReport'));
  if (model !== undefined) attributes.model = model;
  if (repairType !== undefined) attributes.repairType = repairType;
  if (faultDescription !== undefined) attributes.faultDescription = faultDescription;
  if (softwareVersion !== undefined) attributes.softwareVersion = softwareVersion;
  if (damageReport !== undefined) attributes.damageReport = damageReport;

  const installerCertified = triField(readField(raw, mapping, 'installerCertified'));
  const versionBody = {
    projectId: raw.projectId,
    createdAt,
    reportedAt,
    ...(serial ? { serial } : {}),
    ...(batch ? { batch } : {}),
    ...(faultCode ? { faultCode } : {}),
    installerCertified,
    attributes,
  };

  const ticket: NormalizedTicket = {
    issueId: raw.issueId,
    key: raw.key,
    projectId: raw.projectId,
    createdAt,
    reportedAt,
    ...(serial ? { serial } : {}),
    ...(batch ? { batch } : {}),
    ...(faultCode ? { faultCode } : {}),
    installerCertified,
    attributes,
    sourceVersion: hashId(versionBody),
  };
  return { accepted: true, ticket };
}

export function ticketEvidence(t: NormalizedTicket): EvidenceItem[] {
  const items: EvidenceItem[] = [];
  const push = (key: EvidenceKey, value: EvidenceValue, source: Sourced<unknown>['source']) => {
    items.push({
      evidenceId: hashId('ticket', t.issueId, key, source, value),
      key,
      value,
      issueId: t.issueId,
      ticketKey: t.key,
      source,
      sourceVersion: t.sourceVersion,
      observedAt: t.reportedAt,
      confirmed: false,
      supersedes: [],
    });
  };
  if (t.serial) push('SERIAL', t.serial.value, t.serial.source);
  if (t.faultCode) push('FAULT_CODE', t.faultCode.value, t.faultCode.source);
  if (t.installerCertified !== 'unknown') push('INSTALLER_CERTIFIED', t.installerCertified, 'REQUEST_FORM');
  return items;
}

function allowFault(allow: string[] | undefined): ((value: string) => boolean) | undefined {
  if (!allow) return undefined;
  return value => allow.includes(value);
}

function sourceSerial(v: unknown): string | undefined {
  return normalizeSerial(asText(v));
}

function sourceCode(v: unknown): string | undefined {
  const text = asText(v);
  return normalizeCode(text === undefined ? v : text);
}

function pickSourced(
  formRaw: unknown,
  extracted: string | null | undefined,
  normalize: (v: unknown) => string | undefined,
  accept: ((value: string) => boolean) | undefined,
): Sourced<string> | undefined {
  // Validators apply to untrusted LLM output only; form values are kept as normalized.
  const form = acceptNormalized(formRaw, normalize, undefined);
  if (form) return { value: form, source: 'REQUEST_FORM' };
  if (typeof extracted !== 'string') return undefined;
  const filled = acceptNormalized(extracted, normalize, accept);
  if (!filled) return undefined;
  return { value: filled, source: 'CUSTOMER_TEXT' };
}

function acceptNormalized(
  raw: unknown,
  normalize: (v: unknown) => string | undefined,
  accept: ((value: string) => boolean) | undefined,
): string | undefined {
  const value = normalize(raw);
  if (!value) return undefined;
  if (accept && !accept(value)) return undefined;
  return value;
}

function readField(raw: RawTicket, mapping: FieldMapping, field: MappedField): unknown {
  const fieldId = mapping.fields[field];
  if (!fieldId) return undefined;
  return raw.fields[fieldId];
}

function triField(v: unknown): TriBool {
  if (isAdfDoc(v)) return toTriBool(adfToText(v));
  return toTriBool(v);
}

function trimmedText(v: unknown): string | undefined {
  const text = asText(v);
  if (text === undefined) return undefined;
  const trimmed = text.trim();
  return trimmed === '' ? undefined : trimmed;
}

function asText(v: unknown): string | undefined {
  if (typeof v === 'string') return v;
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  if (isAdfDoc(v)) return adfToText(v);
  if (isSelect(v)) return v.value;
  return undefined;
}

function asIso(v: unknown): string | undefined {
  const text = asText(v)?.trim();
  if (!text) return undefined;
  const ms = Date.parse(text);
  if (!Number.isFinite(ms)) return undefined;
  return new Date(ms).toISOString();
}

function isSelect(v: unknown): v is { value: string } {
  return isRecord(v) && typeof v.value === 'string' && v.type !== 'doc';
}

function isAdfDoc(v: unknown): v is { type: 'doc'; content: unknown[] } {
  return isRecord(v) && v.type === 'doc' && Array.isArray(v.content);
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

/** Flatten ADF text nodes. Paragraphs and headings stay inline; blocks join with newlines. */
function adfToText(node: unknown): string {
  if (!isRecord(node)) return '';
  if (node.type === 'text' && typeof node.text === 'string') return node.text;
  if (!Array.isArray(node.content)) return '';
  const children = node.content.map(child => adfToText(child));
  if (node.type === 'paragraph' || node.type === 'heading') return children.join('');
  return children.join('\n');
}
