import { randomUUID } from 'node:crypto';
import {
  normalizeCode,
  type FieldMapping,
  type MappedField,
} from '../../../../packages/core/src/index';

export type FaultCodeOption = { code: string; label?: string };

export type BsConfig = {
  installationId: string;
  mapping: FieldMapping;
  requestTypeFieldId?: string;
  faultCodes: FaultCodeOption[];
  /** Project that holds investigation and safety-review issues. Default BSI. */
  investigationProjectKey?: string;
};

/** Screen names on the demo site, in the order the setup page lists misses. */
export const BS_FIELDS: { name: string; field: MappedField }[] = [
  { name: 'BS Serial', field: 'serial' },
  { name: 'BS Batch no.', field: 'batch' },
  { name: 'BS Fault code', field: 'faultCode' },
  { name: 'BS Model', field: 'model' },
  { name: 'BS In warranty', field: 'inWarranty' },
  { name: 'BS Repair type', field: 'repairType' },
  { name: 'BS Fault description', field: 'faultDescription' },
  { name: 'BS Software version', field: 'softwareVersion' },
  { name: 'BS Installer certified', field: 'installerCertified' },
  { name: 'BS Damage report', field: 'damageReport' },
  { name: 'BS Reported at', field: 'reportedAt' },
];

export const REQUEST_TYPE_FIELD_NAME = 'Request Type';

export type DetectDeps = {
  findFieldIdsByName: (names: string[]) => Promise<Record<string, string>>;
  getFieldOptions: (fieldId: string) => Promise<string[]>;
  getConfig: () => Promise<BsConfig | undefined>;
  newInstallationId?: () => string;
};

export function missingBsFields(mapping: FieldMapping): string[] {
  return BS_FIELDS.filter((row) => !mapping.fields[row.field]).map((row) => row.name);
}

/** code = first token; label = the rest of the option text, omitted when there is none. */
export function faultCodesFromOptions(options: readonly string[]): FaultCodeOption[] {
  const out: FaultCodeOption[] = [];
  const seen = new Set<string>();
  for (const option of options) {
    if (typeof option !== 'string') continue;
    const code = normalizeCode(option);
    if (!code || seen.has(code)) continue;
    seen.add(code);
    const rest = option.trim().replace(/^\S+\s*/, '').trim();
    out.push(rest ? { code, label: rest } : { code });
  }
  return out;
}

export async function detectConfig(projectId: string, deps: DetectDeps): Promise<BsConfig> {
  const names = [...BS_FIELDS.map((row) => row.name), REQUEST_TYPE_FIELD_NAME];
  const ids = await deps.findFieldIdsByName(names);
  const fields: FieldMapping['fields'] = {};
  for (const row of BS_FIELDS) {
    const id = ids[row.name];
    if (id) fields[row.field] = id;
  }
  const faultFieldId = fields.faultCode;
  const options = faultFieldId ? await deps.getFieldOptions(faultFieldId) : [];
  const existing = await deps.getConfig();
  const installationId = existing && existing.installationId
    ? existing.installationId
    : (deps.newInstallationId ? deps.newInstallationId() : randomUUID());
  const config: BsConfig = {
    installationId,
    mapping: { projectIds: [String(projectId)], fields },
    faultCodes: faultCodesFromOptions(options),
  };
  const requestTypeFieldId = ids[REQUEST_TYPE_FIELD_NAME];
  if (requestTypeFieldId) config.requestTypeFieldId = requestTypeFieldId;
  if (existing && existing.investigationProjectKey) config.investigationProjectKey = existing.investigationProjectKey;
  return config;
}
