import { draftEvidenceRequest, explainUnits, updateSafetyBrief } from './application/agent';
import { briefWording, evidenceRequestWording } from './adapters/llm';
import { buildDeps } from './wiring';

function requestFrom(payload, context) {
  const jira = payload && payload.context && payload.context.jira ? payload.context.jira : {};
  const rawId = jira.issueId;
  const issueId = rawId === undefined || rawId === null ? '' : String(rawId);
  const issueKey = typeof jira.issueKey === 'string' ? jira.issueKey : '';
  const accountId = context && typeof context.accountId === 'string' ? context.accountId : '';
  const request = { issueId, issueKey, accountId };
  if (typeof payload?.serial === 'string' && payload.serial.trim()) request.serial = payload.serial;
  return request;
}

const FAILED = {
  NOT_VISIBLE: "You can't see every ticket involved, so nothing was shown or changed.",
  NO_UNIT: 'No BatchShield unit matches this request or serial.',
  NO_ISSUE: 'Open a request first.',
  NO_INVESTIGATION: 'This request is not part of an open investigation.',
  NO_SAFETY_ISSUE: 'The investigation has no safety-review issue yet.',
  UNCONFIRMED: 'Could not check for an earlier post. Nothing was posted; try again.',
  NOTHING_TO_ASK: 'Nothing needs to be asked of the customer. Nothing was posted.',
};

// The agent repeats `message`, so it never has to infer what happened.
function said(result, ok) {
  return { ...result, message: result.ok ? ok(result) : FAILED[result.reason] ?? result.reason };
}

export async function explainUnit(payload, context) {
  return said(await explainUnits(requestFrom(payload, context), buildDeps()), r => `${r.units.length} unit(s) explained.`);
}

export async function draftEvidence(payload, context) {
  const result = await draftEvidenceRequest(requestFrom(payload, context), buildDeps(), { evidenceRequestWording });
  return said(result, r =>
    r.existing
      ? 'A draft for this evidence gap already exists on the request. Nothing new was posted.'
      : 'Draft posted as an internal comment. The assignee checks it, then sends it.');
}

export async function safetyBrief(payload, context) {
  const result = await updateSafetyBrief(requestFrom(payload, context), buildDeps(), { briefWording });
  return said(result, r =>
    r.existing
      ? 'The brief already matches the current facts. Nothing new was posted.'
      : `Brief posted on ${r.issueKey}.`);
}
