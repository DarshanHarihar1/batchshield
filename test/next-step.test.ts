import { describe, expect, it } from 'vitest';
import { nextStepFor } from '../src/application/viewer';

const base = {
  canApprove: true,
  canContinue: false,
  proposal: { status: 'NONE' as const },
  plan: { remedy: [] as unknown[] },
  counts: { needsEvidence: 0 },
  containment: { status: 'QUARANTINE' as const, canSet: true },
};
const cert = (complete: boolean, gaps: string[] = []) => ({
  headline: '', complete, minimal: true, required: [], gaps, overHolds: [], held: [], certifiedRanges: [], countsOnly: false,
});

describe('next step', () => {
  it('puts hold gaps first', () => {
    const text = nextStepFor({ ...base, containment: { ...base.containment, certificate: cert(false, ['a', 'b']) }, counts: { needsEvidence: 3 } });
    expect(text).toContain('2 groups of units are not held');
  });
  it('asks for a hold when none is set', () => {
    expect(nextStepFor({ ...base, containment: { status: 'NONE', canSet: true, certificate: cert(false, ['a']) } })).toMatch(/^Set a hold/);
  });
  it('skips the hold for someone who cannot set it', () => {
    const text = nextStepFor({ ...base, containment: { status: 'QUARANTINE', canSet: false, certificate: cert(false, ['a']) }, counts: { needsEvidence: 1 } });
    expect(text).toContain('Get evidence for 1 unit');
  });
  it('then approval, evidence, safety, nothing', () => {
    expect(nextStepFor({ ...base, proposal: { status: 'PENDING' }, plan: { remedy: [1, 2] } })).toContain('2 actions waiting');
    expect(nextStepFor({ ...base, counts: { needsEvidence: 3 } })).toContain('3 units');
    expect(nextStepFor({ ...base, safety: { status: 'NOT_ASSESSED', canSet: true } })).toContain('safety decision');
    expect(nextStepFor(base)).toMatch(/^Nothing needs you/);
  });
});

import { thisRequestLine } from '../src/application/viewer';

describe('this request', () => {
  const units = [{ serial: 'VH3-B2609-00412', state: 'ELIGIBLE' as const, canonicalIssueId: '1' }];
  it('says why a request does not count', () => {
    expect(thisRequestLine(units, undefined, { reason: 'SERIAL_MISSING' })).toContain('no serial yet');
    expect(thisRequestLine(units, undefined, { reason: 'LOT_CONFLICT' })).toContain('different lots');
  });
  it('names the unit, its route, and duplicates', () => {
    const line = thisRequestLine(units, { unitId: 'u', serial: 'VH3-B2609-00412', issueIds: ['1', '2'] }, undefined);
    expect(line).toBe('This request: unit VH3-B2609-00412, eligible for the field repair kit. It is one of 2 requests for the same unit.');
  });
  it('says nothing it cannot back', () => {
    expect(thisRequestLine(units, undefined, undefined)).toBe('');
  });
});

import { sharedHoldLine } from '../src/application/viewer';

describe('shared lot hold line', () => {
  it('reads whole, partial, and missing holds', () => {
    expect(sharedHoldLine({ status: 'QUARANTINE', ranges: [{ lotId: 'B26-10' }] }, 'B26-10', 'BSI-1')).toBe('Held: this whole lot is in the quarantine hold on BSI-1.');
    expect(sharedHoldLine({ status: 'QUARANTINE', ranges: [{ lotId: 'B26-10', fromSerial: 'A1', toSerial: 'A9' }] }, 'B26-10', 'BSI-1')).toContain('Partly held: only A1 to A9');
    expect(sharedHoldLine({ status: 'QUARANTINE', ranges: [{ lotId: 'B26-09' }] }, 'B26-10', 'BSI-1')).toMatch(/^Not held/);
    expect(sharedHoldLine({ status: 'NONE', ranges: [{ lotId: 'B26-10' }] }, 'B26-10', 'BSI-1')).toMatch(/^Not held/);
    expect(sharedHoldLine(undefined, 'B26-10', 'BSI-1')).toMatch(/^Not held/);
  });
});

describe('this request, missing evidence', () => {
  it('names what is missing', () => {
    const units = [{ serial: 'S1', state: 'NEEDS_EVIDENCE' as const, canonicalIssueId: '1', missingKeys: ['INSTALLER_CERTIFIED' as const] }];
    expect(thisRequestLine(units, { unitId: 'u', serial: 'S1', issueIds: ['1'] }, undefined))
      .toBe('This request: unit S1, waiting for evidence (missing: installer certificate).');
  });
});
