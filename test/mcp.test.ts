import { describe, expect, it } from 'vitest';
import { S } from './core/fixture';
import {
  actionInputFrom,
  draftEvidenceRequest,
  explainUnits,
  resolveAgentRequest,
  updateSafetyBrief,
  type BriefWording,
  type EvidenceWording,
} from '../src/application/agent';
import type { AppDeps } from '../src/application/deps';
import { lotStatus, type LotStatusFull } from '../src/application/lot-status';
import { recompute } from '../src/application/recompute';
import { harness } from './harness';

const failEvidence: EvidenceWording = {
  evidenceRequestWording: async () => ({ ok: false, error: 'down' }),
};

const failBrief: BriefWording = {
  briefWording: async () => ({ ok: false, error: 'down' }),
};

async function recomputeNow(deps: AppDeps) {
  const nowMs = deps.nowMs();
  return recompute(deps, { nowMs, runAutomatic: true, deadlineMs: nowMs + 50_000 });
}

async function runAction(
  kind: 'explain' | 'draft' | 'brief',
  payload: Record<string, unknown>,
  deps: AppDeps,
  wording?: EvidenceWording,
) {
  const resolved = await resolveAgentRequest(actionInputFrom(payload, { accountId: 'agent' }), deps);
  if (!resolved.ok) return resolved;
  if (kind === 'explain') return explainUnits(resolved.request, deps);
  if (kind === 'draft') return draftEvidenceRequest(resolved.request, deps, wording ?? failEvidence);
  return updateSafetyBrief(resolved.request, deps, failBrief);
}

function fullLot(lots: { lotId: string }[], lotId: string): LotStatusFull {
  const lot = lots.find((item) => item.lotId === lotId);
  if (!lot || !('product' in lot)) throw new Error(`expected a full view of ${lotId}`);
  return lot as LotStatusFull;
}

describe('mcp actions without a Jira issue', () => {
  it('resolves each action by issueKey', async () => {
    const h = harness();
    await recomputeNow(h.deps);
    expect(actionInputFrom({ issueKey: 'RMA-1' }, { accountId: 'agent' }).issueId).toBe('');

    const explained = await runAction('explain', { issueKey: 'RMA-1' }, h.deps);
    expect(explained.ok).toBe(true);
    if (!explained.ok || !('units' in explained)) throw new Error('expected an explanation');
    expect(explained.units.map((unit) => unit.explanation.serial)).toEqual([S('00412')]);

    const drafted = await runAction('draft', { issueKey: 'RMA-4' }, h.deps);
    expect(drafted.ok).toBe(true);
    if (!drafted.ok || !('existing' in drafted) || drafted.existing) throw new Error('expected a new draft');
    expect(h.comments.filter((comment) => comment.issueId === '20004')).toHaveLength(1);

    const inv = await h.lot();
    const brief = await runAction('brief', { issueKey: 'RMA-1' }, h.deps);
    expect(brief).toEqual({ ok: true, existing: false, issueKey: inv.safetyIssueKey });
  });

  it('returns NOT_VISIBLE for an issueKey the caller cannot see', async () => {
    const h = harness();
    h.hidden.add('20004');
    const hidden = await runAction('explain', { issueKey: 'RMA-4' }, h.deps);
    expect(hidden).toEqual({ ok: false, reason: 'NOT_VISIBLE' });
    const json = JSON.stringify(hidden);
    expect(json).not.toContain(S('00418'));
    expect(json).not.toContain('RMA-6');
    expect(await runAction('draft', { issueKey: 'RMA-4' }, h.deps)).toEqual({ ok: false, reason: 'NOT_VISIBLE' });
    expect(await runAction('brief', { issueKey: 'RMA-4' }, h.deps)).toEqual({ ok: false, reason: 'NOT_VISIBLE' });
    expect(h.comments).toHaveLength(0);
  });

  it('updates the safety brief from a lotId', async () => {
    const h = harness();
    await recomputeNow(h.deps);
    const inv = await h.lot();
    const brief = await updateSafetyBrief({
      issueId: '',
      issueKey: '',
      accountId: 'admin',
      lotId: 'B26-09',
    }, h.deps, failBrief);
    expect(brief).toEqual({ ok: true, existing: false, issueKey: inv.safetyIssueKey });
    expect(h.comments.filter((comment) => comment.issueId === inv.safetyIssueId)).toHaveLength(1);
  });

  it('does not post a second draft when the same issueKey is used again', async () => {
    const h = harness();
    const first = await runAction('draft', { issueKey: 'RMA-4' }, h.deps);
    expect(first.ok).toBe(true);
    if (!first.ok || !('commentId' in first) || !('existing' in first) || first.existing) {
      throw new Error('expected a new draft');
    }
    const second = await runAction('draft', { issueKey: 'RMA-4' }, h.deps, {
      evidenceRequestWording: async () => {
        throw new Error('should not be called');
      },
    });
    expect(second).toEqual({ ok: true, existing: true, commentId: first.commentId });
    expect(h.comments).toHaveLength(1);
  });
});

