import type { FieldMapping } from '../core/index';
import { BS_FIELDS, type BsConfig } from './config';
import { RMA_REQUEST_TYPE_NAME, pickRequestIssueType } from './demo-seed';

export const RMA_PROJECT_NAME = 'RMA Returns';
export const INVESTIGATION_PROJECT_NAME = 'BatchShield investigations';
export const RESTRICTED_SCHEME_NAME = 'BatchShield restricted investigations';
export const QUALITY_GROUP = 'batchshield-quality';
export const ADDON_ROLE = 'atlassian-addons-project-access';
export const ADMIN_ROLE = 'Administrators';

const COMPANY_MANAGED = `Create a company-managed project named ${INVESTIGATION_PROJECT_NAME} and run Provision again`;

const TEXT = 'com.atlassian.jira.plugin.system.customfieldtypes:textfield';
const TEXTAREA = 'com.atlassian.jira.plugin.system.customfieldtypes:textarea';
const DATETIME = 'com.atlassian.jira.plugin.system.customfieldtypes:datetime';
const SELECT = 'com.atlassian.jira.plugin.system.customfieldtypes:select';
const TEXT_SEARCHER = 'com.atlassian.jira.plugin.system.customfieldtypes:textsearcher';
const DATETIME_SEARCHER = 'com.atlassian.jira.plugin.system.customfieldtypes:datetimerange';
const SELECT_SEARCHER = 'com.atlassian.jira.plugin.system.customfieldtypes:multiselectsearcher';

export type ProvisionFieldSpec = {
  name: string;
  type: string;
  searcherKey: string;
  options?: readonly string[];
};

export const PROVISION_FIELDS: readonly ProvisionFieldSpec[] = [
  { name: 'BS Serial', type: TEXT, searcherKey: TEXT_SEARCHER },
  { name: 'BS Batch no.', type: TEXT, searcherKey: TEXT_SEARCHER },
  { name: 'BS Model', type: TEXT, searcherKey: TEXT_SEARCHER },
  { name: 'BS Software version', type: TEXT, searcherKey: TEXT_SEARCHER },
  { name: 'BS Fault description', type: TEXTAREA, searcherKey: TEXT_SEARCHER },
  { name: 'BS Damage report', type: TEXTAREA, searcherKey: TEXT_SEARCHER },
  { name: 'BS Reported at', type: DATETIME, searcherKey: DATETIME_SEARCHER },
  {
    name: 'BS Fault code',
    type: SELECT,
    searcherKey: SELECT_SEARCHER,
    options: ['F01 No power', 'F02 Overheat', 'F03 Boot loop', 'E-RLY-07'],
  },
  { name: 'BS Installer certified', type: SELECT, searcherKey: SELECT_SEARCHER, options: ['Yes', 'No', 'Unknown'] },
  { name: 'BS In warranty', type: SELECT, searcherKey: SELECT_SEARCHER, options: ['Yes', 'No', 'Unknown'] },
  {
    name: 'BS Repair type',
    type: SELECT,
    searcherKey: SELECT_SEARCHER,
    options: ['Field repair', 'Replacement', 'Return to depot'],
  },
];

export const INVESTIGATION_PERMISSIONS = [
  'BROWSE_PROJECTS',
  'CREATE_ISSUES',
  'EDIT_ISSUES',
  'ADD_COMMENTS',
  'LINK_ISSUES',
  'ASSIGNABLE_USER',
  'ASSIGN_ISSUES',
  'RESOLVE_ISSUES',
  'TRANSITION_ISSUES',
  'CLOSE_ISSUES',
  'DELETE_ISSUES',
] as const;

export type PermissionHolder = {
  type: 'projectRole' | 'group' | 'user';
  parameter: string;
  value?: string;
};

export type PermissionGrant = {
  permission: string;
  holder: PermissionHolder;
};

export function investigationGrants(input: {
  addonRoleId: string;
  adminRoleId: string;
  groupName: string;
  groupId?: string;
  accountIds: string[];
}): PermissionGrant[] {
  const holders: PermissionHolder[] = [
    { type: 'projectRole', parameter: input.addonRoleId, value: input.addonRoleId },
    { type: 'projectRole', parameter: input.adminRoleId, value: input.adminRoleId },
    {
      type: 'group',
      parameter: input.groupName,
      ...(input.groupId ? { value: input.groupId } : {}),
    },
    ...input.accountIds.map((id) => ({ type: 'user' as const, parameter: id, value: id })),
  ];
  const grants: PermissionGrant[] = [];
  for (const permission of INVESTIGATION_PERMISSIONS) {
    for (const holder of holders) grants.push({ permission, holder: { ...holder } });
  }
  return grants;
}

