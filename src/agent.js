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

export async function explainUnit(payload, context) {
  return explainUnits(requestFrom(payload, context), buildDeps());
}

export async function draftEvidence(payload, context) {
  return draftEvidenceRequest(requestFrom(payload, context), buildDeps(), { evidenceRequestWording });
}

export async function safetyBrief(payload, context) {
  return updateSafetyBrief(requestFrom(payload, context), buildDeps(), { briefWording });
}
