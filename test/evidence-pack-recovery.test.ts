import { describe, expect, it } from 'vitest';
import {
  buildEvidencePackCsv,
  isSupplierRecoverable,
  type EvidencePackHeader,
  type EvidencePackUnit,
} from '../src/application/evidence-pack';
import { EVIDENCE_KEYS, type EvidenceKey } from '../src/core/index';

const header: EvidencePackHeader = {
  lotId: 'B26-09',
  supplier: 'Northline',
  componentLot: 'NC-1',
  policyTitle: 'Relay Fault Field Repair',
  policyRevision: '2.1',
  generatedAt: '2026-12-17T12:00:00.000Z',
  generatedBy: 'Ada',
};

function blankEvidence(): EvidencePackUnit['evidence'] {
  const evidence = {} as EvidencePackUnit['evidence'];
  for (const key of EVIDENCE_KEYS) {
    evidence[key] = { value: '', status: 'missing', source: '', who: '', when: '' };
  }
  return evidence;
}

function unit(over: Partial<EvidencePackUnit> & { serial: string }): EvidencePackUnit {
  return {
    serial: over.serial,
    batch: over.batch ?? '',
    state: over.state ?? 'Eligible',
    reason: over.reason ?? '',
    evidence: over.evidence ?? blankEvidence(),
    outcome: over.outcome ?? 'Repaired with kit',
    routedAction: over.routedAction ?? 'Replace relay module',
    estimate: over.estimate ?? '',
    ...(over.estimateCents !== undefined ? { estimateCents: over.estimateCents } : {}),
    recoverable: over.recoverable ?? true,
  };
}

function parseCsvLine(line: string): string[] {
  const cells: string[] = [];
  let current = '';
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const char = line.charAt(i);
    if (quoted) {
      if (char === '"') {
        if (line.charAt(i + 1) === '"') {
          current += '"';
          i += 1;
        } else {
          quoted = false;
        }
      } else {
        current += char;
      }
      continue;
    }
    if (char === '"') {
      quoted = true;
      continue;
    }
    if (char === ',') {
      cells.push(current);
      current = '';
      continue;
    }
    current += char;
  }
  cells.push(current);
  return cells;
}

function rowsOf(csv: string): string[][] {
  const lines = csv.split('\r\n');
  if (lines.at(-1) === '') lines.pop();
  return lines.map(parseCsvLine);
}

function recoveryCell(csv: string, serial: string): string {
  const rows = rowsOf(csv);
  const heads = rows.find((row) => row[0] === 'Serial');
  const data = rows.find((row) => row[0] === serial);
  const index = heads?.indexOf('Supplier recoverable (estimate)') ?? -1;
  if (!data || index < 0) throw new Error(`missing row ${serial}`);
  return data[index] ?? '';
}

