import { route } from '@forge/api';
import type { FieldMapping, MappedField } from '../core/index';
// @ts-ignore -- plain JS module
import { formsCall } from '../forms.js';

/** Customers see this name on the portal. */
export const INTAKE_FORM_NAME = 'Return details';
/** Name used by earlier installs; still recognised. */
const LEGACY_FORM_NAME = 'BatchShield RMA intake';
export const isIntakeFormName = (name: unknown): boolean => name === INTAKE_FORM_NAME || name === LEGACY_FORM_NAME;

// Customer-facing questions. "Reported at" is demo-only (set by seeding), so it is not on the form.
const QUESTIONS: { field: MappedField; label: string; type: 'ts' | 'tl' | 'cd'; required?: boolean }[] = [
  { field: 'serial', label: 'Serial number', type: 'ts', required: true },
  { field: 'batch', label: 'Batch no. (from the label)', type: 'ts' },
  { field: 'model', label: 'Model', type: 'ts' },
  { field: 'faultCode', label: 'Fault code', type: 'cd', required: true },
  { field: 'faultDescription', label: 'What happened?', type: 'tl' },
  { field: 'softwareVersion', label: 'Software version', type: 'ts' },
  { field: 'inWarranty', label: 'In warranty?', type: 'cd' },
  { field: 'installerCertified', label: 'Installed by a certified installer?', type: 'cd' },
  { field: 'repairType', label: 'Preferred repair', type: 'cd' },
  { field: 'damageReport', label: 'Any visible damage? Describe it', type: 'tl' },
];

/** Forms template request. Field-linked dropdowns (`cd` + jiraField, no choices) match real Forms templates (S7). */
export function intakeFormRequest(mapping: FieldMapping, requestTypeId: number) {
  const questions: Record<string, unknown> = {};
  const layout: unknown[] = [];
  let id = 0;
  for (const q of QUESTIONS) {
    const jiraField = mapping.fields[q.field];
    if (!jiraField) continue;
    id += 1;
    questions[String(id)] = {
      type: q.type,
      label: q.label,
      jiraField,
      validation: { rq: Boolean(q.required) },
    };
    layout.push({
      type: 'extension',
      attrs: { extensionType: 'com.thinktilt.proforma', extensionKey: 'question', parameters: { id } },
    });
  }
  return {
    design: {
      settings: { name: INTAKE_FORM_NAME, submit: { lock: false, pdf: false } },
      questions,
      sections: {},
      conditions: {},
      layout: [{ version: 1, type: 'doc', content: layout }],
    },
    publish: {
      portal: { portalRequestTypeIds: [requestTypeId], submitOnCreate: true, validateOnCreate: true },
      jira: {
        issueCreateRequestTypeIds: [requestTypeId],
        issueCreateIssueTypeIds: [],
        recommendedIssueRequestTypeIds: [],
        submitOnCreate: true,
        validateOnCreate: true,
      },
    },
  };
}

function templatesFrom(body: unknown): any[] | null {
  if (Array.isArray(body)) return body;
  if (body && typeof body === 'object') {
    const b = body as Record<string, unknown>;
    if (Array.isArray(b.values)) return b.values;
    if (Array.isArray(b.forms)) return b.forms;
  }
  return null;
}

/** Creates the intake form once (as the admin user). Existing form with the same name → returned as is. */
export async function provisionIntakeForm(projectKey: string, requestTypeId: number, mapping: FieldMapping) {
  const list = await formsCall('GET', route`/forms/project/${projectKey}/form`);
  const templates = templatesFrom(list.body);
  if (!templates) return { ok: false, status: list.status, body: list.body };
  const existing = templates.find((t) => t && (isIntakeFormName(t.name) || isIntakeFormName(t?.design?.settings?.name)));
  if (existing) return { ok: true, existing: true, id: existing.id };
  const created = await formsCall('POST', route`/forms/project/${projectKey}/form`, intakeFormRequest(mapping, requestTypeId));
  return { ok: created.status >= 200 && created.status < 300, status: created.status, body: created.body };
}
