import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { setContainment } from '../src/application/containment';
import {
  automationLotStatus,
  issueKeyFromPayload,
  type AutomationLotStatus,
} from '../src/application/automation-status';
import type { AppDeps } from '../src/application/deps';
import { recompute } from '../src/application/recompute';
import { harness, LOT_ID } from './harness';

const manifest = readFileSync(new URL('../manifest.yml', import.meta.url), 'utf8');
const skill = readFileSync(new URL('../skills/lot-investigation/SKILL.md', import.meta.url), 'utf8');

async function recomputeNow(deps: AppDeps) {
  const nowMs = deps.nowMs();
  return recompute(deps, { nowMs, runAutomatic: true, deadlineMs: nowMs + 50_000 });
}

function asStatus(result: AutomationLotStatus | { errors: { message: string }[] }): AutomationLotStatus {
  if ('errors' in result) throw new Error(result.errors.map((error) => error.message).join(' '));
  return result;
}

describe('automation lot status', () => {
  it('reads the request key from the action payload', () => {
    expect(issueKeyFromPayload({ issueKey: ' RMA-1 ' })).toBe(' RMA-1 ');
    expect(issueKeyFromPayload({ payload: { issueKey: 'RMA-2' } })).toBe('RMA-2');
    expect(issueKeyFromPayload(null)).toBe('');
  });

  it('reports a suspected lot and its hold', async () => {
    const h = harness();
    await recomputeNow(h.deps);
    expect(await setContainment({ status: 'QUARANTINE', note: 'Hold the relays.', ranges: [{ lotId: 'B26-09' }] }, '20001', 'admin', h.deps)).toEqual({
      ok: true,
    });
    const inv = await h.lot();
    const status = asStatus(await automationLotStatus('RMA-1', h.deps));

    expect(status.lotId).toBe(LOT_ID);
    expect(status.signal).toBe('suspected');
    expect(status.multiplier).toBe(8.3);
    expect(status.hold).toBe('quarantine');
    expect(status.investigationKey).toBe(inv.investigationIssueKey);
    expect(status.summary).toBe('Lot B26-09 is a suspected signal, not a confirmed defect, and the hold is quarantine.');
    expect(Object.keys(status).sort()).toEqual(['hold', 'investigationKey', 'lotId', 'multiplier', 'signal', 'summary']);
  });

  it('names the other holds', async () => {
    const h = harness();
    await recomputeNow(h.deps);
    expect(await setContainment({ status: 'INSPECT_BEFORE_USE', ranges: [{ lotId: 'B26-09' }] }, '20001', 'admin', h.deps)).toEqual({ ok: true });
    expect(asStatus(await automationLotStatus('rma-1', h.deps)).hold).toBe('inspect before use');
    expect(await setContainment({ status: 'CONTAINED', ranges: [{ lotId: 'B26-09' }] }, '20001', 'admin', h.deps)).toEqual({ ok: true });
    expect(asStatus(await automationLotStatus('RMA-1', h.deps)).hold).toBe('contained');
    expect(await setContainment({ status: 'NONE' }, '20001', 'admin', h.deps)).toEqual({ ok: true });
    expect(asStatus(await automationLotStatus('RMA-1', h.deps)).hold).toBe('none');
  });

  it('reports a normal lot', async () => {
    const h = harness();
    const status = asStatus(await automationLotStatus('RMA-7', h.deps));
    expect(status).toMatchObject({
      lotId: 'B25-11',
      signal: 'normal',
      hold: 'none',
      investigationKey: null,
      summary: 'Lot B25-11 is normal, with no hold.',
    });
    expect(status.multiplier).toBeCloseTo(0.8, 5);
  });

  it('reports a lot that does not have enough data', async () => {
    const h = harness();
    const original = h.deps.listCurrentLots.bind(h.deps);
    h.deps.listCurrentLots = async () => (await original()).map((lot) => (
      lot.lotId === 'B25-11' ? { ...lot, shippedUnits: 0 } : lot
    ));
    const status = asStatus(await automationLotStatus('RMA-7', h.deps));
    expect(status.signal).toBe('not enough data');
    expect(status.multiplier).toBeNull();
    expect(status.summary).toBe('Lot B25-11 does not have enough data for a signal, with no hold.');
  });

  it('says no lot for an unknown request and does not throw', async () => {
    const h = harness();
    await expect(automationLotStatus('RMA-404', h.deps)).resolves.toEqual({
      lotId: null,
      signal: 'no lot',
      multiplier: null,
      hold: 'none',
      investigationKey: null,
      summary: 'No lot matches this request.',
    });
  });

  it('tells the rule owner when the request key is blank', async () => {
    const h = harness();
    await expect(automationLotStatus('   ', h.deps)).resolves.toEqual({
      errors: [{ message: 'Enter a request key, for example RMA-4.' }],
    });
  });

  it('leaves the investigation key empty when the lot has no open investigation', async () => {
    const h = harness();
    await recomputeNow(h.deps);
    await h.deps.setOpenInvestigationId(LOT_ID, 'missing-investigation');
    const status = asStatus(await automationLotStatus('RMA-1', h.deps));
    expect(status.signal).toBe('suspected');
    expect(status.lotId).toBe(LOT_ID);
    expect(status.hold).toBe('none');
    expect(status.investigationKey).toBeNull();
    expect(status.summary).toBe('Lot B26-09 is a suspected signal, not a confirmed defect, with no hold.');
  });

  it('returns no serials, unit lists, customer text, or money', async () => {
    const h = harness();
    await recomputeNow(h.deps);
    expect(await setContainment({ status: 'QUARANTINE', note: 'Hold the relays.', ranges: [{ lotId: 'B26-09' }] }, '20001', 'admin', h.deps)).toEqual({
      ok: true,
    });
    const dumped = JSON.stringify(await automationLotStatus('RMA-1', h.deps));
    expect(dumped).not.toMatch(/VH3-/);
    expect(dumped).not.toMatch(/\$/);
    expect(dumped).not.toMatch(/0041/);
    expect(dumped).not.toMatch(/serial|needsEvidence|customer|cents|proposed|eligible/i);
    expect(dumped).not.toContain('Hold the relays');
  });
});

