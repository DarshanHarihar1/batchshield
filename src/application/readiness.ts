import type { Lot, Policy } from '../core/index';
import { RMA_REQUEST_TYPE_NAME } from './demo-seed';
import { BS_FIELDS, missingBsFields, type BsConfig } from './config';

export type ReadinessItem = {
  id: string;
  ok: boolean;
  label: string;
  fix?: string;
  link?: string;
  note?: string;
};

export type PolicyForm = {
  approverAccountId: string;
  investigationOwnerAccountId: string;
  safetyReviewerAccountId: string;
  sopTitle: string;
  revision: string;
  reviewDueAt: string;
};

export type RequestTypeInfo = {
  id: string;
  name: string;
  groupIds: string[];
  portalId?: string;
};

export type ReadinessDeps = {
  getConfig(): Promise<BsConfig | undefined>;
  findFieldIdsByName(names: string[]): Promise<Record<string, string>>;
  /** Field ids present on the project's screens. Null when the screens could not be read. */
  fieldsOnScreens(projectKey: string): Promise<string[] | null>;
  /** Null when the service desk could not be read. */
  serviceDesk(projectKey: string): Promise<{ serviceDesk: boolean; requestTypes: RequestTypeInfo[] } | null>;
  intakeFormCovers(projectKey: string, requestTypeId: string): Promise<boolean>;
  appCanCreateIssues(projectKey: string): Promise<boolean>;
  /** Null when the account's groups could not be read. */
  accountGroups(accountId: string): Promise<string[] | null>;
  listCurrentLots(): Promise<Lot[]>;
  getActivePolicy(componentFamily: string): Promise<Policy | undefined>;
  pingLlm(): Promise<boolean>;
};

export type ReadinessReport = {
  items: ReadinessItem[];
  policy: PolicyForm | null;
  /** Stored config names both projects and the readiness fields exist. */
  provisioned: boolean;
};

/** Step 1 is done when config has the RMA project, the investigation project, and every readiness field. */
export function isProvisionedSite(config: BsConfig | undefined, fieldIds: Record<string, string>): boolean {
  if (!config) return false;
  const rma = config.mapping.projectIds.some((id) => typeof id === 'string' && id.trim().length > 0);
  const investigation = typeof config.investigationProjectKey === 'string' && config.investigationProjectKey.trim().length > 0;
  const mapped = missingBsFields(config.mapping).length === 0;
  const fieldsExist = BS_FIELDS.every((row) => {
    const id = fieldIds[row.name];
    return typeof id === 'string' && id.length > 0;
  });
  return rma && investigation && mapped && fieldsExist;
}

function item(
  id: string,
  ok: boolean,
  label: string,
  extra?: { fix?: string; link?: string; note?: string },
): ReadinessItem {
  const row: ReadinessItem = { id, ok, label };
  if (!ok && extra?.fix) row.fix = extra.fix;
  if (extra?.link) row.link = extra.link;
  if (extra?.note) row.note = extra.note;
  return row;
}

function policyForm(policy: Policy): PolicyForm {
  return {
    approverAccountId: policy.approverAccountId,
    investigationOwnerAccountId: policy.investigationOwnerAccountId,
    safetyReviewerAccountId: policy.safetyReviewerAccountId,
    sopTitle: policy.sopTitle,
    revision: policy.revision,
    reviewDueAt: policy.reviewDueAt,
  };
}

function agentGroup(name: string): boolean {
  const text = name.toLowerCase();
  return text.includes('servicemanagement') || text.includes('servicedesk');
}

