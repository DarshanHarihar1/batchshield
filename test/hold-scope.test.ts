import { describe, expect, it } from 'vitest';
import type { ComponentSignal, HoldRange, Investigation, Lot, Unit } from '../src/core/index';
import { certifyHold, parseHoldRanges, parseHoldRangeText, presentHold } from '../src/core/index';

const T = '2026-12-17T12:00:00.000Z';

function lot(over: Partial<Lot> = {}): Lot {
  return {
    lotId: 'B26-09',
    revision: 'r1',
    product: 'VoltHome Charger Gen-3',
    componentFamily: 'relay-module',
    serialPrefix: 'VH3-B2609-',
    shippedUnits: 120,
    shipStart: T,
    baselineRatePerWindow: 0.005,
    windowDays: 90,
    countRule: { faultCodes: ['E-RLY-07'] },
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

function unit(lotId: string, serial: string): Unit {
  return {
    unitId: serial,
    serial,
    lot: { status: 'RESOLVED', lotId, method: 'BATCH' },
    observedAt: T,
    issueIds: [serial],
    ticketKeys: ['RMA-1'],
    canonicalIssueId: serial,
    evidenceIds: [],
    effectiveEvidence: [],
    conflicts: [],
  };
}

function investigation(over: Partial<Investigation> = {}): Investigation {
  return {
    investigationId: 'inv',
    streamId: 'stream',
    lotId: 'B26-09',
    componentFamily: 'relay-module',
    countRuleKey: 'E-RLY-07',
    episode: 1,
    status: 'OPEN',
    openedAt: T,
    detection: { detectedAt: T, n: 5, expectedCount: 1, multiplier: 5 },
    lastCheckedAt: T,
    guidance: {},
    guidanceHistory: [],
    ...over,
  };
}

function signal(lotIds: string[]): ComponentSignal {
  return {
    supplier: 'Northline Components',
    componentLot: 'NC-RLY-2609',
    lotIds,
    members: [],
    n: 7,
    expectedCount: 1,
    multiplier: 7,
    status: 'SUSPECTED',
    atRiskLotIds: lotIds.filter((id) => id !== 'B26-09'),
  };
}

const current = lot();
const shared = lot({ lotId: 'B26-10', serialPrefix: 'VH3-B2610-', shippedUnits: 120 });
const other = lot({ lotId: 'B25-11', serialPrefix: 'VH3-B2511-', shippedUnits: 250, componentLot: 'NC-RLY-2511' });
const lots = [current, shared, other];
const units = [
  unit('B26-09', 'VH3-B2609-00412'),
  unit('B26-09', 'VH3-B2609-00415'),
  unit('B26-10', 'VH3-B2610-00101'),
  unit('B26-10', 'VH3-B2610-00102'),
];

function certify(ranges: HoldRange[], extra: Partial<Investigation> = {}, lotList = lots) {
  return certifyHold({
    lots: lotList,
    units,
    componentSignals: [signal(['B26-09', 'B26-10'])],
    investigation: investigation(extra),
    ranges,
  });
}

describe('hold certificate', () => {
  it('is complete and minimal when both suspect lots are held', () => {
    const certificate = certify([{ lotId: 'B26-09' }, { lotId: 'B26-10' }]);
    const view = presentHold(certificate, [{ lotId: 'B26-09' }, { lotId: 'B26-10' }], false);
    expect(certificate.complete).toBe(true);
    expect(certificate.minimal).toBe(true);
    expect(certificate.requiredUnits).toBe(240);
    expect(certificate.heldUnits).toBe(240);
    expect(view.headline).toBe('Complete and minimal: 240 units across B26-09 and B26-10.');
    expect(view.certifiedRanges).toEqual([{ lotId: 'B26-09' }, { lotId: 'B26-10' }]);
    expect(view.required[0]).toContain('Suspected lot (2 reports)');
    expect(view.required[1]).toContain('Shares part batch NC-RLY-2609 from Northline Components (2 reports)');
  });

  it('names the shared-batch lot that was left out', () => {
    const certificate = certify([{ lotId: 'B26-09' }]);
    expect(certificate.complete).toBe(false);
    expect(certificate.gaps.map((gap) => gap.sentence)).toEqual([
      'Gap: B26-10 is not held. Its 120 units carry the same relay batch NC-RLY-2609 (2 reports).',
    ]);
    expect(certificate.gaps[0]?.serials).toEqual(['VH3-B2610-00101', 'VH3-B2610-00102']);
    expect(presentHold(certificate, [{ lotId: 'B26-09' }], true).gaps[0]).toBe(
      'Gap: one lot is not held. Its 120 units carry the same relay batch NC-RLY-2609 (2 reports).',
    );
  });

  it('treats a partial range on a prefix-only lot as a gap', () => {
    const ranges = [{ lotId: 'B26-09', fromSerial: 'VH3-B2609-00400', toSerial: 'VH3-B2609-00499' }];
    const certificate = certify([...ranges, { lotId: 'B26-10' }]);
    expect(certificate.gaps.map((gap) => gap.sentence)).toEqual([
      'Gap: B26-09 outside 00400-00499 is not held.',
    ]);
    expect(certificate.gaps[0]?.serials).toEqual([]);
    expect(presentHold(certificate, ranges, false).headline).toBe('Not complete: 1 gap');
  });

  it('accepts a partial range that matches a lot serial span exactly', () => {
    const bounded = lot({
      serialPrefix: undefined,
      serialFrom: 'VH3-B2609-00001',
      serialTo: 'VH3-B2609-00120',
      shippedUnits: 120,
    });
    const ranges = [{ lotId: 'B26-09', fromSerial: 'VH3-B2609-00001', toSerial: 'VH3-B2609-00120' }];
    const certificate = certifyHold({
      lots: [bounded],
      units: [],
      componentSignals: [],
      investigation: investigation(),
      ranges,
    });
    expect(certificate.complete).toBe(true);
    expect(certificate.minimal).toBe(true);
    expect(certificate.requiredUnits).toBe(120);
    expect(certificate.heldUnits).toBe(120);
    expect(presentHold(certificate, ranges, false).certifiedRanges).toEqual([{ lotId: 'B26-09' }]);
  });

  it('flags a hold on a lot that is not in the suspect set', () => {
    const certificate = certify([{ lotId: 'B26-09' }, { lotId: 'B26-10' }, { lotId: 'B25-11' }]);
    expect(certificate.complete).toBe(true);
    expect(certificate.minimal).toBe(false);
    expect(certificate.overHolds).toEqual([{
      lotId: 'B25-11',
      reason: 'not tied to the suspect part batch',
      sentence: 'Over-hold: B25-11 is not tied to the suspect part batch.',
      hiddenSentence: 'Over-hold: one range is not tied to the suspect part batch.',
    }]);
    expect(presentHold(certificate, [], false).headline).toBe(
      'Complete, not minimal: 1 range is not tied to the suspect batch',
    );
  });

  it('narrows the investigation lot when a cut-in has no escapes', () => {
    const bounded = lot({
      serialFrom: 'VH3-B2609-00001',
      serialTo: 'VH3-B2609-00120',
      shippedUnits: 120,
    });
    const peer = lot({ lotId: 'B26-10', serialPrefix: 'VH3-B2610-', shippedUnits: 120 });
    const cutIn = { fromSerial: 'VH3-B2609-00051', setBy: 'admin', setAt: T };
    const exact = [
      { lotId: 'B26-09', fromSerial: 'VH3-B2609-00001', toSerial: 'VH3-B2609-00050' },
      { lotId: 'B26-10' },
    ];
    const held = certifyHold({
      lots: [bounded, peer],
      units: [unit('B26-09', 'VH3-B2609-00010')],
      componentSignals: [signal(['B26-09', 'B26-10'])],
      investigation: investigation({ cutIn }),
      ranges: [{ lotId: 'B26-09' }, { lotId: 'B26-10' }],
    });
    expect(held.required.find((row) => row.lotId === 'B26-09')).toMatchObject({
      whole: false,
      fromSerial: 'VH3-B2609-00001',
      toSerial: 'VH3-B2609-00050',
      units: 50,
    });
    expect(held.complete).toBe(true);
    expect(held.minimal).toBe(false);
    expect(held.overHolds[0]?.reason).toBe('built after a fix that held');
    expect(presentHold(held, [], false).headline).toBe(
      'Complete, not minimal: 1 range is built after a fix that held',
    );

    const tight = certifyHold({
      lots: [bounded, peer],
      units: [unit('B26-09', 'VH3-B2609-00010')],
      componentSignals: [signal(['B26-09', 'B26-10'])],
      investigation: investigation({ cutIn }),
      ranges: exact,
    });
    expect(tight.complete).toBe(true);
    expect(tight.minimal).toBe(true);
    expect(presentHold(tight, exact, false).certifiedRanges).toEqual(exact);
  });

  it('keeps the whole lot and records the fix note when escapes exist', () => {
    const certificate = certify(
      [{ lotId: 'B26-09' }, { lotId: 'B26-10' }],
      { cutIn: { fromSerial: 'VH3-B2609-00400', setBy: 'admin', setAt: T } },
    );
    expect(certificate.required.find((row) => row.lotId === 'B26-09')?.whole).toBe(true);
    expect(certificate.fixNote).toBe(
      'The fix from VH3-B2609-00400 did not hold: 2 reports from units built after it.',
    );
    expect(certificate.complete).toBe(true);
    expect(certificate.minimal).toBe(true);
    expect(presentHold(certificate, [], true).fixNote).toBe(
      'The fix did not hold: 2 reports from units built after it.',
    );
  });

  it('rejects a range with a mismatched prefix, one end, or from after to', () => {
    expect(parseHoldRanges([{ lotId: 'B26-09', fromSerial: 'VH3-B2610-00400', toSerial: 'VH3-B2610-00499' }], lots)).toEqual({
      ok: false,
      reason: 'BAD_RANGE',
    });
    expect(parseHoldRanges([{ lotId: 'B26-09', fromSerial: 'VH3-B2609-00499', toSerial: 'VH3-B2609-00400' }], lots)).toEqual({
      ok: false,
      reason: 'BAD_RANGE',
    });
    expect(parseHoldRanges([{ lotId: 'B26-09', fromSerial: 'VH3-B2609-00400' }], lots)).toEqual({
      ok: false,
      reason: 'BAD_RANGE',
    });
    expect(parseHoldRanges([{ lotId: 'B99-01' }], lots)).toEqual({ ok: false, reason: 'BAD_RANGE' });
    expect(parseHoldRanges(Array.from({ length: 21 }, () => ({ lotId: 'B26-09' })), lots)).toEqual({
      ok: false,
      reason: 'BAD_RANGE',
    });
    expect(parseHoldRangeText('B26-09 all; B26-10 VH3-B2610-00101-VH3-B2610-00150', lots)).toEqual({
      ok: true,
      ranges: [
        { lotId: 'B26-09' },
        { lotId: 'B26-10', fromSerial: 'VH3-B2610-00101', toSerial: 'VH3-B2610-00150' },
      ],
    });
    expect(parseHoldRangeText('B26-09 VH3-B2609-00400', lots)).toEqual({ ok: false, reason: 'BAD_RANGE' });
  });
});

describe('report count', () => {
  it('counts a serial with two requests once', () => {
    const repeat = { ...unit('B26-09', 'VH3-B2609-00412'), issueIds: ['a', 'b'] };
    const cert = certifyHold({
      lots: [lot()],
      units: [repeat, unit('B26-09', 'VH3-B2609-00415')],
      componentSignals: [],
      investigation: investigation(),
      ranges: [],
    });
    expect(cert.required[0]?.reports).toBe(2);
  });
});
