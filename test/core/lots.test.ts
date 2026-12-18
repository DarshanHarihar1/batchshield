import { describe, expect, it } from 'vitest';
import { resolveLot, serialAtOrAfter, validateLots, type Lot } from '../../src/core/index';

const T = '2026-12-17T12:00:00.000Z';

const lot = (over: Partial<Lot>): Lot => ({
  lotId: 'A',
  revision: 'r1',
  product: 'Charger',
  componentFamily: 'relay-module',
  shippedUnits: 10,
  shipStart: T,
  baselineRatePerWindow: 0.01,
  windowDays: 90,
  countRule: { all: true },
  unitReplacementCents: 1,
  fieldKitCents: 1,
  source: 'test',
  effectiveDate: T,
  importedBy: 'admin',
  importedAt: T,
  ...over,
});

describe('serialAtOrAfter', () => {
  it('uses the trailing digits and never a lexical fallback', () => {
    expect(serialAtOrAfter('VH3-B2609-00421', 'VH3-B2609-00420')).toBe(true);
    expect(serialAtOrAfter('VH3-B2609-00420', 'VH3-B2609-00420')).toBe(true);
    expect(serialAtOrAfter('VH3-B2609-00419', 'VH3-B2609-00420')).toBe(false);
    expect(serialAtOrAfter('SN-B10', 'SN-B09')).toBe(true);
    expect(serialAtOrAfter('SN-B10', 'SN-B9')).toBe(false);
    expect(serialAtOrAfter('SN-B9', 'SN-B10')).toBe(false);
    expect(serialAtOrAfter('VH3-B2609-00421', 'SN-B09')).toBe(false);
    expect(serialAtOrAfter('VH3-B2609-00421', 'vh3-b2609-00420')).toBe(false);
    expect(serialAtOrAfter('ABC', 'ABC')).toBe(false);
    expect(serialAtOrAfter('', 'VH3-B2609-00420')).toBe(false);
  });
});

