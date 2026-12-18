import { describe, expect, it } from 'vitest';
import type { AppDeps } from '../src/application/deps';
import { lotStatus, lotsOverview } from '../src/application/lot-status';
import { loadWorld, recompute, type Snapshot } from '../src/application/recompute';
import { panelView } from '../src/application/viewer';
import { harness } from './harness';

const SENTENCE = 'Shared part batch: NC-RLY-2609 from Northline Components is in lots B25-11, B26-09. 6 reports against 1.85 expected (3.2×), suspected signal.';
const AT_RISK = `${SENTENCE} This lot is not suspicious on its own.`;
const COUNTS = 'Shared part batch: NC-RLY-2609 from Northline Components. 6 reports against 1.85 expected (3.2×), suspected signal.';
const AGENT = 'Shared part batch NC-RLY-2609 from Northline Components is in lots B25-11, B26-09: 6 reports against 1.85 expected, 3.2×, suspected signal.';
const AGENT_COUNTS = 'Shared part batch NC-RLY-2609 from Northline Components: 6 reports against 1.85 expected, 3.2×, suspected signal.';

async function recomputeNow(deps: AppDeps): Promise<Snapshot> {
  const nowMs = deps.nowMs();
  return recompute(deps, { nowMs, runAutomatic: true, deadlineMs: nowMs + 50_000 });
}

async function stamp(h: ReturnType<typeof harness>, lotId: string): Promise<void> {
  const stored = (await h.deps.listCurrentLots()).find((lot) => lot.lotId === lotId);
  if (!stored) throw new Error(`missing ${lotId}`);
  await h.demo.putLot({ ...stored, supplier: 'Northline Components', componentLot: 'NC-RLY-2609' });
}

describe('shared part batch', () => {
  it('shows the suspected group on the panel, the lots page, and lot status', async () => {
    const h = harness();
    await recomputeNow(h.deps);
    await stamp(h, 'B26-09');
    expect((await lotsOverview(h.deps)).sharedBatches).toEqual([]);

    await stamp(h, 'B25-11');
    const world = await loadWorld(h.deps, h.deps.nowMs());
    if (!world) throw new Error('missing world');
    expect(world.componentSignals).toHaveLength(1);
    const group = world.componentSignals[0];
    if (!group) throw new Error('missing group');
    expect(group).toMatchObject({
      supplier: 'Northline Components',
      componentLot: 'NC-RLY-2609',
      lotIds: ['B25-11', 'B26-09'],
      n: 6,
      status: 'SUSPECTED',
      atRiskLotIds: ['B25-11'],
    });
    expect(group.expectedCount).toBeCloseTo(1.85, 5);
    expect(await h.deps.getOpenInvestigationId('B25-11')).toBeUndefined();

    const key = (await h.lot()).investigationIssueKey;
    if (!key) throw new Error('missing investigation key');

    const suspected = await panelView('20001', 'admin', h.deps);
    if (suspected.partial || suspected.state !== 'INVESTIGATION') throw new Error('expected the investigation view');
    expect(suspected.sharedPart).toEqual({ sentence: SENTENCE, atRisk: false, countsOnly: false, links: [] });

    const quiet = await panelView('20007', 'admin', h.deps);
    if (quiet.partial || quiet.state !== 'NO_SIGNAL') throw new Error('expected no signal on the other lot');
    expect(quiet.sharedPart).toEqual({
      sentence: AT_RISK,
      atRisk: true,
      countsOnly: false,
      links: [{ key }],
      holdLine: `Not held: ${key} needs this lot in its hold, and it is not held yet. Check before shipping a replacement from this lot.`,
    });

    const page = await lotsOverview(h.deps);
    expect(page.lots.map((lot) => lot.lotId)).toEqual(['B26-09', 'B25-11', 'B26-10']);
    expect(page.sharedBatches).toEqual([{
      componentLot: 'NC-RLY-2609',
      supplier: 'Northline Components',
      lotIds: ['B25-11', 'B26-09'],
      countsOnly: false,
      n: 6,
      expectedCount: group.expectedCount,
      multiplier: group.multiplier,
      atRiskLotIds: ['B25-11'],
    }]);
    const quietRow = page.lots.find((lot) => lot.lotId === 'B25-11');
    expect(quietRow && !quietRow.partial && quietRow.containment).toBe(`Needed for ${key}, not held`);

    const status = await lotStatus({}, h.deps);
    expect(status.message).toBe(`1 suspected lot: B26-09, 5 units, 8.3× expected. ${AGENT} Not complete: 2 gaps`);
    if (suspected.containment?.certificate) {
      expect(suspected.containment.certificate.headline).toBe('Not complete: 2 gaps');
      expect(suspected.containment.certificate.countsOnly).toBe(false);
    }
  });

  it('gives a restricted viewer counts only, with no lot ids, serials, or hidden keys', async () => {
    const h = harness();
    await recomputeNow(h.deps);
    await stamp(h, 'B26-09');
    await stamp(h, 'B25-11');
    const key = (await h.lot()).investigationIssueKey ?? 'BSI-';
    h.hidden.add('20007');

    const view = await panelView('20001', 'admin', h.deps);
    if (view.partial || view.state !== 'INVESTIGATION') throw new Error('expected the investigation view');
    expect(view.sharedPart).toEqual({ sentence: COUNTS, atRisk: false, countsOnly: true, links: [] });
    const card = JSON.stringify(view.sharedPart);
    expect(card).not.toContain('B25-11');
    expect(card).not.toContain('B26-09');
    expect(card).not.toContain('VH3-');
    expect(card).not.toContain(key);

    const page = await lotsOverview(h.deps);
    expect(page.sharedBatches).toEqual([{
      componentLot: 'NC-RLY-2609',
      supplier: 'Northline Components',
      lotIds: [],
      countsOnly: true,
      n: 6,
      expectedCount: expect.closeTo(1.85, 5),
      multiplier: expect.closeTo(6 / 1.85, 5),
      atRiskLotIds: [],
    }]);
    const batch = JSON.stringify(page.sharedBatches);
    expect(batch).not.toContain('B25-11');
    expect(batch).not.toContain('B26-09');
    expect(batch).not.toContain('VH3-');

    const status = await lotStatus({}, h.deps);
    expect(status.message).toBe(`1 suspected lot: B26-09, 5 units, 8.3× expected. ${AGENT_COUNTS} Not complete: 2 gaps`);
    expect(status.message).not.toContain('B25-11');
    expect(view.containment.certificate?.countsOnly).toBe(true);
    const certificate = JSON.stringify(view.containment.certificate);
    expect(certificate).not.toContain('B25-11');
    expect(certificate).not.toContain('B26-09');
    expect(certificate).not.toContain('VH3-');
    expect(status.message).not.toContain('VH3-');
    expect(status.message).not.toContain(key);
  });
});
