import { describe, expect, it } from 'vitest';
import { faultCodesFromOptions, BS_FIELDS, type BsConfig } from '../src/application/config';
import { RMA_REQUEST_TYPE_NAME } from '../src/application/demo-seed';
import {
  ADDON_ROLE,
  ADMIN_ROLE,
  INVESTIGATION_PERMISSIONS,
  INVESTIGATION_PROJECT_NAME,
  PROVISION_FIELDS,
  QUALITY_GROUP,
  RESTRICTED_SCHEME_NAME,
  RMA_PROJECT_NAME,
  advanceProvision,
  investigationGrants,
  type PermissionGrant,
  type ProvisionDeps,
  type ProvisionField,
  type ProvisionProject,
  type ProvisionRecord,
} from '../src/application/provision';

type OptionCall = { fieldId: string; options: string[] };

type Site = {
  now: number;
  freezeAfterBusiness: boolean;
  projects: Map<string, ProvisionProject>;
  fields: ProvisionField[];
  options: Map<string, string[]>;
  onScreen: Set<string>;
  requestTypes: { id: string; name: string }[];
  formCovers: boolean;
  group: { name: string; groupId: string } | null;
  scheme: { id: string; name: string; grants: PermissionGrant[] } | null;
  assigned: string | null;
  config: BsConfig | undefined;
  record: ProvisionRecord | undefined;
};

function project(key: string, projectTypeKey: string, style: string, name: string): ProvisionProject {
  return { id: `p-${key.toLowerCase()}`, key, name, projectTypeKey, style };
}

function world() {
  const log: string[] = [];
  const optionCalls: OptionCall[] = [];
  const state: Site = {
    now: 0,
    freezeAfterBusiness: false,
    projects: new Map(),
    fields: [],
    options: new Map(),
    onScreen: new Set(),
    requestTypes: [],
    formCovers: false,
    group: null,
    scheme: null,
    assigned: null,
    config: undefined,
    record: undefined,
  };

  const deps: ProvisionDeps = {
    nowMs: () => state.now,
    getProvision: async () => (state.record ? structuredClone(state.record) : undefined),
    putProvision: async (record) => {
      state.record = structuredClone(record);
    },
    getProject: async (keyOrId) => state.projects.get(keyOrId)
      ?? [...state.projects.values()].find((item) => item.id === keyOrId)
      ?? null,
    createServiceProject: async (input) => {
      log.push(`project ${input.key}`);
      const created = project(input.key, 'service_desk', '', input.name);
      state.projects.set(input.key, created);
      return created;
    },
    createBusinessProject: async (input) => {
      log.push(`project ${input.key}`);
      const created = project(input.key, 'business', 'classic', input.name);
      state.projects.set(input.key, created);
      if (state.freezeAfterBusiness) state.now = 99_000;
      return created;
    },
    listFields: async () => state.fields.map((field) => ({ ...field })),
    createField: async (spec) => {
      log.push(`field ${spec.name}`);
      const created = { id: `cf-${state.fields.length + 1}`, name: spec.name, customType: spec.type };
      state.fields.push(created);
      return { ...created };
    },
    fieldOptions: async (fieldId) => [...(state.options.get(fieldId) ?? [])],
    addFieldOptions: async (fieldId, options) => {
      const name = state.fields.find((field) => field.id === fieldId)?.name ?? fieldId;
      log.push(`options ${name} ${options.join('|')}`);
      optionCalls.push({ fieldId, options: [...options] });
      state.options.set(fieldId, [...(state.options.get(fieldId) ?? []), ...options]);
    },
    addFieldsToScreens: async (_projectKey, fieldIds) => {
      const missing = fieldIds.filter((id) => !state.onScreen.has(id));
      if (missing.length === 0) return 0;
      log.push('screens');
      for (const id of missing) state.onScreen.add(id);
      return missing.length;
    },
    serviceDesk: async (projectKey) => {
      const found = state.projects.get(projectKey);
      if (!found || found.projectTypeKey !== 'service_desk') return null;
      return {
        serviceDeskId: 'sd-1',
        requestTypes: state.requestTypes.map((type) => ({ ...type })),
      };
    },
    projectIssueTypes: async () => [{ id: 'it-1', name: 'Service request', subtask: false }],
    createRequestType: async (input) => {
      log.push('request-type');
      const created = { id: 'rt-1', name: input.name };
      state.requestTypes.push(created);
      return created;
    },
    intakeFormCovers: async () => state.formCovers,
    provisionIntakeForm: async () => {
      log.push('form');
      state.formCovers = true;
      return { ok: true };
    },
    projectRoles: async () => [
      { id: 'role-addon', name: ADDON_ROLE },
      { id: 'role-admin', name: ADMIN_ROLE },
    ],
    ensureGroup: async (name) => {
      if (state.group) return { name: state.group.name, groupId: state.group.groupId, created: false };
      log.push(`group ${name}`);
      state.group = { name, groupId: 'g1' };
      return { name, groupId: 'g1', created: true };
    },
    permissionSchemes: async () => {
      if (!state.scheme) return [];
      return [{
        id: state.scheme.id,
        name: state.scheme.name,
        grants: state.scheme.grants.map((grant) => ({ permission: grant.permission, holder: { ...grant.holder } })),
      }];
    },
    createPermissionScheme: async (name, grants) => {
      log.push('scheme');
      state.scheme = {
        id: '77',
        name,
        grants: grants.map((grant) => ({ permission: grant.permission, holder: { ...grant.holder } })),
      };
      return { id: '77' };
    },
    addPermissionGrant: async (_schemeId, grant) => {
      log.push(`grant ${grant.permission}`);
      state.scheme?.grants.push({ permission: grant.permission, holder: { ...grant.holder } });
    },
    assignedScheme: async () => state.assigned,
    assignScheme: async (projectKey, schemeId) => {
      log.push(`assign ${projectKey}`);
      state.assigned = schemeId;
    },
    policyAccountIds: async () => [],
    detectConfig: async (projectId) => {
      const fields: BsConfig['mapping']['fields'] = {};
      for (const row of BS_FIELDS) {
        const field = state.fields.find((item) => item.name === row.name);
        if (field) fields[row.field] = field.id;
      }
      const fault = state.fields.find((item) => item.name === 'BS Fault code');
      return {
        installationId: 'detected-new',
        mapping: { projectIds: [projectId], fields },
        faultCodes: faultCodesFromOptions(fault ? state.options.get(fault.id) ?? [] : []),
        investigationProjectKey: 'OLD',
      };
    },
    getConfig: async () => (state.config ? structuredClone(state.config) : undefined),
    setConfig: async (next) => {
      log.push('config');
      state.config = structuredClone(next);
    },
  };

  return { deps, log, optionCalls, state };
}