describe('lots', () => {
  const lots: Lot[] = [
    lot({ lotId: 'B26-09', serialPrefix: 'VH3-B2609-', serialFrom: 'VH3-B2609-00400', serialTo: 'VH3-B2609-00450' }),
    lot({ lotId: 'B25-11', serialPrefix: 'VH3-B2511-', serialFrom: 'VH3-B2511-01000', serialTo: 'VH3-B2511-01200' }),
    lot({ lotId: 'RANGE-ONLY', serialFrom: 'SN000000000000000100', serialTo: 'SN000000000000000110' }),
  ];

  it('resolves a known batch when the serial is absent or agrees', () => {
    expect(resolveLot({ batch: 'B26-09' }, lots)).toEqual({ status: 'RESOLVED', lotId: 'B26-09', method: 'BATCH' });
    expect(resolveLot({ batch: 'B26-09', serial: 'VH3-B2609-00412' }, lots)).toEqual({
      status: 'RESOLVED',
      lotId: 'B26-09',
      method: 'BATCH',
    });
  });

  it('flags a serial that fails the batch lot\'s own serial format as a conflict (not counted)', () => {
    expect(resolveLot({ batch: 'B26-09', serial: 'DOES-NOT-MATCH' }, lots)).toEqual({
      status: 'CONFLICT',
      reason: 'serial does not match batch',
      candidateLotIds: ['B26-09'],
    });
    expect(resolveLot({ batch: 'B26-09', serial: 'UNREADABLE' }, lots).status).toBe('CONFLICT');
    // A lot with no serial prefix or range cannot disagree: the batch alone resolves it.
    const bare = [lot({ lotId: 'BARE' })];
    expect(resolveLot({ batch: 'BARE', serial: 'ANY-SERIAL-1' }, bare)).toEqual({ status: 'RESOLVED', lotId: 'BARE', method: 'BATCH' });
  });

  it('resolves one prefix or range when no batch is given', () => {
    expect(resolveLot({ serial: 'VH3-B2511-01133' }, lots)).toEqual({
      status: 'RESOLVED',
      lotId: 'B25-11',
      method: 'SERIAL_RANGE',
    });
    const prefixOnly = [lot({ lotId: 'P', serialPrefix: 'PX-', serialFrom: 'PX-000', serialTo: 'PX-010' })];
    expect(resolveLot({ serial: 'PX-099' }, prefixOnly)).toEqual({ status: 'RESOLVED', lotId: 'P', method: 'SERIAL_PREFIX' });
    expect(resolveLot({ serial: 'PX-005' }, prefixOnly)).toEqual({ status: 'RESOLVED', lotId: 'P', method: 'SERIAL_RANGE' });
    expect(resolveLot({ serial: 'SN000000000000000105' }, lots)).toEqual({
      status: 'RESOLVED',
      lotId: 'RANGE-ONLY',
      method: 'SERIAL_RANGE',
    });
    expect(resolveLot({ serial: 'SN000000000000000111' }, lots).status).toBe('UNKNOWN');
  });

  it('does not match mixed-format ranges lexically or by unequal length', () => {
    const mixed = [
      lot({ lotId: 'SHORT', serialFrom: 'B2', serialTo: 'B9' }),
      lot({ lotId: 'LONG', serialFrom: 'B10', serialTo: 'B99' }),
    ];
    expect(resolveLot({ serial: 'B3' }, mixed)).toEqual({ status: 'RESOLVED', lotId: 'SHORT', method: 'SERIAL_RANGE' });
    expect(resolveLot({ serial: 'B30' }, mixed)).toEqual({ status: 'RESOLVED', lotId: 'LONG', method: 'SERIAL_RANGE' });
    expect(resolveLot({ serial: 'B30' }, [mixed[0]!]).status).toBe('UNKNOWN');
    const shifted = [lot({ lotId: 'X', serialFrom: 'AB001', serialTo: 'AB010' })];
    expect(resolveLot({ serial: 'AC005' }, shifted).status).toBe('UNKNOWN');
    expect(resolveLot({ serial: 'AB01' }, shifted).status).toBe('UNKNOWN');
    expect(resolveLot({ serial: 'AB001' }, shifted).status).toBe('RESOLVED');
    expect(resolveLot({ serial: 'AB010' }, shifted).status).toBe('RESOLVED');
    expect(resolveLot({ serial: 'AB011' }, shifted).status).toBe('UNKNOWN');
  });

  it('conflicts when the batch disagrees with the serial or several lots match', () => {
    expect(resolveLot({ batch: 'B26-09', serial: 'VH3-B2511-01133' }, lots)).toEqual({
      status: 'CONFLICT',
      reason: 'batch disagrees with serial',
      candidateLotIds: ['B25-11', 'B26-09'],
    });
    const overlapping = [
      lot({ lotId: 'B2', serialPrefix: 'S' }),
      lot({ lotId: 'B10', serialPrefix: 'S1' }),
    ];
    expect(resolveLot({ serial: 'S1-9' }, overlapping)).toEqual({
      status: 'CONFLICT',
      reason: 'serial matches multiple lots',
      candidateLotIds: ['B10', 'B2'],
    });
    expect(resolveLot({ batch: 'B2', serial: 'S1-9' }, overlapping)).toEqual({
      status: 'CONFLICT',
      reason: 'serial matches multiple lots',
      candidateLotIds: ['B10', 'B2'],
    });
  });

  it('keeps an unknown batch unknown even when a serial matches', () => {
    expect(resolveLot({ batch: 'B-NOPE', serial: 'VH3-B2609-00412' }, lots)).toEqual({
      status: 'UNKNOWN',
      reason: 'unknown batch B-NOPE',
    });
  });

  it('returns unknown when nothing matches', () => {
    expect(resolveLot({ serial: 'ZZ-1' }, lots)).toEqual({ status: 'UNKNOWN', reason: 'no matching lot' });
    expect(resolveLot({}, lots)).toEqual({ status: 'UNKNOWN', reason: 'no serial' });
  });

  it('rejects duplicate ids, non-positive denominators, bad dates, and overlapping prefixes or ranges', () => {
    const ok = validateLots([
      lot({ lotId: 'A', serialPrefix: 'AA-', serialFrom: 'AA-001', serialTo: 'AA-010' }),
      lot({ lotId: 'B', serialPrefix: 'BB-', serialFrom: 'BB-001', serialTo: 'BB-010' }),
    ]);
    expect(ok).toEqual({ ok: true });

    const bad = validateLots([
      lot({ lotId: 'A', serialPrefix: 'PRE', serialFrom: 'SN001', serialTo: 'SN010', shippedUnits: 0, shipStart: 'nope' }),
      lot({
        lotId: 'A',
        serialPrefix: 'PRE-1',
        serialFrom: 'SN005',
        serialTo: 'SN012',
        baselineRatePerWindow: -1,
        windowDays: 0,
      }),
      lot({ lotId: 'C', serialPrefix: 'ZZ', serialFrom: 'AB01', serialTo: 'AB05' }),
      lot({ lotId: 'D', serialPrefix: 'YY', serialFrom: 'AB06', serialTo: 'AB09' }),
    ]);
    expect(bad).toEqual({
      ok: false,
      errors: [
        'lot A shippedUnits must be > 0',
        'lot A shipStart is unparsable',
        'duplicate lotId A',
        'lot A baselineRatePerWindow must be > 0',
        'lot A windowDays must be > 0',
        'prefix overlap A A',
        'range overlap A A',
      ],
    });
  });

  it('treats touching ranges as overlaps and ignores incomparable ranges', () => {
    const touching = validateLots([
      lot({ lotId: 'A', serialFrom: 'SN001', serialTo: 'SN005' }),
      lot({ lotId: 'B', serialFrom: 'SN005', serialTo: 'SN010' }),
    ]);
    expect(touching).toEqual({ ok: false, errors: ['range overlap A B'] });

    const gap = validateLots([
      lot({ lotId: 'A', serialFrom: 'SN001', serialTo: 'SN004' }),
      lot({ lotId: 'B', serialFrom: 'SN005', serialTo: 'SN010' }),
    ]);
    expect(gap).toEqual({ ok: true });

    const mixed = validateLots([
      lot({ lotId: 'A', serialPrefix: 'QH', serialFrom: 'SN001', serialTo: 'SN010' }),
      lot({ lotId: 'B', serialPrefix: 'QZ', serialFrom: 'SN0001', serialTo: 'SN0010' }),
    ]);
    expect(mixed).toEqual({ ok: true });
  });
});