export async function loadReadiness(
  projectKey: string,
  investigationProjectKey: string,
  accountId: string,
  deps: ReadinessDeps,
): Promise<ReadinessReport> {
  const config = await deps.getConfig();
  const names = BS_FIELDS.map((row) => row.name);
  let fieldIds: Record<string, string> = {};
  try {
    fieldIds = await deps.findFieldIdsByName(names);
  } catch {
    fieldIds = {};
  }
  const missing = config ? missingBsFields(config.mapping) : names;
  const fieldsExist = names.every((name) => typeof fieldIds[name] === 'string' && fieldIds[name].length > 0);
  const fieldsOk = !!config && missing.length === 0 && fieldsExist;

  let screensOk = false;
  let screensNote: string | undefined;
  if (!fieldsOk || !config) {
    screensOk = false;
  } else {
    let onScreens: string[] | null = null;
    try {
      onScreens = await deps.fieldsOnScreens(projectKey);
    } catch {
      onScreens = null;
    }
    if (onScreens === null) {
      screensOk = true;
      screensNote = 'Could not read the project screens.';
    } else {
      const wanted = Object.values(config.mapping.fields).filter((id): id is string => typeof id === 'string' && id.length > 0);
      const have = new Set(onScreens);
      screensOk = wanted.length > 0 && wanted.every((id) => have.has(id));
    }
  }

  let desk: { serviceDesk: boolean; requestTypes: RequestTypeInfo[] } | null = null;
  try {
    desk = await deps.serviceDesk(projectKey);
  } catch {
    desk = null;
  }
  let serviceDesk = false;
  let serviceNote: string | undefined;
  if (desk === null) {
    serviceDesk = true;
    serviceNote = 'Could not read the service desk.';
  } else {
    serviceDesk = desk.serviceDesk;
  }
  const requestType = desk?.requestTypes.find((entry) => entry.name === RMA_REQUEST_TYPE_NAME);
  let formOn = false;
  if (requestType) {
    try {
      formOn = await deps.intakeFormCovers(projectKey, requestType.id);
    } catch {
      formOn = false;
    }
  }
  const requestOk = !!requestType && formOn;
  const inGroup = !!requestType && requestType.groupIds.length > 0;
  const portalLink = `/jira/servicedesk/projects/${projectKey}/settings/request-types`;

  const invKey = investigationProjectKey || 'BSI';
  let canCreate = false;
  try {
    canCreate = await deps.appCanCreateIssues(invKey);
  } catch {
    canCreate = false;
  }

  const lots = await deps.listCurrentLots();
  const policies: Policy[] = [];
  const seenFamilies = new Set<string>();
  for (const lot of lots) {
    if (seenFamilies.has(lot.componentFamily)) continue;
    seenFamilies.add(lot.componentFamily);
    const policy = await deps.getActivePolicy(lot.componentFamily);
    if (policy) policies.push(policy);
  }
  const lotsOk = lots.length > 0 && seenFamilies.size > 0 && policies.length === seenFamilies.size;
  const onePolicy = policies.length === 1 ? policies[0] : undefined;
  const approverId = onePolicy?.approverAccountId || accountId;
  let groups: string[] | null = null;
  let groupsKnown = true;
  if (!approverId) {
    groupsKnown = false;
  } else {
    try {
      groups = await deps.accountGroups(approverId);
      if (groups === null) groupsKnown = false;
    } catch {
      groupsKnown = false;
    }
  }
  const licensed = !!groups && groups.some(agentGroup);

  let llmOk = false;
  try {
    llmOk = await deps.pingLlm();
  } catch {
    llmOk = false;
  }

  const items: ReadinessItem[] = [
    item('fields', fieldsOk, 'BS fields exist and are mapped', { fix: 'Click Configure' }),
    item('screens', screensOk, 'BS fields are on the RMA project screens', {
      fix: 'Click Configure',
      ...(screensNote ? { note: screensNote } : {}),
    }),
    item('request-type', requestOk, `Request type ${RMA_REQUEST_TYPE_NAME} has the intake form`, {
      fix: 'Click Create intake form',
    }),
    item('portal-group', inGroup, 'Request type is in a portal group', {
      fix: 'Add the request type to a portal group.',
      ...(inGroup ? {} : { link: portalLink }),
    }),
    item('service-desk', serviceDesk, 'RMA project is a service desk', {
      fix: `Use a Jira Service Management project for ${projectKey} so internal comments work.`,
      ...(serviceNote ? { note: serviceNote } : {}),
    }),
    item('create-issues', canCreate, `App can create issues in ${invKey}`, {
      fix: `Grant the app permission to create issues in ${invKey}.`,
    }),
    groupsKnown
      ? item('approver', licensed, 'Approver has a Jira Service Management agent licence', {
          fix: 'Give the approver a Jira Service Management agent licence.',
        })
      : item('approver', true, 'Approver has a Jira Service Management agent licence', {
          note: 'Could not check the Jira Service Management licence.',
        }),
    item('lots', lotsOk, 'Lots and policy are loaded', { fix: 'Import lots or start the demo run' }),
    item('llm', true, 'LLM reachable', llmOk ? {} : { note: 'Template wording will be used' }),
  ];

  return {
    items,
    policy: onePolicy ? policyForm(onePolicy) : null,
    provisioned: isProvisionedSite(config, fieldIds),
  };
}