describe('lot status', () => {
  it('returns the full suspected lot, and only counts when a unit ticket is hidden', async () => {
    const h = harness();
    await recomputeNow(h.deps);
    const inv = await h.lot();
    const full = await lotStatus({}, h.deps);
    expect(full.message).toBe('1 suspected lot: B26-09, 5 units, 8.3× expected. Not complete: 1 gap');
    expect(full.lots.map((lot) => lot.lotId)).toEqual(['B26-09']);
    const lot = fullLot(full.lots, 'B26-09');
    expect(lot.product).toBe('VoltHome Charger Gen-3');
    expect(lot.status).toBe('suspected');
    expect(lot.unitsCounted).toBe(5);
    expect(lot.shippedUnits).toBe(120);
    expect(lot.expectedCount).toBeCloseTo(0.6);
    expect(lot.multiplier).toBeCloseTo(5 / 0.6);
    expect(lot.investigationKey).toBe(inv.investigationIssueKey);
    expect(lot.counts).toEqual({ eligible: 3, excluded: 1, needsEvidence: 1, notCovered: 0 });
    expect(lot.needsEvidence).toEqual([{ serial: S('00418'), missing: ['installer certificate'] }]);
    expect(lot.proposalStatus).toBe('Awaiting approval');
    expect(lot.money).toEqual({ proposed: '$3,330', applied: '$0', underReview: '$0', realisedEstimate: '$0' });

    h.hidden.add('20005');
    const partial = await lotStatus({}, h.deps);
    expect(partial.lots).toEqual([{ lotId: 'B26-09', partial: true, visible: 5, total: 6 }]);
    expect(partial.message).toBe('1 lot is partly visible. Not complete: 1 gap');
    const body = JSON.stringify(partial);
    expect(body).not.toContain('VoltHome');
    expect(body).not.toContain('8.3');
    expect(body).not.toContain(S('00412'));
    expect(body).not.toContain('333000');
    const key = inv.investigationIssueKey;
    if (key) expect(body).not.toContain(key);
  });

  it('omits the investigation key when the caller cannot see that issue', async () => {
    const h = harness();
    await recomputeNow(h.deps);
    const inv = await h.lot();
    const issueId = inv.investigationIssueId;
    const key = inv.investigationIssueKey;
    if (!issueId || !key) throw new Error('missing investigation issue');
    const before = fullLot((await lotStatus({}, h.deps)).lots, 'B26-09');
    expect(before.investigationKey).toBe(key);

    h.hidden.add(issueId);
    const after = await lotStatus({}, h.deps);
    const lot = fullLot(after.lots, 'B26-09');
    expect(lot.investigationKey).toBeUndefined();
    expect(lot.unitsCounted).toBe(5);
    expect(lot.product).toBe('VoltHome Charger Gen-3');
    expect(JSON.stringify(after)).not.toContain(key);
  });
});
