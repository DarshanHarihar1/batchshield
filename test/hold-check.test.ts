import { describe, expect, it } from 'vitest';
import { checkHold } from '../src/application/hold-check';
import { setContainment } from '../src/application/containment';
import type { AppDeps } from '../src/application/deps';
import { recompute } from '../src/application/recompute';
import { harness } from './harness';

async function recomputeNow(deps: AppDeps) {
  const nowMs = deps.nowMs();
  return recompute(deps, { nowMs, runAutomatic: true, deadlineMs: nowMs + 50_000 });
}

describe('hold check', () => {
  it('explains the stored hold, a proposal, and a range the certificate rejects', async () => {
    const h = harness();
    await recomputeNow(h.deps);

    const open = await checkHold({ lotId: 'B26-09' }, h.deps);
    expect(open.ok).toBe(true);
    if (!open.ok) return;
    expect(open.message).toContain('Not complete: 1 gap');
    expect(open.message).toContain('Gap: B26-09 is not held. Its 120 units are the suspected lot');

    const proposed = await checkHold({ lotId: 'B26-09', ranges: 'B26-09 all' }, h.deps);
    expect(proposed.ok).toBe(true);
    if (!proposed.ok) return;
    expect(proposed.message).toContain('Complete and minimal: 120 units across B26-09.');

    expect(await checkHold({ lotId: 'B26-09', ranges: 'B26-09 only-one' }, h.deps)).toEqual({
      ok: false,
      reason: 'BAD_RANGE',
    });
    expect(await checkHold({ lotId: 'B99-99' }, h.deps)).toEqual({ ok: false, reason: 'NO_LOT' });
    expect(await checkHold({ lotId: 'B25-11', issueId: '20001' }, h.deps)).toEqual({
      ok: false,
      reason: 'NO_INVESTIGATION',
    });

    const inv = await h.lot();
    if (!inv.investigationIssueId) throw new Error('missing investigation issue');
    const byInvestigation = await checkHold({ issueId: inv.investigationIssueId }, h.deps);
    expect(byInvestigation.ok).toBe(true);

    expect(await setContainment({
      status: 'QUARANTINE',
      ranges: [],
      gapReason: 'Warehouse is closed',
    }, '20001', 'admin', h.deps)).toEqual({ ok: true });
    const stored = await checkHold({ issueId: '20001' }, h.deps);
    expect(stored.ok).toBe(true);
    if (!stored.ok) return;
    expect(stored.message).toContain('Not complete: 1 gap');
    expect(stored.message).toContain('Reason for the gap: Warehouse is closed');

    h.hidden.add('20005');
    const hidden = await checkHold({ lotId: 'B26-09' }, h.deps);
    expect(hidden.ok).toBe(true);
    if (!hidden.ok) return;
    expect(hidden.message).toContain('Not complete: 1 gap');
    expect(hidden.message).not.toContain('B26-09');
    expect(hidden.message).not.toContain('VH3-');
    expect(hidden.message).toContain('Gap: one lot is not held');
  });
});