describe('supplier recovery in the evidence pack', () => {
  it('totals only supplier-attributable units, in integer cents', () => {
    const cents = 31_000;
    const included = [
      unit({ serial: 'VH3-1', outcome: 'Repaired with kit', routedAction: 'Replace relay module', estimateCents: cents }),
      unit({ serial: 'VH3-2', outcome: 'Replacement required', estimateCents: cents }),
      unit({ serial: 'VH3-3', outcome: 'Unresolved', estimateCents: cents }),
      unit({ serial: 'VH3-4', outcome: '', estimateCents: cents }),
      unit({ serial: 'VH3-5', outcome: 'Repaired with kit', routedAction: 'Field repair', estimateCents: cents }),
      unit({ serial: 'VH3-6', outcome: 'Repaired with kit', routedAction: 'Replace relay module', estimateCents: cents }),
    ];
    const excluded = [
      unit({ serial: 'VH3-NTF', outcome: 'No trouble found', estimate: '$310 (estimate)', estimateCents: cents, recoverable: false }),
      unit({ serial: 'VH3-DMG', state: 'Excluded', reason: 'Physical damage', estimateCents: cents, recoverable: false }),
      unit({ serial: 'VH3-EXCL', state: 'Excluded', reason: 'Installer not certified', outcome: '', routedAction: 'Proposed field repair', estimateCents: cents, recoverable: false }),
      unit({ serial: 'VH3-REPL', state: 'Not covered', reason: 'a replacement was already shipped', estimateCents: cents, recoverable: false }),
      unit({ serial: 'VH3-PART', state: 'Not covered', reason: 'the component is not covered by the policy', outcome: 'Unresolved', routedAction: 'Under review', estimateCents: cents, recoverable: false }),
      unit({ serial: 'VH3-FAULT', state: 'Not covered', reason: 'the fault code is not covered by the policy', outcome: '', estimateCents: cents, recoverable: false }),
      unit({ serial: 'VH3-WARR', state: 'Not covered', reason: 'out of warranty', outcome: '', estimateCents: 99_999, recoverable: false }),
      unit({ serial: 'VH3-WD', routedAction: 'Withdrawn', estimateCents: cents, recoverable: false }),
      unit({ serial: 'VH3-NONE', estimate: '$9,999 (estimate)', recoverable: false }),
    ];
    const csv = buildEvidencePackCsv(header, [...included, ...excluded]);
    const rows = rowsOf(csv);
    expect(rows[7]).toEqual(['Recoverable from supplier (estimate)', '$1,860 across 6 units']);
    expect(csv.split('\r\n')[7]).toBe('Recoverable from supplier (estimate),"$1,860 across 6 units"');
    for (const row of included) expect(recoveryCell(csv, row.serial)).toBe('$310 (estimate)');
    for (const row of excluded) expect(recoveryCell(csv, row.serial)).toBe('');
    const estimateIndex = rows.find((row) => row[0] === 'Serial')?.indexOf('Estimate') ?? -1;
    const ntf = rows.find((row) => row[0] === 'VH3-NTF');
    expect(ntf?.[estimateIndex]).toBe('$310 (estimate)');
  });

  it('adds integer cents and rounds a fractional cent before adding', () => {
    const small = buildEvidencePackCsv(header, [
      unit({ serial: 'VH3-A', estimateCents: 10 }),
      unit({ serial: 'VH3-B', estimateCents: 20 }),
    ]);
    expect(rowsOf(small)[7]).toEqual(['Recoverable from supplier (estimate)', '$0.30 across 2 units']);
    expect(recoveryCell(small, 'VH3-A')).toBe('$0.10 (estimate)');

    const fraction = buildEvidencePackCsv(header, [
      unit({ serial: 'VH3-C', estimateCents: 100.5 }),
      unit({ serial: 'VH3-D', estimateCents: 100.5 }),
    ]);
    expect(rowsOf(fraction)[7]).toEqual(['Recoverable from supplier (estimate)', '$2.02 across 2 units']);
    expect(recoveryCell(fraction, 'VH3-C')).toBe('$1.01 (estimate)');
  });

  it('counts a zero estimate and leaves a pack with nothing recoverable at zero', () => {
    const zero = buildEvidencePackCsv(header, [unit({ serial: 'VH3-0', estimateCents: 0 })]);
    expect(rowsOf(zero)[7]).toEqual(['Recoverable from supplier (estimate)', '$0 across 1 unit']);
    expect(recoveryCell(zero, 'VH3-0')).toBe('$0 (estimate)');

    const empty = buildEvidencePackCsv(header, []);
    expect(rowsOf(empty)[7]).toEqual(['Recoverable from supplier (estimate)', '$0 across 0 units']);
  });

  it('still escapes leading = + - @ and whitespace', () => {
    const evidence = blankEvidence();
    const key: EvidenceKey = 'SERIAL';
    evidence[key] = {
      value: '\r=1+1',
      status: 'confirmed',
      source: 'Device log',
      who: 'Ada, Lovelace',
      when: '2026-12-17T12:00:00.000Z',
    };
    const csv = buildEvidencePackCsv({
      ...header,
      supplier: '=North',
      componentLot: ' +lot',
      policyTitle: '\t-title',
      generatedBy: '@Ada',
    }, [unit({
      serial: '=VH3',
      batch: '+B',
      reason: ' -because',
      outcome: '@ok',
      routedAction: '-kit',
      estimateCents: 100,
      evidence,
    })]);
    expect(csv).toContain("Supplier,'=North");
    expect(csv).toContain('Component lot, \'+lot');
    expect(csv).toContain("Policy,\t'-title");
    expect(csv).toContain("Generated by,'@Ada");
    expect(csv).toContain('"\r\'=1+1"');
    const data = rowsOf(csv).find((row) => row[0] === "'=VH3");
    expect(data?.[1]).toBe("'+B");
    expect(data?.[3]).toBe(" '-because");
    expect(data?.at(-4)).toBe("'@ok");
    expect(data?.at(-3)).toBe("'-kit");
    expect(data?.at(-1)).toBe('$1 (estimate)');
    expect(csv.endsWith('\r\n')).toBe(true);
  });

  it('classifies only applied, supplier-attributable routes as recoverable', () => {
    expect(isSupplierRecoverable('ACTIVE', 'REPAIRED_WITH_KIT', 'ELIGIBLE')).toBe(true);
    expect(isSupplierRecoverable('ACTIVE', undefined, 'ELIGIBLE')).toBe(true);
    expect(isSupplierRecoverable('ACTIVE', 'NO_TROUBLE_FOUND', 'ELIGIBLE')).toBe(false);
    expect(isSupplierRecoverable('UNDER_REVIEW', 'REPAIRED_WITH_KIT', 'NEEDS_EVIDENCE')).toBe(false);
    expect(isSupplierRecoverable('WITHDRAWN', undefined, 'ELIGIBLE')).toBe(false);
    expect(isSupplierRecoverable(undefined, undefined, 'ELIGIBLE')).toBe(false);
    expect(isSupplierRecoverable('ACTIVE', undefined, 'EXCLUDED')).toBe(false);
    expect(isSupplierRecoverable('ACTIVE', undefined, 'NOT_COVERED')).toBe(false);
  });
});
