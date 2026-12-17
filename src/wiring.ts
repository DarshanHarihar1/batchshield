import { acquireLock, deleteLedger, listLedger, putLedger, releaseLock } from './adapters/ces';
import { findFieldIdsByName, getFieldOptions, readIssueForIntake } from './adapters/jira';
import {
  canSeeIssue,
  createIssue,
  findCommentsByMarker,
  findIssuesByMarker,
  findLink,
  linkIssues,
  lookupIssueByKey,
  attachIssueFile,
  displayName,
  assignIssue,
  postApproverComment,
  postComment,
  postInternalComment,
  readIssueAssignment,
  visibleIssueIds,
} from './adapters/jira-write';
import {
  deleteEvidenceForIssues,
  deleteInvestigationRecord,
  deleteTicket,
  getActivePolicy,
  getApproval,
  getConfig,
  getDemoRun,
  getInvestigation,
  getOpenInvestigationId,
  getProposal,
  getProvision,
  getTicket,
  putProvision,
  putTicket,
  listCurrentLots,
  listExtraEvidence,
  listInvestigations,
  listOutcomes,
  listTickets,
  putApproval,
  putDemoRun,
  putEvidence,
  putInvestigation,
  putLot,
  putOutcome,
  putPolicy,
  putProposal,
  setConfig,
  setOpenInvestigationId,
} from './adapters/kvs';
import { pingLlm } from './adapters/llm';
import {
  accountGroups,
  addFieldOptions,
  addFieldsToProjectScreens,
  addPermissionGrant,
  appCanCreateIssues,
  assignedPermissionScheme,
  assignPermissionScheme,
  createCustomerRequest,
  createCustomField,
  createFilter,
  createPermissionScheme,
  createProject,
  createRequestType as postRequestType,
  deleteIssue,
  deleteProject,
  restoreProject,
  ensureGroup,
  ensureServiceRequestType,
  fieldOptionValues,
  fieldsOnScreens,
  findDemoRequest,
  findFilters,
  intakeFormCovers,
  listFieldsAsUser,
  listPermissionSchemes,
  listProjectRoles,
  projectIssueTypes,
  readProject,
  readServiceDesk,
  serviceDeskForDemo,
  updateFilter,
} from './adapters/setup-jira';
import type { FieldMapping } from './core/index';
import { detectConfig } from './application/config';
import type { AppDeps } from './application/deps';
import type { DemoRunDeps } from './application/demo-run';
import { EU_PROJECT_KEY, EU_PROJECT_NAME } from './application/demo-seed';
import { ingestTicket } from './application/ingest-ticket';
import type { ProvisionDeps } from './application/provision';
import type { ReadinessDeps } from './application/readiness';
import { provisionIntakeForm as createIntakeForm } from './setup/intake-form';

/** Forge adapters behind the application boundary. Application modules do not import this. */
export function buildDeps(): AppDeps {
  return {
    getConfig,
    listTickets,
    getTicket,
    listExtraEvidence,
    putEvidence,
    listCurrentLots,
    getActivePolicy,
    getInvestigation,
    putInvestigation,
    getOpenInvestigationId,
    setOpenInvestigationId,
    listInvestigations,
    getProposal,
    putProposal,
    getApproval,
    putApproval,
    listLedger,
    putLedger,
    putOutcome,
    listOutcomes,
    acquireLock,
    releaseLock,
    createIssue,
    findIssuesByMarker,
    postInternalComment,
    postComment,
    findCommentsByMarker,
    readIssueAssignment,
    assignIssue,
    postApproverComment,
    linkIssues,
    findLink,
    visibleIssueIds,
    canSeeIssue,
    displayName,
    attachIssueFile,
    lookupIssueByKey,
    nowMs: () => Date.now(),
  };
}

