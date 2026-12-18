import { describe, expect, it } from 'vitest';
import {
  nearestRank,
  precedentCopy,
  precedentKind,
  precedentParagraph,
  recallPrecedent,
  templateBrief,
  PRECEDENT_DISCLAIMER,
  type BriefFacts,
  type CpscRecall,
  type CpscSnapshot,
} from '../src/core/index';
import cpscRecalls from '../src/data/cpsc-recalls.json';

const notice = (over: Partial<CpscRecall> & Pick<CpscRecall, 'recallDate' | 'incidents'>): CpscRecall => ({
  recallNumber: over.recallNumber ?? over.recallDate,
  recallDate: over.recallDate,
  title: over.title ?? `Recall ${over.recallDate}`,
  url: over.url ?? `https://www.cpsc.gov/Recalls/${over.recallDate}`,
  incidents: over.incidents,
  kind: over.kind ?? 'charger or power supply',
});

function snapshot(recalls: CpscRecall[], fetchedAt = '2026-12-19'): CpscSnapshot {
  return { fetchedAt, recalls };
}

describe('precedentKind', () => {
  it('matches a power bank before a charger, on the product or the family', () => {
    expect(precedentKind({ product: 'Pocket portable charger', componentFamily: 'charger' })).toBe('power bank');
    expect(precedentKind({ product: 'Widget', componentFamily: 'Battery pack' })).toBe('power bank');
    expect(precedentKind({ product: 'Travel POWER BANK', componentFamily: 'relay-module' })).toBe('power bank');
    expect(precedentKind({ product: 'VoltHome Charger Gen-3', componentFamily: 'relay-module' })).toBe('charger or power supply');
    expect(precedentKind({ product: 'Brick', componentFamily: 'EVSE module' })).toBe('charger or power supply');
    expect(precedentKind({ product: 'Desk PSU', componentFamily: 'other' })).toBe('charger or power supply');
    expect(precedentKind({ product: 'Wall adapter', componentFamily: 'other' })).toBe('charger or power supply');
    expect(precedentKind({ product: 'Bench power supply', componentFamily: 'other' })).toBe('charger or power supply');
    expect(precedentKind({ product: 'Relay', componentFamily: 'relay-module' })).toBeNull();
  });
});

describe('nearest rank', () => {
  const sample = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];

  it('takes the observation nearest to p * (n + 1)', () => {
    // 0.25 * 11 = 2.75 → rank 3. 0.5 * 11 = 5.5 → rank 6. 0.75 * 11 = 8.25 → rank 8.
    expect(nearestRank(sample, 0.25)).toBe(3);
    expect(nearestRank(sample, 0.5)).toBe(6);
    expect(nearestRank(sample, 0.75)).toBe(8);
  });
});

describe('recallPrecedent', () => {
  const counted = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((incidents, index) =>
    notice({
      recallNumber: String(index + 1),
      recallDate: `2020-01-${String(index + 1).padStart(2, '0')}`,
      incidents,
      title: `Notice ${incidents}`,
    }),
  );

  it('returns null without a kind, without five counts, or without a finite lot count', () => {
    expect(recallPrecedent(snapshot(counted), null, 6)).toBeNull();
    expect(recallPrecedent(snapshot(counted.slice(0, 4)), 'charger or power supply', 6)).toBeNull();
    expect(recallPrecedent(snapshot(counted), 'charger or power supply', Number.NaN)).toBeNull();
    const mostlyBlank = [
      ...counted.slice(0, 4),
      notice({ recallDate: '2021-01-01', incidents: null }),
      notice({ recallDate: '2021-02-01', incidents: null }),
    ];
    expect(recallPrecedent(snapshot(mostlyBlank), 'charger or power supply', 6)).toBeNull();
  });

  it('ignores other kinds and notices with no count, and places the lot against the median', () => {
    const records = snapshot([
      ...counted,
      notice({ recallDate: '2019-05-01', incidents: 100, kind: 'power bank', recallNumber: 'pb' }),
      notice({ recallDate: '2015-01-02', incidents: null, recallNumber: 'blank' }),
    ]);
    const at = recallPrecedent(records, 'charger or power supply', 6);
    expect(at).toMatchObject({
      kind: 'charger or power supply',
      recallCount: 11,
      countedRecalls: 10,
      sinceYear: 2020,
      median: 6,
      q1: 3,
      q3: 8,
      lotReports: 6,
      position: 'at',
      fetchedAt: '2026-12-19',
    });
    expect(recallPrecedent(records, 'charger or power supply', 10)?.position).toBe('above');
    expect(recallPrecedent(records, 'charger or power supply', 1)?.position).toBe('below');
    const banks = recallPrecedent(records, 'power bank', 100);
    expect(banks).toBeNull();
  });

  it('picks the three closest counts and breaks a tie toward the newer notice', () => {
    const records = snapshot([
      notice({ recallNumber: 'old-12', recallDate: '2016-02-18', incidents: 12, title: 'Older twelve' }),
      notice({ recallNumber: 'new-12', recallDate: '2018-09-06', incidents: 12, title: 'Newer twelve' }),
      notice({ recallNumber: 'eight', recallDate: '2019-11-07', incidents: 8, title: 'Eight' }),
      notice({ recallNumber: 'far', recallDate: '2024-01-01', incidents: 40, title: 'Far' }),
      notice({ recallNumber: 'zero', recallDate: '2024-06-01', incidents: 0, title: 'Zero' }),
      notice({ recallNumber: 'blank', recallDate: '2024-07-01', incidents: null, title: 'Blank' }),
    ]);
    const stats = recallPrecedent(records, 'charger or power supply', 11);
    expect(stats?.closest.map((recall) => recall.recallNumber)).toEqual(['new-12', 'old-12', 'eight']);
    expect(stats?.countedRecalls).toBe(5);
    expect(stats?.recallCount).toBe(6);
  });
});

