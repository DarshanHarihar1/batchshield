import { acquireLock, listLedger, putLedger, releaseLock } from './adapters/ces';
import { findFieldIdsByName, readIssueForIntake } from './adapters/jira';
import {
  canSeeIssue,
  createIssue,
  findCommentsByMarker,
  findIssuesByMarker,
  findLink,
  linkIssues,
  lookupIssueByKey,
  postComment,
  postInternalComment,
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
  getTicket,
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
  appCanCreateIssues,
  createCustomerRequest,
  createFilter,
  deleteIssue,
  fieldsOnScreens,
  findDemoRequest,
  findFilters,
  intakeFormCovers,
  readServiceDesk,
  serviceDeskForDemo,
  updateFilter,
} from './adapters/setup-jira';
import type { AppDeps } from './application/deps';
import type { DemoRunDeps } from './application/demo-run';
import { ingestTicket } from './application/ingest-ticket';
import type { ReadinessDeps } from './application/readiness';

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
    linkIssues,
    findLink,
    visibleIssueIds,
    canSeeIssue,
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
    deleteInvestigation: deleteInvestigationRecord,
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
