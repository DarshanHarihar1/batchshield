// Reviewer-written acceptance test: PLAN.md §12 seed numbers. Do not edit to make it pass.
import { describe, expect, it } from 'vitest';
import { hashId } from '../src/index';
import { at, CONFIRMATIONS, INSTALL, RAWS, S, allConfirmed, confirm, raw, run } from './fixture';

describe('seed fixture (PLAN §12)', () => {
  const s = run(RAWS, CONFIRMATIONS);

  it('builds 6 units; the duplicate folds into unit 1', () => {
    expect(s.units).toHaveLength(6);
    const u1 = s.bySerial(S('00412'));
    expect(u1.issueIds).toEqual(['20001', '20006']);
    expect(u1.observedAt).toBe(at(-19)); // later duplicate does not refresh it
    expect(u1.canonicalIssueId).toBe('20001');
    expect(u1.unitId).toBe(hashId(INSTALL, S('00412')));
    expect(u1.lot).toEqual({ status: 'RESOLVED', lotId: 'B26-09', method: 'BATCH' });
  });

  it('signal: 5 units / 120 shipped, 8.3x expected, 6 requests', () => {
    expect(s.signal.status).toBe('SUSPECTED');
    expect(s.signal.n).toBe(5);
    expect(s.signal.shippedUnits).toBe(120);
    expect(s.signal.expectedCount).toBeCloseTo(0.6, 10);
    expect(s.signal.multiplier!.toFixed(1)).toBe('8.3');
    const requests = s.signal.countedUnitIds
      .map((id) => s.units.find((u) => u.unitId === id)!.issueIds.length)
      .reduce((a, b) => a + b, 0);
    expect(requests).toBe(6);
    expect(s.signal.firstReportAt).toBe(at(-19));
    expect(s.signal.thresholdCrossedAt).toBe(at(-9)); // 3rd unit: 3 / 0.6 = 5x
    expect(s.signal.countRuleKey).toBe('E-RLY-07');
  });

  it('sibling lot B25-11: 1 of 250, expected 1.25, 0.8x, threshold not met', () => {
    expect(s.sibling.status).toBe('NORMAL');
    expect(s.sibling.n).toBe(1);
    expect(s.sibling.expectedCount).toBeCloseTo(1.25, 10);
    expect(s.sibling.multiplier).toBeCloseTo(0.8, 10);
  });

  it('decisions: 3 eligible, 1 needs evidence, 1 excluded', () => {
    for (const x of ['00412', '00415', '00417']) expect(s.decide(S(x)).state).toBe('ELIGIBLE');
    const d418 = s.decide(S('00418'));
    expect(d418.state).toBe('NEEDS_EVIDENCE');
    expect(d418.missingKeys).toEqual(['INSTALLER_CERTIFIED']);
    const d421 = s.decide(S('00421'));
    expect(d421.state).toBe('EXCLUDED');
    expect(d421.exclusion?.ruleId).toBe('EXCL-INSTALLER');
    expect(s.signal.countedUnitIds).toContain(s.bySerial(S('00421')).unitId); // still in safety scope
  });

  it('batch-only request is associated but unresolved and not counted', () => {
    expect(s.unresolved).toContainEqual(
      expect.objectContaining({ issueId: '20008', reason: 'SERIAL_MISSING', lotId: 'B26-09' }),
    );
  });

  it('replaying the same events adds nothing', () => {
    const again = run([...RAWS, ...RAWS], [...CONFIRMATIONS, ...CONFIRMATIONS]);
    expect(again.units).toEqual(s.units);
    expect(again.signal).toEqual(s.signal);
  });

  it('confirming the 00418 installer certificate: 4 eligible, signal unchanged', () => {
    const r = run(RAWS, [...CONFIRMATIONS, confirm(4, 'INSTALLER_CERTIFIED', true)]);
    expect(r.decide(S('00418')).state).toBe('ELIGIBLE');
    expect(r.signal.n).toBe(5);
  });

  it('damage confirmed on 00415: excluded but still counted', () => {
    const r = run(RAWS, [...CONFIRMATIONS, confirm(2, 'PHYSICAL_DAMAGE', true)]);
    // the earlier PHYSICAL_DAMAGE=false confirmation must be explicitly superseded
    const prev = CONFIRMATIONS.find((c) => c.issueId === '20002' && c.key === 'PHYSICAL_DAMAGE')!;
    const corrected = { ...confirm(2, 'PHYSICAL_DAMAGE', true), supersedes: [prev.evidenceId] };
    const r2 = run(RAWS, [...CONFIRMATIONS, corrected]);
    expect(r.decide(S('00415')).state).toBe('NEEDS_EVIDENCE'); // two active confirmations disagree: fail closed
    expect(r2.decide(S('00415')).state).toBe('EXCLUDED');
    expect(r2.decide(S('00415')).exclusion?.ruleId).toBe('EXCL-DAMAGE');
    expect(r2.signal.n).toBe(5);
  });

  it('new hand-typed RMA 00430 with confirmed evidence: 6 units, 10x', () => {
    const r = run(
      [...RAWS, raw(9, 0, { cf_s: S('00430'), cf_b: 'B26-09', cf_f: { value: 'E-RLY-07' } })],
      [...CONFIRMATIONS, ...allConfirmed(9, S('00430'), true)],
    );
    expect(r.signal.n).toBe(6);
    expect(r.signal.multiplier).toBeCloseTo(10, 10);
    expect(r.decide(S('00430')).state).toBe('ELIGIBLE');
  });
});
