import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@forge/react', () => ({
  default: { render: () => {} },
  xcss: (style: unknown) => style,
}));

vi.mock('@forge/bridge', () => ({
  invoke: vi.fn(),
  rovo: { isEnabled: async () => false, open: async () => {} },
  router: { getUrl: async () => ({ href: '' }), navigate: async () => {} },
}));

import { planColumnLabel } from '../src/application/lot-status';
import {
  containmentLabel,
  evidenceLine,
  guidanceText,
  humanEnum,
  outcomeText,
  requestBrowsePath,
  safetyLabel,
  signalLabel,
  stateLabel,
  why,
} from '../src/frontend/panel.jsx';
import {
  estimateLinesText,
  holdLine,
  moneyIsZero,
  needsEvidenceText,
  safetyLine,
} from '../src/frontend/lots.jsx';
import { provisionSummary } from '../src/frontend/setup.jsx';

describe('evidence lines', () => {
  it('uses label, value, and status, and drops the dot when the value is empty', () => {
    expect(evidenceLine({ key: 'SERIAL', status: 'CONFIRMED', value: 'VH3-B2609-00412' }))
      .toBe('Serial number: VH3-B2609-00412 · confirmed');
    expect(evidenceLine({ key: 'FAULT_CODE', status: 'UNCONFIRMED', value: 'E-RLY-07' }))
      .toBe('Fault code: E-RLY-07 · unconfirmed');
    expect(evidenceLine({ key: 'INSTALLER_CERTIFIED', status: 'MISSING' }))
      .toBe('Installer certificate: missing');
    expect(evidenceLine({ key: 'PHYSICAL_DAMAGE', status: 'CONFIRMED', value: false }))
      .toBe('Physical damage check: No · confirmed');
    expect(evidenceLine({ key: 'SERIAL', status: 'CONFLICT', value: 'A' }))
      .toBe('Serial number: A · conflict');
  });

  it('turns an unmapped code into a sentence and never shows the raw code', () => {
    expect(humanEnum('LOT_CONFLICT')).toBe('Lot conflict');
    expect(humanEnum('E-RLY-07')).toBe('');
    expect(humanEnum('VH3-B2609-00412')).toBe('');
    expect(humanEnum('RMA-1')).toBe('');
    expect(signalLabel('LOT_CONFLICT')).toBe('Lot conflict');
    expect(signalLabel('SUSPECTED')).toBe('Suspected');
    expect(signalLabel('nope')).toBe('Unknown');
    expect(stateLabel('LOT_CONFLICT')).toBe('Lot conflict');
    expect(stateLabel('ELIGIBLE')).toBe('Eligible');
    expect(guidanceText('LOT_CONFLICT')).toBe('Lot conflict');
    expect(guidanceText('ACTIVE')).toBe('Active');
    expect(guidanceText('nope')).toBe('');
    expect(outcomeText('NO_TROUBLE_FOUND')).toBe('no trouble found');
    expect(outcomeText('LOT_CONFLICT')).toBe('Lot conflict');
    expect(containmentLabel('NONE')).toBe('No hold');
    expect(containmentLabel('QUARANTINE')).toBe('Quarantine');
    expect(containmentLabel('LOT_CONFLICT')).toBe('Lot conflict');
    expect(safetyLabel('NOT_ASSESSED')).toBe('Not assessed');
    expect(safetyLabel('NOT_SAFETY')).toBe('Not a safety issue');
    expect(safetyLabel('LOT_CONFLICT')).toBe('Lot conflict');
    expect(why({ exclusionLabel: 'Installer not certified' })).toBe('Installer not certified');
    expect(why({ exclusionLabel: 'LOT_CONFLICT' })).toBe('Lot conflict');
    const line = evidenceLine({ key: 'SERIAL', status: 'LOT_CONFLICT', value: 'A' });
    expect(line).toBe('Serial number: A · lot conflict');
    expect(line).not.toContain('LOT_CONFLICT');
    const coded = evidenceLine({ key: 'SERIAL', status: 'CONFIRMED', value: 'LOT_CONFLICT' });
    expect(coded).toBe('Serial number: Lot conflict · confirmed');
    expect(coded).not.toContain('LOT_CONFLICT');
    expect(evidenceLine({ key: 'FAULT_CODE', status: 'UNCONFIRMED', value: 'E-RLY-07' }))
      .toBe('Fault code: E-RLY-07 · unconfirmed');
  });

  it('links each request key to the issue', () => {
    expect(requestBrowsePath('RMA-28')).toBe('/browse/RMA-28');
  });
});