/** Demo run uses the admin user for requests and the app for investigation issues. */
export function buildDemoDeps(): DemoRunDeps {
  const deps = buildDeps();
  return {
    ...deps,
    putLot,
    putPolicy,
    setConfig,
    getDemoRun,
    putDemoRun,
    deleteTicket,
    deleteEvidenceForIssues,
    deleteInvestigation: async (id) => {
      await deleteLedger(id);
      await deleteInvestigationRecord(id);
    },
    createCustomerRequest,
    findDemoRequest,
    deleteIssue,
    serviceDesk: serviceDeskForDemo,
    ingest: async (issueId) => {
      const config = await getConfig();
      if (!config) return { outcome: 'REJECTED', reason: 'NO_CONFIG' };
      return ingestTicket(issueId, {
        config,
        readIssue: (id) => readIssueForIntake(id, config),
        getTicket,
        putTicket,
        gapFill: async () => ({ ok: true, facts: { serial: null, batch: null, faultCode: null } }),
        now: () => new Date().toISOString(),
      });
    },
    prepareEuDesk: async ({ leadAccountId }) => {
      const existing = await readProject(EU_PROJECT_KEY);
      if (existing && existing.projectTypeKey !== 'service_desk') {
        return { error: `${EU_PROJECT_KEY} is not a service desk` };
      }
      if (existing) return { projectId: existing.id, created: false };
      // An earlier demo cleanup may have left RMA-EU in the trash, holding its key.
      const restored = await restoreProject(EU_PROJECT_KEY);
      if (restored) return { projectId: restored.id, created: true };
      const created = await createProject({
        key: EU_PROJECT_KEY,
        name: EU_PROJECT_NAME,
        projectTypeKey: 'service_desk',
        leadAccountId,
      });
      if (created.projectTypeKey !== 'service_desk') {
        return { error: `${EU_PROJECT_KEY} is not a service desk` };
      }
      return { projectId: created.id, created: true };
    },
    addFieldsToScreens: async (projectKey, fieldIds) => {
      await addFieldsToProjectScreens(projectKey, fieldIds);
    },
    ensureRequestType: ensureServiceRequestType,
    deleteProject,
  };
}

async function policyAccountIds(): Promise<string[]> {
  const lots = await listCurrentLots();
  const seenFamilies = new Set<string>();
  const seen = new Set<string>();
  const ids: string[] = [];
  const add = (id: string) => {
    if (!id || seen.has(id)) return;
    seen.add(id);
    ids.push(id);
  };
  for (const lot of lots) {
    if (seenFamilies.has(lot.componentFamily)) continue;
    seenFamilies.add(lot.componentFamily);
    const policy = await getActivePolicy(lot.componentFamily);
    if (!policy) continue;
    add(policy.approverAccountId);
    add(policy.investigationOwnerAccountId);
    add(policy.safetyReviewerAccountId);
  }
  return ids;
}

async function savedIntakeForm(
  projectKey: string,
  requestTypeId: number,
  mapping: FieldMapping,
): Promise<{ ok: boolean; reason?: string }> {
  const result = await createIntakeForm(projectKey, requestTypeId, mapping);
  if (result.ok) return { ok: true };
  const status = 'status' in result && typeof result.status === 'number' ? result.status : 0;
  return { ok: false, reason: status > 0 ? `Jira ${status}` : 'Intake form was not created' };
}

export function provisionDeps(): ProvisionDeps {
  return {
    nowMs: () => Date.now(),
    getProvision,
    putProvision,
    getProject: readProject,
    createServiceProject: (input) => createProject({ ...input, projectTypeKey: 'service_desk' }),
    createBusinessProject: (input) => createProject({ ...input, projectTypeKey: 'business' }),
    listFields: listFieldsAsUser,
    createField: (spec) => createCustomField(spec.name, spec.type, spec.searcherKey),
    fieldOptions: fieldOptionValues,
    addFieldOptions,
    addFieldsToScreens: addFieldsToProjectScreens,
    serviceDesk: async (projectKey) => {
      const desk = await readServiceDesk(projectKey);
      if (!desk || !desk.serviceDesk) return null;
      return {
        serviceDeskId: desk.serviceDeskId,
        requestTypes: desk.requestTypes.map((type) => ({ id: type.id, name: type.name })),
      };
    },
    projectIssueTypes,
    createRequestType: (input) => postRequestType(input.serviceDeskId, input.issueTypeId),
    intakeFormCovers,
    provisionIntakeForm: savedIntakeForm,
    projectRoles: listProjectRoles,
    ensureGroup,
    permissionSchemes: listPermissionSchemes,
    createPermissionScheme,
    addPermissionGrant,
    assignedScheme: assignedPermissionScheme,
    assignScheme: assignPermissionScheme,
    policyAccountIds,
    detectConfig: (projectId) => detectConfig(projectId, { findFieldIdsByName, getFieldOptions, getConfig }),
    getConfig,
    setConfig,
  };
}

export function readinessDeps(): ReadinessDeps {
  return {
    getConfig,
    findFieldIdsByName,
    fieldsOnScreens,
    serviceDesk: async (projectKey) => {
      const desk = await readServiceDesk(projectKey);
      if (!desk) return null;
      return { serviceDesk: desk.serviceDesk, requestTypes: desk.requestTypes };
    },
    intakeFormCovers,
    appCanCreateIssues,
    accountGroups,
    listCurrentLots,
    getActivePolicy,
    pingLlm,
  };
}

export const signalFilterDeps = { findFilters, createFilter, updateFilter };
