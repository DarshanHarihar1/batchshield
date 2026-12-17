import { hashId, type Policy } from '../core/index';

export type PolicyEdit = {
  approverAccountId: string;
  investigationOwnerAccountId: string;
  safetyReviewerAccountId: string;
  sopTitle: string;
  revision: string;
  reviewDueAt: string;
};

export type PolicyResult = { ok: true; policy: Policy } | { ok: false; errors: string[] };

function required(value: string, label: string, errors: string[]) {
  if (value.trim().length === 0) errors.push(`${label} is required`);
}

function withHash(policy: Omit<Policy, 'contentHash'>): Policy {
  return { ...policy, contentHash: hashId(policy) };
}

export function editPolicy(current: Policy, edit: PolicyEdit): PolicyResult {
  const errors: string[] = [];
  required(edit.approverAccountId, 'Approver account id', errors);
  required(edit.investigationOwnerAccountId, 'Owner account id', errors);
  required(edit.safetyReviewerAccountId, 'Safety reviewer account id', errors);
  required(edit.sopTitle, 'SOP title', errors);
  required(edit.revision, 'Revision', errors);
  const due = Date.parse(edit.reviewDueAt);
  if (!edit.reviewDueAt.trim() || !Number.isFinite(due)) errors.push('Review due date is not a date');
  if (errors.length > 0) return { ok: false, errors };
  const { contentHash: _dropped, ...body } = current;
  return {
    ok: true,
    policy: withHash({
      ...body,
      approverAccountId: edit.approverAccountId.trim(),
      investigationOwnerAccountId: edit.investigationOwnerAccountId.trim(),
      safetyReviewerAccountId: edit.safetyReviewerAccountId.trim(),
      sopTitle: edit.sopTitle.trim(),
      revision: edit.revision.trim(),
      reviewDueAt: new Date(due).toISOString(),
    }),
  };
}

export async function savePolicy(
  edit: PolicyEdit,
  deps: {
    listCurrentLots(): Promise<{ componentFamily: string }[]>;
    getActivePolicy(componentFamily: string): Promise<Policy | undefined>;
    putPolicy(policy: Policy): Promise<void>;
  },
): Promise<PolicyResult> {
  const lots = await deps.listCurrentLots();
  const families = [...new Set(lots.map((lot) => lot.componentFamily))];
  const policies: Policy[] = [];
  for (const family of families) {
    const policy = await deps.getActivePolicy(family);
    if (policy) policies.push(policy);
  }
  const unique = new Map(policies.map((policy) => [`${policy.policyId}:${policy.revision}`, policy]));
  if (unique.size === 0) return { ok: false, errors: ['No policy is loaded'] };
  if (unique.size > 1) return { ok: false, errors: ['More than one policy is loaded'] };
  const current = [...unique.values()][0];
  if (!current) return { ok: false, errors: ['No policy is loaded'] };
  const next = editPolicy(current, edit);
  if (!next.ok) return next;
  await deps.putPolicy(next.policy);
  return next;
}