export function sameGrant(a: PermissionGrant, b: PermissionGrant): boolean {
  if (a.permission !== b.permission || a.holder.type !== b.holder.type) return false;
  const left = [a.holder.parameter, a.holder.value].filter((item): item is string => !!item);
  const right = new Set([b.holder.parameter, b.holder.value].filter((item): item is string => !!item));
  return left.some((item) => right.has(item));
}

const FREE_PLAN_PERMISSIONS = (key: string) =>
  `Not restricted: this Jira plan does not allow custom permission schemes, so project members can open ${key}. On Standard or above, run Provision again to restrict it.`;

const STEP_IDS = ['rma', 'investigation', 'fields', 'screens', 'request-type', 'permissions', 'config'] as const;

type StepId = (typeof STEP_IDS)[number];

const STEP_LABELS: Record<StepId, string> = {
  rma: 'RMA project',
  investigation: 'Investigation project',
  fields: 'BS fields',
  screens: 'RMA screens',
  'request-type': 'Request type',
  permissions: 'Investigation permissions',
  config: 'Configuration',
};

export type ProvisionStep = {
  id: StepId;
  status: 'done' | 'pending' | 'failed';
  detail: string;
};

export type ProvisionRecord = {
  projectKey: string;
  investigationProjectKey: string;
  steps: ProvisionStep[];
  rmaProjectId?: string;
};

export type ProvisionProject = {
  id: string;
  key: string;
  name: string;
  projectTypeKey: string;
  style: string;
};

export type ProvisionField = {
  id: string;
  name: string;
  customType: string;
};

export type ProvisionIssueType = {
  id: string;
  name: string;
  subtask: boolean;
};

export type ProvisionDeps = {
  nowMs(): number;
  getProvision(): Promise<ProvisionRecord | undefined>;
  putProvision(record: ProvisionRecord): Promise<void>;
  getProject(key: string): Promise<ProvisionProject | null>;
  createServiceProject(input: { key: string; name: string; leadAccountId: string }): Promise<ProvisionProject>;
  createBusinessProject(input: { key: string; name: string; leadAccountId: string }): Promise<ProvisionProject>;
  listFields(): Promise<ProvisionField[]>;
  createField(spec: ProvisionFieldSpec): Promise<ProvisionField>;
  fieldOptions(fieldId: string): Promise<string[]>;
  addFieldOptions(fieldId: string, options: string[]): Promise<void>;
  addFieldsToScreens(projectKey: string, fieldIds: string[]): Promise<number>;
  serviceDesk(projectKey: string): Promise<{ serviceDeskId: string; requestTypes: { id: string; name: string }[] } | null>;
  projectIssueTypes(projectId: string): Promise<ProvisionIssueType[]>;
  createRequestType(input: {
    serviceDeskId: string;
    name: string;
    description: string;
    issueTypeId: string;
  }): Promise<{ id: string; name: string }>;
  intakeFormCovers(projectKey: string, requestTypeId: string): Promise<boolean>;
  provisionIntakeForm(
    projectKey: string,
    requestTypeId: number,
    mapping: FieldMapping,
  ): Promise<{ ok: boolean; reason?: string }>;
  projectRoles(): Promise<{ id: string; name: string }[]>;
  ensureGroup(name: string): Promise<{ name: string; groupId: string; created: boolean }>;
  permissionSchemes(): Promise<{ id: string; name: string; grants: PermissionGrant[] }[]>;
  createPermissionScheme(name: string, grants: PermissionGrant[]): Promise<{ id: string }>;
  addPermissionGrant(schemeId: string, grant: PermissionGrant): Promise<void>;
  assignedScheme(projectKey: string): Promise<string | null>;
  assignScheme(projectKey: string, schemeId: string): Promise<void>;
  policyAccountIds(): Promise<string[]>;
  detectConfig(projectId: string): Promise<BsConfig>;
  getConfig(): Promise<BsConfig | undefined>;
  setConfig(config: BsConfig): Promise<void>;
};

export type ProvisionResult = {
  steps: ProvisionStep[];
  done: boolean;
};

function blankSteps(): ProvisionStep[] {
  return STEP_IDS.map((id) => ({ id, status: 'pending' as const, detail: STEP_LABELS[id] }));
}

function resultOf(record: ProvisionRecord): ProvisionResult {
  return {
    steps: record.steps.map((step) => ({ ...step })),
    done: record.steps.every((step) => step.status === 'done'),
  };
}

