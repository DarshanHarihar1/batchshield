import { describe, expect, it } from 'vitest';
import {
  buildUnits,
  hashId,
  type EvidenceItem,
  type EvidenceKey,
  type EvidenceValue,
  type Lot,
  type NormalizedTicket,
} from '../../src/core/index';

const T = '2026-12-17T12:00:00.000Z';
const DAY = 86_400_000;
const at = (days: number) => new Date(Date.parse(T) + days * DAY).toISOString();
const INSTALL = 'install-1';

const lot = (over: Partial<Lot>): Lot => ({
  lotId: 'A',
  revision: 'r1',
  product: 'Charger',
  componentFamily: 'relay-module',
  shippedUnits: 10,
  shipStart: at(-100),
  baselineRatePerWindow: 0.5,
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

const LOTS = [
  lot({ lotId: 'B26-09', serialPrefix: 'VH3-B2609-' }),
  lot({ lotId: 'B25-11', serialPrefix: 'VH3-B2511-' }),
];

const ticket = (over: {
  issueId: string;
  key?: string;
  serial?: string;
  batch?: string;
  reportedAt?: string;
  installerCertified?: NormalizedTicket['installerCertified'];
  faultCode?: string;
  inWarranty?: NormalizedTicket['attributes']['inWarranty'];
}): NormalizedTicket => ({
  issueId: over.issueId,
  key: over.key ?? `R-${over.issueId}`,
  projectId: 'p',
  createdAt: T,
  reportedAt: over.reportedAt ?? T,
  ...(over.serial ? { serial: { value: over.serial, source: 'REQUEST_FORM' } } : {}),
  ...(over.batch ? { batch: { value: over.batch, source: 'REQUEST_FORM' } } : {}),
  ...(over.faultCode ? { faultCode: { value: over.faultCode, source: 'REQUEST_FORM' } } : {}),
  installerCertified: over.installerCertified ?? 'unknown',
  attributes: { inWarranty: over.inWarranty ?? 'unknown' },
  sourceVersion: 'sv',
});

const evidence = (
  over: Partial<EvidenceItem> & { evidenceId: string; key: EvidenceKey; value: EvidenceValue; issueId: string },
): EvidenceItem => ({
  ticketKey: `R-${over.issueId}`,
  source: 'AGENT_CONFIRMED',
  sourceVersion: 'v',
  observedAt: T,
  confirmed: true,
  supersedes: [],
  ...over,
});

describe('units', () => {
  it('links a batch-only ticket without creating a unit', () => {
    const known = buildUnits([ticket({ issueId: '8', batch: 'B26-09' })], [], LOTS, INSTALL);
    expect(known.units).toEqual([]);
    expect(known.unresolved).toEqual([{ issueId: '8', ticketKey: 'R-8', reason: 'SERIAL_MISSING', lotId: 'B26-09' }]);

    const unknown = buildUnits([ticket({ issueId: '9', batch: 'NOPE' })], [], LOTS, INSTALL);
    expect(unknown.unresolved).toEqual([{ issueId: '9', ticketKey: 'R-9', reason: 'SERIAL_MISSING' }]);

    const neither = buildUnits([ticket({ issueId: '2' }), ticket({ issueId: '10' })], [], LOTS, INSTALL);
    expect(neither.units).toEqual([]);
    expect(neither.unresolved.map(row => row.issueId)).toEqual(['2', '10']);
  });

  it('groups by serial, keeps the last issue version, and folds duplicates', () => {
    const first = ticket({ issueId: '1', serial: 'VH3-B2609-00412', batch: 'B26-09', faultCode: 'OLD' });
    const replacement = ticket({ issueId: '1', serial: 'VH3-B2511-01133', batch: 'B25-11', faultCode: 'NEW' });
    const moved = buildUnits([first, replacement], [], LOTS, INSTALL);
    expect(moved.units.map(unit => unit.serial)).toEqual(['VH3-B2511-01133']);
    expect(moved.units[0]?.effectiveEvidence.find(row => row.key === 'FAULT_CODE')?.value).toBe('NEW');

    const dup = ticket({ issueId: '1', serial: 'VH3-B2609-00412', batch: 'B26-09', reportedAt: at(-2) });
    const once = buildUnits([first], [], LOTS, INSTALL);
    const twice = buildUnits([first, dup, dup], [], LOTS, INSTALL);
    expect(twice.units).toHaveLength(1);
    expect(twice.units[0]?.issueIds).toEqual(['1']);
    expect(twice.units[0]?.unitId).toBe(once.units[0]?.unitId);
  });

  it('orders tickets by reported time then numeric issue id, and does not refresh observedAt', () => {
    const tickets = [
      ticket({ issueId: '10', serial: 'VH3-B2609-00412', batch: 'B26-09', reportedAt: at(-2), key: 'LATE' }),
      ticket({ issueId: '2', serial: 'VH3-B2609-00412', batch: 'B26-09', reportedAt: at(-2), key: 'EARLY-ID' }),
      ticket({ issueId: '30', serial: 'VH3-B2609-00412', batch: 'B26-09', reportedAt: at(-9), key: 'OLDEST' }),
    ];
    const { units } = buildUnits(tickets, [], LOTS, INSTALL);
    const unit = units[0];
    expect(unit?.issueIds).toEqual(['30', '2', '10']);
    expect(unit?.ticketKeys).toEqual(['OLDEST', 'EARLY-ID', 'LATE']);
    expect(unit?.canonicalIssueId).toBe('30');
    expect(unit?.observedAt).toBe(at(-9));
    expect(unit?.unitId).toBe(hashId(INSTALL, 'VH3-B2609-00412'));
    expect(unit?.lot).toEqual({ status: 'RESOLVED', lotId: 'B26-09', method: 'BATCH' });
  });

  it('sorts string issue ids lexicographically when either id is not numeric', () => {
    const { units } = buildUnits(
      [
        ticket({ issueId: 'b', serial: 'VH3-B2609-00412', batch: 'B26-09', key: 'B' }),
        ticket({ issueId: 'a', serial: 'VH3-B2609-00412', batch: 'B26-09', key: 'A' }),
      ],
      [],
      LOTS,
      INSTALL,
    );
    expect(units[0]?.issueIds).toEqual(['a', 'b']);
    expect(units[0]?.canonicalIssueId).toBe('a');
  });

  it('merges ticket evidence with extra evidence for those issues and dedupes ids', () => {
    const tickets = [
      ticket({ issueId: '1', serial: 'VH3-B2609-00412', batch: 'B26-09', installerCertified: false, reportedAt: at(-4) }),
      ticket({ issueId: '6', serial: 'VH3-B2609-00412', batch: 'B26-09', faultCode: 'E-RLY-07' }),
    ];
    const extra = evidence({ evidenceId: 'conf-installer', key: 'INSTALLER_CERTIFIED', value: true, issueId: '1' });
    const stranger = evidence({ evidenceId: 'other', key: 'PHYSICAL_DAMAGE', value: true, issueId: '99' });
    const { units } = buildUnits(tickets, [extra, extra, stranger], LOTS, INSTALL);
    const unit = units[0];
    expect(unit?.evidenceIds.filter(id => id === extra.evidenceId)).toEqual([extra.evidenceId]);
    expect(unit?.evidenceIds).not.toContain('other');
    expect(unit?.effectiveEvidence.find(row => row.key === 'INSTALLER_CERTIFIED')).toMatchObject({ status: 'CONFIRMED', value: true });
    expect(unit?.effectiveEvidence.find(row => row.key === 'FAULT_CODE')).toMatchObject({ status: 'UNCONFIRMED', value: 'E-RLY-07' });
    expect(unit?.conflicts).toEqual([]);
    expect([...unit!.evidenceIds]).toEqual([...unit!.evidenceIds].sort());
  });

  it('uses the canonical resolved method when other tickets are unknown', () => {
    const serial = 'VH3-B2609-00412';
    const earlierUnknownBatch = ticket({ issueId: '1', serial, batch: 'NOPE', reportedAt: at(-5) });
    const laterPrefix = ticket({ issueId: '2', serial, reportedAt: at(-1) });
    const fromLater = buildUnits([earlierUnknownBatch, laterPrefix], [], LOTS, INSTALL);
    expect(fromLater.units[0]?.lot).toEqual({ status: 'RESOLVED', lotId: 'B26-09', method: 'SERIAL_PREFIX' });

    const earlierPrefix = ticket({ issueId: '1', serial, reportedAt: at(-5) });
    const laterBatch = ticket({ issueId: '2', serial, batch: 'B26-09', reportedAt: at(-1) });
    const fromEarlier = buildUnits([laterBatch, earlierPrefix], [], LOTS, INSTALL);
    expect(fromEarlier.units[0]?.lot).toEqual({ status: 'RESOLVED', lotId: 'B26-09', method: 'SERIAL_PREFIX' });
  });

  it('conflicts the unit when any ticket conflicts or resolved lots disagree', () => {
    const serial = 'VH3-B2609-00412';
    const agreed = ticket({ issueId: '1', serial, batch: 'B26-09', reportedAt: at(-3), key: 'CANON' });
    const disagreed = ticket({ issueId: '2', serial, batch: 'B25-11', reportedAt: at(-1) });
    const conflict = buildUnits([disagreed, agreed], [], LOTS, INSTALL);
    expect(conflict.units[0]?.lot).toEqual({
      status: 'CONFLICT',
      reason: 'batch disagrees with serial',
      candidateLotIds: ['B25-11', 'B26-09'],
    });
    expect(conflict.units[0]?.conflicts[0]).toMatchObject({ kind: 'LOT', evidenceIds: [] });
    expect(conflict.unresolved).toEqual([
      { issueId: '1', ticketKey: 'CANON', reason: 'LOT_CONFLICT', unitId: hashId(INSTALL, serial) },
    ]);

    const split = buildUnits(
      [
        ticket({ issueId: '4', serial: 'ZZ-1', batch: 'B26-09', reportedAt: at(-2), key: 'A' }),
        ticket({ issueId: '5', serial: 'ZZ-1', batch: 'B25-11', reportedAt: at(-1), key: 'B' }),
      ],
      [],
      // lots with no serial format: each batch resolves on its own, so the tickets disagree on lot
      [lot({ lotId: 'B26-09' }), lot({ lotId: 'B25-11' })],
      INSTALL,
    );
    expect(split.units[0]?.lot).toEqual({ status: 'CONFLICT', reason: 'multiple lots', candidateLotIds: ['B25-11', 'B26-09'] });
    expect(split.unresolved.map(row => row.reason)).toEqual(['LOT_CONFLICT']);
  });

  it('pins a serial that fails its batch lot\'s format to that lot, uncounted', () => {
    const built = buildUnits([ticket({ issueId: '9', serial: 'UNREADABLE', batch: 'B26-09', reportedAt: at(-1), key: 'RMA-5' })], [], LOTS, INSTALL);
    expect(built.units[0]?.lot.status).toBe('CONFLICT');
    expect(built.unresolved).toEqual([
      { issueId: '9', ticketKey: 'RMA-5', reason: 'LOT_CONFLICT', unitId: hashId(INSTALL, 'UNREADABLE'), lotId: 'B26-09' },
    ]);
  });

  it('records unknown lots on the canonical ticket and evidence conflicts beside lot conflicts', () => {
    const unknown = buildUnits(
      [
        ticket({ issueId: '3', serial: 'ZZ-9', reportedAt: at(-4), key: 'FIRST' }),
        ticket({ issueId: '4', serial: 'ZZ-9', reportedAt: at(-1), key: 'SECOND' }),
      ],
      [],
      LOTS,
      INSTALL,
    );
    expect(unknown.units[0]?.lot).toEqual({ status: 'UNKNOWN', reason: 'no matching lot' });
    expect(unknown.unresolved).toEqual([
      { issueId: '3', ticketKey: 'FIRST', reason: 'LOT_UNKNOWN', unitId: hashId(INSTALL, 'ZZ-9') },
    ]);

    const serial = 'S1-9';
    const overlapLots = [lot({ lotId: 'B2', serialPrefix: 'S' }), lot({ lotId: 'B10', serialPrefix: 'S1' })];
    const messy = buildUnits(
      [
        ticket({ issueId: '1', serial, installerCertified: true, reportedAt: at(-2) }),
        ticket({ issueId: '2', serial, installerCertified: false, reportedAt: at(-1) }),
      ],
      [],
      overlapLots,
      INSTALL,
    );
    expect(messy.units[0]?.conflicts.map(conflict => conflict.kind)).toEqual(['LOT', 'EVIDENCE']);
    expect(messy.units[0]?.conflicts[1]).toMatchObject({ kind: 'EVIDENCE', key: 'INSTALLER_CERTIFIED' });
    expect(messy.unresolved[0]?.reason).toBe('LOT_CONFLICT');
  });

  it('sorts units by unit id and is unchanged by input order', () => {
    const tickets = [
      ticket({ issueId: '1', serial: 'VH3-B2609-00412', batch: 'B26-09', reportedAt: at(-3) }),
      ticket({ issueId: '2', serial: 'VH3-B2511-01133', batch: 'B25-11', reportedAt: at(-2) }),
      ticket({ issueId: '8', batch: 'B26-09' }),
    ];
    const extra = [
      evidence({ evidenceId: 'e2', key: 'FAULT_CODE', value: 'E-RLY-07', issueId: '2' }),
      evidence({ evidenceId: 'e1', key: 'FAULT_CODE', value: 'E-RLY-07', issueId: '1' }),
    ];
    const forward = buildUnits(tickets, extra, LOTS, INSTALL);
    const backward = buildUnits([...tickets].reverse(), [...extra].reverse(), [...LOTS].reverse(), INSTALL);
    expect(backward).toEqual(forward);
    expect(forward.units.map(unit => unit.unitId)).toEqual([...forward.units.map(unit => unit.unitId)].sort());
    expect(forward.units).toHaveLength(2);
  });

  it('records warranty only when the tickets agree', () => {
    const serial = 'VH3-B2609-00412';
    const out = buildUnits(
      [
        ticket({ issueId: '1', serial, batch: 'B26-09', inWarranty: false }),
        ticket({ issueId: '2', serial, batch: 'B26-09', inWarranty: false }),
      ],
      [],
      LOTS,
      INSTALL,
    );
    expect(out.units[0]?.inWarranty).toBe(false);

    const mixed = buildUnits(
      [
        ticket({ issueId: '3', serial: 'VH3-B2609-00415', batch: 'B26-09', inWarranty: false }),
        ticket({ issueId: '4', serial: 'VH3-B2609-00415', batch: 'B26-09', inWarranty: true }),
      ],
      [],
      LOTS,
      INSTALL,
    );
    expect(mixed.units[0]?.inWarranty).toBeUndefined();

    const covered = buildUnits(
      [
        ticket({ issueId: '5', serial: 'VH3-B2609-00417', batch: 'B26-09', inWarranty: true }),
        ticket({ issueId: '6', serial: 'VH3-B2609-00417', batch: 'B26-09', inWarranty: 'unknown' }),
      ],
      [],
      LOTS,
      INSTALL,
    );
    expect(covered.units[0]?.inWarranty).toBe(true);

    const blank = buildUnits(
      [ticket({ issueId: '7', serial: 'VH3-B2609-00418', batch: 'B26-09' })],
      [],
      LOTS,
      INSTALL,
    );
    expect(blank.units[0]?.inWarranty).toBeUndefined();
  });
});