describe('lots page copy', () => {
  it('lists at most the first five serials that need evidence', () => {
    const serials = Array.from({ length: 36 }, (_, index) => ({ serial: `SN-${index + 1}` }));
    expect(needsEvidenceText(serials)).toBe('36 units need evidence: SN-1, SN-2, SN-3, SN-4, SN-5, and 31 more.');
    expect(needsEvidenceText(serials.slice(0, 5))).toBe('5 units need evidence: SN-1, SN-2, SN-3, SN-4, SN-5.');
    expect(needsEvidenceText([{ serial: 'SN-1' }])).toBe('1 unit needs evidence: SN-1.');
    expect(needsEvidenceText([])).toBe('');
    expect(needsEvidenceText([{ serial: '  ' }, { serial: 'SN-9' }])).toBe('1 unit needs evidence: SN-9.');
  });

  it('labels hold and safety with a colon', () => {
    expect(holdLine('Quarantine')).toBe('Hold: quarantine');
    expect(holdLine('Inspect before use')).toBe('Hold: inspect before use');
    expect(holdLine(undefined)).toBe('Hold: no hold');
    expect(safetyLine('Not assessed')).toBe('Safety: not assessed');
    expect(safetyLine('Not a safety issue')).toBe('Safety: not a safety issue');
    expect(safetyLine(undefined)).toBe('Safety: not assessed');
  });

  it('hides a zero under review estimate and shows a non-zero one', () => {
    expect(moneyIsZero('$0')).toBe(true);
    expect(moneyIsZero('$0.00')).toBe(true);
    expect(moneyIsZero(undefined)).toBe(true);
    expect(moneyIsZero('$1,110')).toBe(false);
    const hidden = estimateLinesText({ proposed: '$3,330', applied: '$0', realisedEstimate: '$0', underReview: '$0' });
    expect(hidden).toEqual(['Proposed $3,330', 'Applied $0', 'Realised $0']);
    expect(hidden.join(' ')).not.toContain('Under review');
    expect(estimateLinesText({ proposed: '$0', applied: '$1,110', realisedEstimate: '$0', underReview: '$2,220' }))
      .toEqual(['Proposed $0', 'Applied $1,110', 'Realised $0', 'Under review estimate $2,220']);
  });

  it('names the plan from the proposal and whether guidance was applied', () => {
    expect(planColumnLabel('PENDING', false)).toBe('Awaiting approval');
    expect(planColumnLabel('PENDING', true)).toBe('Awaiting approval');
    expect(planColumnLabel('NONE', true)).toBe('Applied');
    expect(planColumnLabel('NONE', false)).toBe('Nothing to approve');
    expect(planColumnLabel('APPROVED_IN_PROGRESS', true)).toBe('Posting');
    expect(planColumnLabel('APPROVED_IN_PROGRESS', false)).toBe('Posting');
  });
});

describe('setup step status', () => {
  it('shows provision done from stored config when this visit has not run the steps', () => {
    expect(provisionSummary([], '', true)).toEqual({ label: 'Done', appearance: 'success' });
    expect(provisionSummary([], '', false)).toEqual({ label: 'Not started', appearance: 'default' });
    expect(provisionSummary([], 'Provision stopped', true)).toEqual({ label: 'Failed', appearance: 'removed' });
    expect(provisionSummary([{ status: 'pending' }], '', true)).toEqual({ label: 'In progress', appearance: 'inprogress' });
    expect(provisionSummary([{ status: 'done' }, { status: 'done' }], '', false)).toEqual({ label: 'Done', appearance: 'success' });
  });

  it('drops the duplicate title and does not stretch primary buttons', () => {
    const page = readFileSync(new URL('../src/frontend/setup.jsx', import.meta.url), 'utf8');
    expect(page).not.toContain('BatchShield setup');
    expect(page).toContain('Work through the four steps. You can run each one again.');
    expect(page).not.toContain('shouldFitContainer');
    expect(page).toContain('alignInline="start"');
    const panel = readFileSync(new URL('../src/frontend/panel.jsx', import.meta.url), 'utf8');
    expect(panel).toContain('space.050');
    expect(panel).toContain('requestBrowsePath');
  });
});