function run(site: ReturnType<typeof world>, deadlineMs: number) {
  return advanceProvision({
    accountId: 'admin',
    projectKey: 'RMA',
    investigationProjectKey: 'BSI',
    deadlineMs,
  }, site.deps);
}

describe('provision', () => {
  it('creates every object on an empty site and keeps the installation id and extra project ids', async () => {
    const site = world();
    site.state.config = {
      installationId: 'keep-me',
      mapping: { projectIds: ['p-eu'], fields: {} },
      faultCodes: [],
    };
    site.state.projects.set('EU', project('EU', 'service_desk', 'classic', 'EU'));
    const result = await run(site, 1_000_000);
    expect(result.done).toBe(true);
    const expected = ['project RMA', 'project BSI'];
    for (const spec of PROVISION_FIELDS) {
      expected.push(`field ${spec.name}`);
      if (spec.options) expected.push(`options ${spec.name} ${spec.options.join('|')}`);
    }
    expected.push('screens', 'request-type', 'form', `group ${QUALITY_GROUP}`, 'scheme', 'assign BSI', 'config');
    expect(site.log).toEqual(expected);
    expect(site.state.projects.get('RMA')).toMatchObject({
      name: RMA_PROJECT_NAME,
      projectTypeKey: 'service_desk',
    });
    expect(site.state.projects.get('BSI')).toMatchObject({
      name: INVESTIGATION_PROJECT_NAME,
      projectTypeKey: 'business',
      style: 'classic',
    });
    expect(site.state.requestTypes.map((type) => type.name)).toEqual([RMA_REQUEST_TYPE_NAME]);
    expect(site.state.scheme?.name).toBe(RESTRICTED_SCHEME_NAME);
    expect(site.state.scheme?.grants).toHaveLength(INVESTIGATION_PERMISSIONS.length * 4);
    expect(site.state.assigned).toBe(site.state.scheme?.id);
    expect(site.state.config?.installationId).toBe('keep-me');
    expect(site.state.config?.mapping.projectIds).toEqual(['p-rma', 'p-eu']);
    expect(site.state.config?.investigationProjectKey).toBe('BSI');
  });

  it('creates nothing on a site that already has every object', async () => {
    const site = world();
    site.state.projects.set('RMA', project('RMA', 'service_desk', 'classic', RMA_PROJECT_NAME));
    site.state.projects.set('BSI', project('BSI', 'business', 'classic', INVESTIGATION_PROJECT_NAME));
    const fields: BsConfig['mapping']['fields'] = {};
    for (const spec of PROVISION_FIELDS) {
      const id = `cf-${site.state.fields.length + 1}`;
      site.state.fields.push({ id, name: spec.name, customType: spec.type });
      if (spec.options) site.state.options.set(id, [...spec.options]);
      site.state.onScreen.add(id);
      const row = BS_FIELDS.find((item) => item.name === spec.name);
      if (row) fields[row.field] = id;
    }
    site.state.requestTypes.push({ id: '42', name: RMA_REQUEST_TYPE_NAME });
    site.state.formCovers = true;
    site.state.group = { name: QUALITY_GROUP, groupId: 'g1' };
    const grants = investigationGrants({
      addonRoleId: 'role-addon',
      adminRoleId: 'role-admin',
      groupName: QUALITY_GROUP,
      groupId: 'g1',
      accountIds: ['admin'],
    });
    site.state.scheme = { id: '77', name: RESTRICTED_SCHEME_NAME, grants };
    site.state.assigned = '77';
    const fault = site.state.fields.find((item) => item.name === 'BS Fault code');
    site.state.config = {
      installationId: 'keep-me',
      mapping: { projectIds: ['p-rma'], fields },
      faultCodes: faultCodesFromOptions(fault ? site.state.options.get(fault.id) ?? [] : []),
      investigationProjectKey: 'BSI',
    };
    const result = await run(site, 1_000_000);
    expect(result.done).toBe(true);
    expect(site.log).toEqual([]);
  });

  it('resumes after the clock runs out without creating the projects again', async () => {
    const site = world();
    site.state.freezeAfterBusiness = true;
    const first = await run(site, 5_000);
    expect(first.done).toBe(false);
    expect(first.steps.find((step) => step.id === 'rma')?.status).toBe('done');
    expect(first.steps.find((step) => step.id === 'investigation')?.status).toBe('done');
    expect(first.steps.find((step) => step.id === 'fields')?.status).toBe('pending');
    expect(site.log.filter((line) => line.startsWith('project '))).toEqual(['project RMA', 'project BSI']);

    site.state.now = 0;
    const second = await run(site, 1_000_000);
    expect(second.done).toBe(true);
    expect(site.log.filter((line) => line.startsWith('project '))).toEqual(['project RMA', 'project BSI']);
  });

  it('adds only the missing options on an existing select', async () => {
    const site = world();
    site.state.projects.set('RMA', project('RMA', 'service_desk', 'classic', RMA_PROJECT_NAME));
    site.state.projects.set('BSI', project('BSI', 'business', 'classic', INVESTIGATION_PROJECT_NAME));
    site.state.fields.push({
      id: 'cf-fault',
      name: 'BS Fault code',
      customType: 'com.atlassian.jira.plugin.system.customfieldtypes:select',
    });
    site.state.options.set('cf-fault', ['F01 No power']);
    await run(site, 1_000_000);
    const calls = site.optionCalls.filter((call) => call.fieldId === 'cf-fault');
    expect(calls.map((call) => call.options)).toEqual([['F02 Overheat', 'F03 Boot loop', 'E-RLY-07']]);
  });

  it('drops an earlier intake project that no longer exists', async () => {
    const site = world();
    site.state.config = {
      installationId: 'keep-me',
      mapping: { projectIds: ['p-gone'], fields: {} },
      faultCodes: [],
    };
    expect((await run(site, 1_000_000)).done).toBe(true);
    expect(site.state.config?.mapping.projectIds).toEqual(['p-rma']);
  });

  it('finishes setup on a plan without custom permission schemes', async () => {
    const site = world();
    site.deps.createPermissionScheme = async () => {
      throw new Error('Jira 403: Custom permission schemes are not available on this plan');
    };
    const result = await run(site, 1_000_000);
    expect(result.done).toBe(true);
    const permissions = result.steps.find((step) => step.id === 'permissions');
    expect(permissions?.detail).toContain('Not restricted');
    expect(site.state.config?.investigationProjectKey).toBe('BSI');
  });

  it('fails the RMA step when the project is not a service desk', async () => {
    const site = world();
    site.state.projects.set('RMA', project('RMA', 'business', 'classic', 'RMA'));
    const result = await run(site, 1_000_000);
    expect(result.done).toBe(false);
    expect(result.steps.map((step) => step.status)).toEqual([
      'failed',
      'pending',
      'pending',
      'pending',
      'pending',
      'pending',
      'pending',
    ]);
    expect(result.steps[0]?.detail).toContain('service desk');
    expect(site.log).toEqual([]);
  });
});
