import { describe, expect, it } from 'vitest';
import {
  chaseFacts,
  explainUnit,
  hashId,
  templateEvidenceRequest,
  type EvidenceItem,
  type UnitDecision,
} from '../../src/core/index';
import { CONFIRMATIONS, LOTS, policy, RAWS, run, S, T } from './fixture';

const LOT = LOTS[0]!;

const cert = (over: Partial<EvidenceItem> & Pick<EvidenceItem, 'evidenceId'>): EvidenceItem => ({
  key: 'INSTALLER_CERTIFIED',
  value: true,
  issueId: '20004',
  ticketKey: 'RMA-4',
  source: 'AGENT_CONFIRMED',
  sourceVersion: 'v1',
  observedAt: T,
  confirmed: true,
  supersedes: [],
  ...over,
});

describe('evidence request', () => {
  const seed = run(RAWS, CONFIRMATIONS);
  const unit = seed.bySerial(S('00418'));
  const decision = seed.decide(S('00418'));

  it('returns null for an eligible unit', () => {
    expect(chaseFacts(seed.bySerial(S('00412')), seed.decide(S('00412')), LOT, CONFIRMATIONS)).toBeNull();
  });

  it('never asks the customer for the replacement-shipped check', () => {
    expect(decision.state).toBe('NEEDS_EVIDENCE');
    const mixed: UnitDecision = { ...decision, missingKeys: ['INSTALLER_CERTIFIED', 'REPLACEMENT_SHIPPED'] };
    const facts = chaseFacts(unit, mixed, LOT, CONFIRMATIONS);
    expect(facts?.ask).toEqual(['INSTALLER_CERTIFIED']);
    expect(facts?.internalChecks).toEqual(['REPLACEMENT_SHIPPED']);
    expect(facts?.ask.join(' ')).not.toContain('REPLACEMENT_SHIPPED');
    expect(chaseFacts(unit, { ...decision, missingKeys: ['REPLACEMENT_SHIPPED'] }, LOT, CONFIRMATIONS)).toBeNull();
  });

  it('keeps the same chase id until evidence goes missing again', () => {
    const first = chaseFacts(unit, decision, LOT, CONFIRMATIONS);
    const second = chaseFacts(unit, decision, LOT, CONFIRMATIONS);
    expect(first?.chaseId).toBe(hashId('chase', unit.unitId, [['INSTALLER_CERTIFIED', 0]]));
    expect(second?.chaseId).toBe(first?.chaseId);

    const retracted = cert({ evidenceId: 'cert-retracted', retractedAt: T });
    const afterRetract = run(RAWS, [...CONFIRMATIONS, retracted]);
    const retractedUnit = afterRetract.bySerial(S('00418'));
    const retractedDecision = afterRetract.decide(S('00418'));
    const chased = chaseFacts(retractedUnit, retractedDecision, LOT, [...CONFIRMATIONS, retracted]);
    expect(retractedDecision.missingKeys).toContain('INSTALLER_CERTIFIED');
    expect(chased?.ask).toEqual(['INSTALLER_CERTIFIED']);
    expect(chased?.chaseId).toBe(hashId('chase', retractedUnit.unitId, [['INSTALLER_CERTIFIED', 1]]));
    expect(chased?.chaseId).not.toBe(first?.chaseId);

    const superseded = cert({ evidenceId: 'cert-old' });
    const replacement = cert({ evidenceId: 'cert-new', value: 'unknown', confirmed: false, supersedes: ['cert-old'] });
    const afterSupersede = run(RAWS, [...CONFIRMATIONS, superseded, replacement]);
    const supersededUnit = afterSupersede.bySerial(S('00418'));
    const supersededFacts = chaseFacts(supersededUnit, afterSupersede.decide(S('00418')), LOT, [
      ...CONFIRMATIONS,
      superseded,
      replacement,
    ]);
    expect(supersededFacts?.chaseId).toBe(hashId('chase', supersededUnit.unitId, [['INSTALLER_CERTIFIED', 1]]));
    expect(supersededFacts?.chaseId).not.toBe(first?.chaseId);
  });

  it('writes a customer reply with no internal codes', () => {
    const facts = chaseFacts(unit, decision, LOT, CONFIRMATIONS);
    if (!facts) throw new Error('expected a chase');
    const text = templateEvidenceRequest(facts);
    expect(text).not.toMatch(/_/);
    expect(text).toContain(unit.serial);
    expect(text).toContain(LOT.product);
    expect(text).toContain("a copy of the electrician's or installer's certificate for this installation");
    expect(text).not.toMatch(/\$/);
    expect(text).not.toContain('[BS:');
  });
});

describe('explainUnit', () => {
  it('quotes the exclusion label and lists source refs', () => {
    const extra = CONFIRMATIONS.map(item =>
      item.issueId === '20005' && (item.key === 'INSTALLER_CERTIFIED' || item.key === 'SERIAL')
        ? { ...item, sourceRef: `note ${item.key === 'SERIAL' ? 'serial' : 'installer'}` }
        : item,
    );
    const ran = run(RAWS, extra);
    const unit = ran.bySerial(S('00421'));
    const decision = ran.decide(S('00421'));
    const explanation = explainUnit(unit, decision, policy, extra);
    expect(decision.state).toBe('EXCLUDED');
    expect(explanation.exclusion).toBe('Installer not certified');
    expect(explanation.stateText).toBe('excluded from kit routing (stays in safety scope)');
    expect(explanation.rules).toEqual([
      { code: 'EXCLUDED_BY_RULE', text: 'a policy exclusion applies: Installer not certified' },
    ]);
    expect(explanation.evidence.find(row => row.key === 'INSTALLER_CERTIFIED')).toMatchObject({
      label: 'installer certificate',
      value: 'no',
      sourceRef: 'note installer',
      confirmed: true,
      ticketKey: 'RMA-5',
    });
    expect(explanation.evidence.find(row => row.key === 'SERIAL')?.sourceRef).toBe('note serial');
    expect(explanation.tickets).toEqual(unit.ticketKeys);
    expect(explanation.policy).toContain(policy.sopTitle);
  });
});
