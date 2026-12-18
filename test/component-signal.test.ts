import { describe, expect, it } from 'vitest';
import { componentSignals, stableRatio, type Lot, type Unit } from '../src/core/index';

const T = '2026-12-17T12:00:00.000Z';
const DAY = 86_400_000;
const at = (days: number) => new Date(Date.parse(T) + days * DAY).toISOString();

function lot(over: Partial<Lot> = {}): Lot {
  return {
    lotId: 'B26-09',
    revision: 'r1',
    product: 'VoltHome Charger Gen-3',
    componentFamily: 'relay-module',
    shippedUnits: 120,
    shipStart: at(-110),
    baselineRatePerWindow: 0.005,
    windowDays: 90,
    countRule: { all: true },
    unitReplacementCents: 1,
    fieldKitCents: 1,
    source: 'test',
    effectiveDate: T,
    importedBy: 'admin',
    importedAt: T,
    supplier: 'Northline Components',
    componentLot: 'NC-RLY-2609',
    ...over,
  };
}

function units(lotId: string, count: number): Unit[] {
  return Array.from({ length: count }, (_, index) => {
    const id = `${lotId}-${index}`;
    return {
      unitId: id,
      serial: id,
      lot: { status: 'RESOLVED', lotId, method: 'BATCH' },
      observedAt: at(-1),
      issueIds: [id],
      ticketKeys: [id],
      canonicalIssueId: id,
      evidenceIds: [],
      effectiveEvidence: [],
      conflicts: [],
    };
  });
}

const current = lot();
const next = lot({ lotId: 'B26-10', serialPrefix: 'VH3-B2610-', shippedUnits: 160 });

describe('componentSignals', () => {
  it('suspects a shared part batch and marks the lot the per-lot rule misses', () => {
    const group = componentSignals([current, next], [...units('B26-09', 5), ...units('B26-10', 2)], T);
    expect(group).toHaveLength(1);
    const signal = group[0]!;
    expect(signal.supplier).toBe('Northline Components');
    expect(signal.componentLot).toBe('NC-RLY-2609');
    expect(signal.lotIds).toEqual(['B26-09', 'B26-10']);
    expect(signal.members.map((member) => member.lotId)).toEqual(['B26-09', 'B26-10']);
    expect(signal.members.map((member) => member.status)).toEqual(['SUSPECTED', 'NORMAL']);
    expect(signal.members.map((member) => member.n)).toEqual([5, 2]);
    expect(signal.n).toBe(7);
    expect(signal.expectedCount).toBeCloseTo(1.4, 10);
    expect(signal.multiplier).toBe(stableRatio(7, signal.expectedCount!));
    expect(signal.multiplier).toBe(5);
    expect(signal.status).toBe('SUSPECTED');
    expect(signal.atRiskLotIds).toEqual(['B26-10']);
  });

  it('ignores a component batch that is in only one lot', () => {
    expect(componentSignals([current], units('B26-09', 5), T)).toEqual([]);
  });

  it('ignores a lot with no supplier or no component batch', () => {
    const blank = lot({ lotId: 'B26-11', supplier: '   ', componentLot: 'NC-RLY-2609' });
    const missing = lot({ lotId: 'B26-12', supplier: 'Northline Components', componentLot: undefined });
    expect(componentSignals([current, blank, missing], units('B26-09', 5), T)).toEqual([]);
  });

  it('groups on a trimmed case-insensitive key and keeps the first lot’s casing', () => {
    const messy = lot({
      lotId: 'B26-10',
      shippedUnits: 160,
      supplier: ' northline COMPONENTS ',
      componentLot: ' nc-rly-2609 ',
    });
    const group = componentSignals([messy, current], [...units('B26-09', 5), ...units('B26-10', 2)], T);
    expect(group).toHaveLength(1);
    expect(group[0]!.supplier).toBe('Northline Components');
    expect(group[0]!.componentLot).toBe('NC-RLY-2609');
    expect(group[0]!.lotIds).toEqual(['B26-09', 'B26-10']);
  });

  it('leaves an insufficient member out of both the count and the baseline', () => {
    const thin = lot({ lotId: 'B26-00', baselineRatePerWindow: 0, serialPrefix: 'VH3-B2600-' });
    const group = componentSignals(
      [current, thin],
      [...units('B26-09', 5), ...units('B26-00', 2)],
      T,
    );
    expect(group).toHaveLength(1);
    expect(group[0]!.members.find((member) => member.lotId === 'B26-00')).toMatchObject({
      n: 2,
      expectedCount: null,
      status: 'INSUFFICIENT_DATA',
    });
    expect(group[0]!.n).toBe(5);
    expect(group[0]!.expectedCount).toBeCloseTo(0.6, 10);
    expect(group[0]!.status).toBe('SUSPECTED');
    expect(group[0]!.atRiskLotIds).toEqual(['B26-00']);
  });

  it('is insufficient when no member has an expected count', () => {
    const left = lot({ lotId: 'B26-01', baselineRatePerWindow: 0 });
    const right = lot({ lotId: 'B26-02', baselineRatePerWindow: 0 });
    const group = componentSignals([left, right], [...units('B26-01', 4), ...units('B26-02', 4)], T);
    expect(group).toHaveLength(1);
    expect(group[0]!.status).toBe('INSUFFICIENT_DATA');
    expect(group[0]!.expectedCount).toBeNull();
    expect(group[0]!.multiplier).toBeNull();
    expect(group[0]!.n).toBe(0);
    expect(group[0]!.atRiskLotIds).toEqual(['B26-01', 'B26-02']);
  });
});