function stepAt(record: ProvisionRecord, id: StepId): ProvisionStep {
  const found = record.steps.find((step) => step.id === id);
  if (found) return found;
  const created: ProvisionStep = { id, status: 'pending', detail: STEP_LABELS[id] };
  record.steps.push(created);
  return created;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function fieldMapping(fields: readonly ProvisionField[], projectId: string): FieldMapping {
  const byName = new Map(fields.map((field) => [field.name, field.id]));
  const mapped: FieldMapping['fields'] = {};
  for (const row of BS_FIELDS) {
    const id = byName.get(row.name);
    if (id) mapped[row.field] = id;
  }
  return { projectIds: [projectId], fields: mapped };
}

function configSignature(config: BsConfig): string {
  const fields = Object.entries(config.mapping.fields)
    .flatMap(([key, value]) => (typeof value === 'string' && value.length > 0 ? [[key, value] as const] : []))
    .sort((left, right) => left[0].localeCompare(right[0]));
  const faultCodes = config.faultCodes.map((option) => (
    option.label ? { code: option.code, label: option.label } : { code: option.code }
  ));
  return JSON.stringify({
    installationId: config.installationId,
    investigationProjectKey: config.investigationProjectKey ?? '',
    projectIds: [...config.mapping.projectIds],
    fields,
    faultCodes,
    requestTypeFieldId: config.requestTypeFieldId ?? '',
  });
}

// Project names are unique per site: if ours is taken, add the key.
async function withFreeName<T>(name: string, key: string, create: (name: string) => Promise<T>): Promise<T> {
  try {
    return await create(name);
  } catch (error) {
    if (!/name already exists/i.test(message(error))) throw error;
    return create(`${name} (${key})`);
  }
}

export async function advanceProvision(
  input: { accountId: string; projectKey: string; investigationProjectKey: string; deadlineMs: number },
  deps: ProvisionDeps,
): Promise<ProvisionResult> {
  const projectKey = input.projectKey.trim() || 'RMA';
  const investigationProjectKey = input.investigationProjectKey.trim() || 'BSI';
  let stored = await deps.getProvision();
  if (!stored || stored.projectKey !== projectKey || stored.investigationProjectKey !== investigationProjectKey) {
    stored = { projectKey, investigationProjectKey, steps: blankSteps() };
    await deps.putProvision(stored);
  }
  const record = stored;
  for (const id of STEP_IDS) {
    if (!record.steps.some((step) => step.id === id)) {
      record.steps.push({ id, status: 'pending', detail: STEP_LABELS[id] });
    }
  }

  const run = async (id: StepId, work: () => Promise<string>): Promise<'done' | 'stop' | 'failed'> => {
    const step = stepAt(record, id);
    if (step.status === 'done') return 'done';
    if (deps.nowMs() >= input.deadlineMs) return 'stop';
    try {
      step.detail = await work();
      step.status = 'done';
      await deps.putProvision(record);
      return 'done';
    } catch (error) {
      step.status = 'failed';
      step.detail = message(error);
      await deps.putProvision(record);
      return 'failed';
    }
  };

  const rma = await run('rma', async () => {
    if (!input.accountId) throw new Error('no account id');
    const existing = await deps.getProject(projectKey);
    if (existing) {
      if (existing.projectTypeKey !== 'service_desk') throw new Error(`${projectKey} is not a service desk`);
      record.rmaProjectId = existing.id;
      return `Using project ${projectKey}`;
    }
    const created = await withFreeName(RMA_PROJECT_NAME, projectKey, (name) => deps.createServiceProject({
      key: projectKey,
      name,
      leadAccountId: input.accountId,
    }));
    if (created.projectTypeKey !== 'service_desk') throw new Error(`${projectKey} is not a service desk`);
    record.rmaProjectId = created.id;
    return `Created project ${projectKey}`;
  });
  if (rma !== 'done') return resultOf(record);

  const investigation = await run('investigation', async () => {
    const existing = await deps.getProject(investigationProjectKey);
    if (existing) {
      if (existing.style !== 'classic') throw new Error(COMPANY_MANAGED);
      return `Using project ${investigationProjectKey}`;
    }
    const created = await withFreeName(INVESTIGATION_PROJECT_NAME, investigationProjectKey, (name) => deps.createBusinessProject({
      key: investigationProjectKey,
      name,
      leadAccountId: input.accountId,
    }));
    if (created.style !== 'classic') throw new Error(COMPANY_MANAGED);
    return `Created project ${investigationProjectKey}`;
  });
  if (investigation !== 'done') return resultOf(record);

  const fields = await run('fields', async () => {
    const known = await deps.listFields();
    let created = 0;
    for (const spec of PROVISION_FIELDS) {
      let field = known.find((item) => item.name === spec.name);
      if (!field) {
        field = await deps.createField(spec);
        known.push(field);
        created += 1;
      }
      if (!spec.options) continue;
      const have = await deps.fieldOptions(field.id);
      const missing = spec.options.filter((option) => !have.includes(option));
      if (missing.length > 0) await deps.addFieldOptions(field.id, [...missing]);
    }
    return created === 0 ? 'BS fields are ready' : `Created ${created} BS fields`;
  });
  if (fields !== 'done') return resultOf(record);

  const screens = await run('screens', async () => {
    const known = await deps.listFields();
    const ids: string[] = [];
    for (const spec of PROVISION_FIELDS) {
      const field = known.find((item) => item.name === spec.name);
      if (!field) throw new Error(`Field ${spec.name} was not found`);
      ids.push(field.id);
    }
    const added = await deps.addFieldsToScreens(projectKey, ids);
    return added === 0 ? 'BS fields are on the screens' : 'Added BS fields to the screens';
  });
  if (screens !== 'done') return resultOf(record);

  const requestType = await run('request-type', async () => {
    const desk = await deps.serviceDesk(projectKey);
    if (!desk || !desk.serviceDeskId) throw new Error(`Could not read the service desk for ${projectKey}`);
    let type = desk.requestTypes.find((item) => item.name === RMA_REQUEST_TYPE_NAME);
    let created = false;
    if (!type) {
      const projectId = record.rmaProjectId;
      if (!projectId) throw new Error(`Project ${projectKey} was not found`);
      const issueType = pickRequestIssueType(await deps.projectIssueTypes(projectId));
      if (!issueType) throw new Error(`No request issue type in ${projectKey}`);
      type = await deps.createRequestType({
        serviceDeskId: desk.serviceDeskId,
        name: RMA_REQUEST_TYPE_NAME,
        description: 'Return a faulty unit',
        issueTypeId: issueType.id,
      });
      created = true;
    }
    const known = await deps.listFields();
    const projectId = record.rmaProjectId ?? '';
    const covers = await deps.intakeFormCovers(projectKey, type.id);
    if (!covers) {
      const form = await deps.provisionIntakeForm(projectKey, Number(type.id), fieldMapping(known, projectId));
      if (!form.ok) throw new Error(form.reason || 'Intake form was not created');
    }
    return created
      ? `Created request type ${RMA_REQUEST_TYPE_NAME}`
      : `Request type ${RMA_REQUEST_TYPE_NAME} is ready`;
  });
  if (requestType !== 'done') return resultOf(record);

  const permissions = await run('permissions', async () => {
    try {
      const roles = await deps.projectRoles();
      const addon = roles.find((role) => role.name === ADDON_ROLE);
      const admins = roles.find((role) => role.name === ADMIN_ROLE);
      if (!addon) throw new Error(`Project role ${ADDON_ROLE} was not found`);
      if (!admins) throw new Error(`Project role ${ADMIN_ROLE} was not found`);
      const group = await deps.ensureGroup(QUALITY_GROUP);
      const accounts = await deps.policyAccountIds();
      const accountIds = accounts.length > 0 ? accounts : [input.accountId];
      const wanted = investigationGrants({
        addonRoleId: addon.id,
        adminRoleId: admins.id,
        groupName: group.name,
        ...(group.groupId ? { groupId: group.groupId } : {}),
        accountIds,
      });
      const schemes = await deps.permissionSchemes();
      const existing = schemes.find((scheme) => scheme.name === RESTRICTED_SCHEME_NAME);
      const schemeId = existing
        ? existing.id
        : (await deps.createPermissionScheme(RESTRICTED_SCHEME_NAME, wanted)).id;
      if (existing) {
        for (const grant of wanted) {
          if (existing.grants.some((have) => sameGrant(have, grant))) continue;
          await deps.addPermissionGrant(existing.id, grant);
        }
      }
      const assigned = await deps.assignedScheme(investigationProjectKey);
      if (assigned !== schemeId) await deps.assignScheme(investigationProjectKey, schemeId);
      return `Permission scheme ${RESTRICTED_SCHEME_NAME} is assigned to ${investigationProjectKey}`;
    } catch (error) {
      // Jira Free has no custom permission schemes. BatchShield still works; the panel hides keys a viewer cannot open.
      if (/Jira 403/.test(message(error))) return FREE_PLAN_PERMISSIONS(investigationProjectKey);
      throw error;
    }
  });
  if (permissions !== 'done') return resultOf(record);

  const config = await run('config', async () => {
    const projectId = record.rmaProjectId;
    if (!projectId) throw new Error(`Project ${projectKey} was not found`);
    const before = await deps.getConfig();
    const detected = await deps.detectConfig(projectId);
    const projectIds = [...detected.mapping.projectIds];
    // Keep intake projects added earlier (such as RMA-EU) while they still exist.
    for (const id of before?.mapping.projectIds ?? []) {
      if (!projectIds.includes(id) && await deps.getProject(id)) projectIds.push(id);
    }
    detected.mapping = { ...detected.mapping, projectIds };
    detected.investigationProjectKey = investigationProjectKey;
    if (before?.installationId) detected.installationId = before.installationId;
    if (before && configSignature(before) === configSignature(detected)) return 'Configuration is ready';
    await deps.setConfig(detected);
    return 'Configuration saved';
  });
  if (config !== 'done') return resultOf(record);

  return resultOf(record);
}
