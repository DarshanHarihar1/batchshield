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
