import { describe, expect, it } from 'vitest';
import { EVIDENCE_KEYS, reduceEvidence, reduceKey, type EvidenceItem, type EvidenceKey, type EvidenceValue } from '../../src/core/index';

const item = (
  over: Partial<EvidenceItem> & Pick<EvidenceItem, 'evidenceId' | 'key' | 'value'>,
): EvidenceItem => ({
  issueId: '1',
  ticketKey: 'R-1',
  source: 'REQUEST_FORM',
  sourceVersion: 'sv',
  observedAt: '2026-12-17T12:00:00.000Z',
  confirmed: false,
  supersedes: [],
  ...over,
});

const confirmed = (evidenceId: string, key: EvidenceKey, value: EvidenceValue, over: Partial<EvidenceItem> = {}) =>
  item({ evidenceId, key, value, confirmed: true, source: 'AGENT_CONFIRMED', ...over });

describe('evidence', () => {
  it('drops other keys, retracted items, duplicates, and superseded ids', () => {
    const result = reduceKey('FAULT_CODE', [
      item({ evidenceId: 'serial', key: 'SERIAL', value: 'SN' }),
      item({ evidenceId: 'old', key: 'FAULT_CODE', value: 'A' }),
      item({ evidenceId: 'old', key: 'FAULT_CODE', value: 'SHOULD-IGNORE-DUP' }),
      item({ evidenceId: 'dead', key: 'FAULT_CODE', value: 'B', retractedAt: '2026-12-18T00:00:00.000Z', supersedes: ['old'] }),
      confirmed('live', 'FAULT_CODE', 'C'),
    ]);
    expect(result).toEqual({
      key: 'FAULT_CODE',
      status: 'CONFIRMED',
      value: 'C',
      evidenceIds: ['live'],
      issueIds: ['1'],
    });
  });

  it('keeps an item superseded when the superseding item is retracted, including transitively', () => {
    const retracted = reduceKey('PHYSICAL_DAMAGE', [
      confirmed('a', 'PHYSICAL_DAMAGE', false),
      confirmed('b', 'PHYSICAL_DAMAGE', true, { retractedAt: '2026-12-18T00:00:00.000Z', supersedes: ['a'] }),
    ]);
    expect(retracted.status).toBe('MISSING');
    expect(retracted.evidenceIds).toEqual([]);

    const chain = reduceKey('FAULT_CODE', [
      item({ evidenceId: 'a', key: 'FAULT_CODE', value: 'A' }),
      item({ evidenceId: 'b', key: 'FAULT_CODE', value: 'B', supersedes: ['a'] }),
      confirmed('c', 'FAULT_CODE', 'C', { supersedes: ['b'] }),
    ]);
    expect(chain).toMatchObject({ status: 'CONFIRMED', value: 'C', evidenceIds: ['c'] });
  });

  it('ignores unknown values', () => {
    expect(reduceKey('INSTALLER_CERTIFIED', [confirmed('u', 'INSTALLER_CERTIFIED', 'unknown')]).status).toBe('MISSING');
    const kept = reduceKey('INSTALLER_CERTIFIED', [
      confirmed('u', 'INSTALLER_CERTIFIED', 'unknown'),
      item({ evidenceId: 'form', key: 'INSTALLER_CERTIFIED', value: true }),
    ]);
    expect(kept).toMatchObject({ status: 'UNCONFIRMED', value: true, evidenceIds: ['form'] });
  });

  it('lets agreeing confirmations win and fails closed when they disagree', () => {
    const agreed = reduceKey('REPLACEMENT_SHIPPED', [
      item({ evidenceId: 'form', key: 'REPLACEMENT_SHIPPED', value: true }),
      confirmed('c1', 'REPLACEMENT_SHIPPED', false, { issueId: '2' }),
      confirmed('c2', 'REPLACEMENT_SHIPPED', false, { issueId: '10' }),
    ]);
    expect(agreed).toEqual({
      key: 'REPLACEMENT_SHIPPED',
      status: 'CONFIRMED',
      value: false,
      evidenceIds: ['c1', 'c2'],
      issueIds: ['10', '2'],
    });

    const conflict = reduceKey('PHYSICAL_DAMAGE', [
      confirmed('late', 'PHYSICAL_DAMAGE', true, { observedAt: '2026-12-18T00:00:00.000Z' }),
      confirmed('early', 'PHYSICAL_DAMAGE', false, { observedAt: '2026-12-01T00:00:00.000Z' }),
    ]);
    expect(conflict).toEqual({
      key: 'PHYSICAL_DAMAGE',
      status: 'CONFLICT',
      evidenceIds: ['early', 'late'],
      issueIds: ['1'],
    });
    expect(conflict.value).toBeUndefined();

    const types = reduceKey('INSTALLER_CERTIFIED', [
      confirmed('bool', 'INSTALLER_CERTIFIED', true),
      confirmed('text', 'INSTALLER_CERTIFIED', 'true'),
    ]);
    expect(types.status).toBe('CONFLICT');
  });

  it('reduces unconfirmed agreement, disagreement, and absence', () => {
    expect(reduceKey('SERIAL', [item({ evidenceId: 'a', key: 'SERIAL', value: 'SN' }), item({ evidenceId: 'b', key: 'SERIAL', value: 'SN', issueId: '2' })])).toEqual({
      key: 'SERIAL',
      status: 'UNCONFIRMED',
      value: 'SN',
      evidenceIds: ['a', 'b'],
      issueIds: ['1', '2'],
    });
    const conflict = reduceKey('SERIAL', [
      item({ evidenceId: 'b', key: 'SERIAL', value: 'B' }),
      item({ evidenceId: 'a', key: 'SERIAL', value: 'A' }),
    ]);
    expect(conflict).toEqual({ key: 'SERIAL', status: 'CONFLICT', evidenceIds: ['a', 'b'], issueIds: ['1'] });
    expect(reduceKey('SERIAL', [])).toEqual({ key: 'SERIAL', status: 'MISSING', evidenceIds: [], issueIds: [] });
  });

  it('returns one effective value per evidence key, in key order', () => {
    const reduced = reduceEvidence([
      confirmed('f', 'FAULT_CODE', 'E-RLY-07'),
      item({ evidenceId: 's', key: 'SERIAL', value: 'SN-1' }),
    ]);
    expect(reduced.map(row => row.key)).toEqual([...EVIDENCE_KEYS]);
    expect(reduced.find(row => row.key === 'SERIAL')).toMatchObject({ status: 'UNCONFIRMED', value: 'SN-1' });
    expect(reduced.find(row => row.key === 'FAULT_CODE')).toMatchObject({ status: 'CONFIRMED', value: 'E-RLY-07' });
    expect(reduced.find(row => row.key === 'PHYSICAL_DAMAGE')?.status).toBe('MISSING');
    expect(reduced.find(row => row.key === 'REPLACEMENT_SHIPPED')?.status).toBe('MISSING');
    expect(reduced.find(row => row.key === 'INSTALLER_CERTIFIED')?.status).toBe('MISSING');
  });
});