describe('automation manifest', () => {
  it('wires the skill to the agent and the provider to its own action', () => {
    expect(manifest).toMatch(/rovo:skill:\n\s*- key: lot-investigation\n\s*source:\n\s*dir: skills\/lot-investigation/);
    expect(manifest).toMatch(/dependencies:\n\s*tools:\n\s*- bs-lot-status\n\s*- bs-check-hold\n\s*- bs-explain-unit\n\s*- bs-draft-evidence-request\n\s*- bs-safety-brief/);
    expect(manifest).toMatch(/key: bs-agent[\s\S]*?skills:\n\s*- lot-investigation/);
    expect(manifest).toMatch(/automation:actionProvider:\n\s*- key: bs-automation\n\s*actions:\n\s*- bs-auto-lot-status/);
    expect(manifest).toMatch(/- key: bs-auto-lot-status\n\s*name: Get BatchShield lot status\n\s*function: act-auto-lot-status\n\s*actionVerb: GET/);
    expect(manifest).toMatch(/entityName: lotstatus\n\s*outputType: OBJECT\n\s*outputDomain: batchshield/);
    expect(manifest).toContain('handler: automation.lotStatus');
    expect(manifest).not.toMatch(/actions:\n\s*- bs-lot-status\n\s*- bs-explain-unit\n\s*- bs-draft-evidence-request\n\s*- bs-safety-brief\n\s*- bs-auto-lot-status/);

    expect(skill.startsWith('---\nname: lot-investigation\n')).toBe(true);
    const description = skill.match(/^description: (.+)$/m)?.[1] ?? '';
    expect(description.length).toBeGreaterThanOrEqual(50);
    expect(skill).toContain('allowed-tools: bs-lot-status bs-check-hold bs-explain-unit bs-draft-evidence-request bs-safety-brief');
  });
});