describe('CPSC snapshot', () => {
  it('compares a charger lot with the bundled notices', () => {
    const stats = recallPrecedent(cpscRecalls, 'charger or power supply', 11);
    expect(stats).not.toBeNull();
    if (!stats) return;
    expect(stats.countedRecalls).toBe(33);
    expect(stats.recallCount).toBe(33);
    expect(stats.median).toBe(6);
    expect(stats.q1).toBe(1);
    expect(stats.q3).toBe(19);
    expect(stats.sinceYear).toBe(2016);
    expect(stats.position).toBe('above');
    expect(stats.fetchedAt).toBe('2026-12-19');
    const copy = precedentCopy(stats);
    expect(`${copy.headline} ${copy.position}`).toBe(
      'Recall precedent: 33 CPSC recalls of chargers and power supplies for fire, burn or shock hazards since 2016. The median firm had received 6 reports when it recalled (middle half: 1 to 19). This lot has 11 reports.',
    );
    expect(copy.disclaimer).toBe(PRECEDENT_DISCLAIMER);
    expect(copy.source).toBe('Source: CPSC recall notices, snapshot Dec 19, 2026.');
    expect(copy.closest).toHaveLength(3);
    expect(copy.closest[0]).toMatchObject({ date: 'Sep 6, 2018' });
    expect(copy.closest.map((recall) => recall.url).every((url) => url.startsWith('http'))).toBe(true);
    expect(precedentParagraph(stats)).toBe(`${copy.headline} ${copy.position} ${copy.disclaimer}`);
  });
});

describe('safety brief', () => {
  const facts = (product: string, componentFamily: string): BriefFacts => ({
    lotId: 'B26-09',
    product,
    componentFamily,
    countRuleKey: 'ALL',
    n: 11,
    shippedUnits: 100,
    expectedCount: 1,
    multiplier: 2,
    baselineRatePerWindow: 0.01,
    windowDays: 90,
    daysToDetection: null,
    shipStart: '2026-01-01T00:00:00.000Z',
    checkedAt: '2026-02-01T00:00:00.000Z',
    requests: 11,
    unitsInScope: [],
    units: [],
    siblings: [],
    stateCounts: { ELIGIBLE: 0, EXCLUDED: 0, NOT_COVERED: 0, NEEDS_EVIDENCE: 0 },
  });

  it('adds one precedent paragraph and keeps the suspected-signal line', () => {
    const text = templateBrief('brief-cpsc', facts('VoltHome Charger Gen-3', 'relay-module'));
    expect(text).toContain('Suspected lot signal — not a confirmed defect.');
    expect(text).toContain(
      'Recall precedent: 33 CPSC recalls of chargers and power supplies for fire, burn or shock hazards since 2016. The median firm had received 6 reports when it recalled (middle half: 1 to 19). This lot has 11 reports.',
    );
    expect(text).toContain(PRECEDENT_DISCLAIMER);
    const relay = templateBrief('brief-relay', facts('Relay module', 'relay-module'));
    expect(relay).toContain('not a confirmed defect');
    expect(relay).not.toContain('Recall precedent:');
  });
});
