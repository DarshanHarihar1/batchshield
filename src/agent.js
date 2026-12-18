import { actionInputFrom, draftEvidenceRequest, explainUnits, resolveAgentRequest, unitsExplained, updateSafetyBrief } from './application/agent';
import { checkHold as readHold } from './application/hold-check';
import { lotStatus as readLotStatus } from './application/lot-status';
import { briefWording, evidenceRequestWording } from './adapters/llm';
import { buildDeps } from './wiring';

async function resolvedRequest(payload, context) {
  const deps = buildDeps();
  const resolved = await resolveAgentRequest(actionInputFrom(payload, context), deps);
  return { deps, resolved };
}

const FAILED = {
  NOT_VISIBLE: "You can't see every ticket involved, so nothing was shown or changed.",
  NO_UNIT: 'No BatchShield unit matches this request or serial.',
  NO_ISSUE: 'Open a request first.',
  NO_INVESTIGATION: 'This request is not part of an open investigation.',
  NO_SAFETY_ISSUE: 'The investigation has no safety assessment yet.',
  UNCONFIRMED: 'Could not check for an earlier post. Nothing was posted; try again.',
  NOTHING_TO_ASK: 'Nothing needs to be asked of the customer. Nothing was posted.',
};

// The agent repeats `message`, so it never has to infer what happened.
function said(result, ok) {
  return { ...result, message: result.ok ? ok(result) : FAILED[result.reason] ?? result.reason };
}

export async function explainUnit(payload, context) {
  const { deps, resolved } = await resolvedRequest(payload, context);
  if (!resolved.ok) return said(resolved, () => '');
  return said(await explainUnits(resolved.request, deps), r => unitsExplained(r.units.length));
}

export async function draftEvidence(payload, context) {
  const { deps, resolved } = await resolvedRequest(payload, context);
  if (!resolved.ok) return said(resolved, () => '');
  const result = await draftEvidenceRequest(resolved.request, deps, { evidenceRequestWording });
  return said(result, r =>
    r.existing
      ? 'A draft for this evidence gap already exists on the request. Nothing new was posted.'
      : 'Draft posted as an internal comment. The assignee checks it, then sends it.');
}

export async function safetyBrief(payload, context) {
  const { deps, resolved } = await resolvedRequest(payload, context);
  if (!resolved.ok) return said(resolved, () => '');
  const result = await updateSafetyBrief(resolved.request, deps, { briefWording });
  return said(result, r =>
    r.existing
      ? 'The brief already matches the current facts. Nothing new was posted.'
      : `Brief posted on ${r.issueKey}.`);
}

const HOLD_FAILED = {
  NO_LOT: 'No lot matches.',
  NO_INVESTIGATION: 'This lot has no open investigation.',
  BAD_RANGE: 'That range is not valid.',
};

export async function checkHold(payload, context) {
  const { deps, resolved } = await resolvedRequest(payload, context);
  if (!resolved.ok) return said(resolved, () => '');
  const ranges = typeof payload?.ranges === 'string' ? payload.ranges : '';
  const result = await readHold({ ...resolved.request, ranges }, deps);
  if (!result.ok) return { ...result, message: HOLD_FAILED[result.reason] ?? result.reason };
  return result;
}

export async function lotStatus(payload, context) {
  const lotId = typeof payload?.lotId === 'string' ? payload.lotId.trim() : '';
  const serial = typeof payload?.serial === 'string' ? payload.serial.trim() : '';
  const issueKey = typeof payload?.issueKey === 'string' ? payload.issueKey.trim() : '';
  const query = {};
  if (lotId) query.lotId = lotId;
  if (serial) query.serial = serial;
  if (issueKey) query.issueKey = issueKey;
  const result = await readLotStatus(query, buildDeps());
  return said(result, r => r.message);
}
