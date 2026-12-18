import { describe, expect, it } from 'vitest';
import type { Investigation } from '../src/core/index';
import { advanceDemoRun, cleanupDemoRun } from '../src/application/demo-run';
import { DEMO_REQUESTS, EU_PROJECT_KEY, demoMarker } from '../src/application/demo-seed';
import { loadWorld } from '../src/application/recompute';
import { importLots, parseLotsCsv } from '../src/application/lots-import';
import { BS_FIELDS, type BsConfig } from '../src/application/config';
import { isProvisionedSite, loadReadiness } from '../src/application/readiness';
import { listUnresolved } from '../src/application/unresolved';
import { T, mapping, normalize, raw } from './core/fixture';
import { harness } from './harness';

const HEADER = [
  'lotId',
  'revision',
  'product',
  'componentFamily',
  'shippedUnits',
  'shipStart',
  'baselineRatePerWindow',
  'windowDays',
  'faultCodes',
  'unitReplacementCents',
  'fieldKitCents',
  'effectiveDate',
  'serialFrom',
  'serialTo',
].join(',');

function lotRow(lotId: string, from: string, to: string): string {
  return [
    lotId,
    'r1',
    'VoltHome Charger Gen-3',
    'relay-module',
    '10',
    T,
    '0.005',
    '90',
    'E-RLY-07',
    '120000',
    '9000',
    T,
    from,
    to,
  ].join(',');
}

function input(h: ReturnType<typeof harness>) {
  return { accountId: 'admin', projectKey: 'RMA', deadlineMs: h.deps.nowMs() + 60_000 };
}

const PRE: Investigation = {
  investigationId: 'pre-inv',
  streamId: 'pre-stream',
  lotId: 'KEPT',
  componentFamily: 'other',
  countRuleKey: 'all',
  episode: 1,
  status: 'OPEN',
  investigationIssueId: 'pre-issue',
  openedAt: T,
  detection: { detectedAt: T, n: 1, expectedCount: 0, multiplier: 1 },
  lastCheckedAt: T,
  guidance: {},
  guidanceHistory: [],
};

describe('setup', () => {
  it('resumes a demo run after a crash mid-create without duplicates', async () => {
    const h = harness({ seeded: false });
    const real = h.demo.createCustomerRequest.bind(h.demo);
    let crashed = false;
    h.demo.createCustomerRequest = async (draft) => {
      const made = await real(draft);
      if (!crashed && draft.description.includes(':3]')) {
        crashed = true;
        throw new Error('crash');
      }
      return made;
    };
    await expect(advanceDemoRun(input(h), h.demo)).rejects.toThrow('crash');
    const progress = await advanceDemoRun(input(h), h.demo);
    expect(progress.ready).toBe(true);
    expect(h.customers).toHaveLength(10);
    for (const spec of DEMO_REQUESTS) {
      const marker = demoMarker(progress.runId, spec.n);
      expect(h.customers.filter((request) => request.description.includes(marker))).toHaveLength(1);
    }
  });

  it('reaches demo ready with $3,330 proposed', async () => {
    const h = harness({ seeded: false });
    const progress = await advanceDemoRun(input(h), h.demo);
    expect(progress.ready).toBe(true);
    expect(progress.investigationKey).toBeTruthy();
    expect(progress.safetyReviewKey).toBeTruthy();
    const inv = await h.lot();
    expect(inv.latestProposalId).toBeTruthy();
    const proposal = await h.deps.getProposal(inv.latestProposalId ?? '');
    expect(proposal?.estimate.proposedCents).toBe(333_000);
  });

  it('creates requests 2 and 3 in RMA-EU and keeps the proposal at $3,330', async () => {
    const h = harness({ seeded: false });
    const progress = await advanceDemoRun(input(h), h.demo);
    expect(progress.ready).toBe(true);
    const eu = h.customers.filter((request) => request.projectKey === EU_PROJECT_KEY);
    const rma = h.customers.filter((request) => request.projectKey === 'RMA');
    expect(eu).toHaveLength(2);
    expect(rma).toHaveLength(8);
    const serialField = mapping.fields.serial ?? '';
    expect(eu.map((request) => request.fields[serialField]).sort()).toEqual([
      'VH3-B2609-00415',
      'VH3-B2609-00417',
    ]);
    const inv = await h.lot();
    const proposal = await h.deps.getProposal(inv.latestProposalId ?? '');
    expect(proposal?.estimate.proposedCents).toBe(333_000);
    expect((await h.deps.getConfig())?.mapping.projectIds).toContain('p-rmaeu');
  });

  it('creates lot B26-10 with two requests so the shared part batch is suspected', async () => {
    const h = harness({ seeded: false });
    const progress = await advanceDemoRun(input(h), h.demo);
    expect(progress.ready).toBe(true);
    expect(progress.total).toBe(10);
    const world = await loadWorld(h.deps, h.deps.nowMs());
    if (!world) throw new Error('missing world');
    const lot = world.lots.find((item) => item.lotId === 'B26-10');
    expect(lot).toMatchObject({
      product: 'VoltHome Charger Gen-3',
      serialPrefix: 'VH3-B2610-',
      supplier: 'Northline Components',
      componentLot: 'NC-RLY-2609',
      shippedUnits: 160,
    });
    expect(world.signals.find((item) => item.lotId === 'B26-10')).toMatchObject({ n: 2, status: 'NORMAL' });
    const group = world.componentSignals.find((item) => item.lotIds.includes('B26-10'));
    expect(group).toMatchObject({
      status: 'SUSPECTED',
      n: 7,
      lotIds: ['B26-09', 'B26-10'],
      atRiskLotIds: ['B26-10'],
      multiplier: 5,
    });
    expect(group?.expectedCount).toBeCloseTo(1.4, 5);
  });

  it('deletes RMA-EU only when this run created it', async () => {
    const created = harness({ seeded: false });
    await advanceDemoRun(input(created), created.demo);
    await cleanupDemoRun({ deadlineMs: created.deps.nowMs() + 60_000 }, created.demo);
    expect(created.deletedProjects).toEqual([EU_PROJECT_KEY]);
    const cleared = (await created.deps.getConfig())?.mapping.projectIds ?? [];
    expect(cleared).not.toContain('p-rmaeu');
    expect(cleared).toContain('10202');

    const existing = harness({ seeded: false, rmaeuExists: true });
    await advanceDemoRun(input(existing), existing.demo);
    await cleanupDemoRun({ deadlineMs: existing.deps.nowMs() + 60_000 }, existing.demo);
    expect(existing.deletedProjects).toEqual([]);
    expect((await existing.deps.getConfig())?.mapping.projectIds).toContain('p-rmaeu');
  });

  it('cleans up only the demo run and ignores a second cleanup', async () => {
    const h = harness({ seeded: false });
    await h.putInvestigation(PRE);
    const keeper = normalize(raw(9, 0, {}));
    keeper.issueId = 'keep-issue';
    keeper.key = 'RMA-KEEP';
    await h.putTicket({ ticket: keeper, descriptionDigest: 'keep', ingestedAt: T });
    h.customers.push({
      id: 'keep-issue',
      key: 'RMA-KEEP',
      projectKey: 'RMA',
      summary: 'kept',
      description: 'not a demo request',
      labels: [],
      fields: {},
      created: T,
    });
    const progress = await advanceDemoRun(input(h), h.demo);
    expect(progress.ready).toBe(true);
    const demoIds = (await h.demo.getDemoRun())?.created.map((item) => item.issueId) ?? [];
    expect(demoIds.length).toBe(10);

    const first = await cleanupDemoRun({ deadlineMs: h.deps.nowMs() + 60_000 }, h.demo);
    expect(first.already).toBe(false);
    const deleted = h.deleted.map((item) => item.issueId);
    for (const id of demoIds) {
      expect(deleted).toContain(id);
      expect(await h.deps.getTicket(id)).toBeUndefined();
    }
    expect(deleted).not.toContain('keep-issue');
    expect(deleted).not.toContain('pre-issue');
    expect(h.customers.map((request) => request.id)).toEqual(['keep-issue']);
    expect((await h.deps.getTicket('keep-issue'))?.ticket.key).toBe('RMA-KEEP');
    const kept = await h.deps.getInvestigation('pre-inv');
    expect(kept?.investigationIssueId).toBe('pre-issue');
    expect(h.issues).toHaveLength(0);
    const evidence = await h.deps.listExtraEvidence();
    expect(evidence.some((item) => demoIds.includes(item.issueId))).toBe(false);

    const second = await cleanupDemoRun({ deadlineMs: h.deps.nowMs() + 60_000 }, h.demo);
    expect(second.already).toBe(true);
    expect(h.deleted).toHaveLength(deleted.length);
    expect((await h.deps.getTicket('keep-issue'))?.ticket.key).toBe('RMA-KEEP');
    expect((await h.deps.getInvestigation('pre-inv'))?.investigationIssueId).toBe('pre-issue');
  });

  it('runs again after a cleanup and opens a new investigation issue', async () => {
    const h = harness({ seeded: false });
    expect((await advanceDemoRun(input(h), h.demo)).ready).toBe(true);
    await cleanupDemoRun({ deadlineMs: h.deps.nowMs() + 60_000 }, h.demo);
    expect(h.issues).toHaveLength(0);
    expect((await advanceDemoRun(input(h), h.demo)).ready).toBe(true);
    const inv = await h.lot();
    expect(inv.investigationIssueId).toBeTruthy();
    expect(h.issues.some((issue) => issue.id === inv.investigationIssueId)).toBe(true);
  });

  it('keeps a real investigation that opens during the demo run', async () => {
    const h = harness({ seeded: false });
    const early = await advanceDemoRun({ ...input(h), deadlineMs: h.deps.nowMs() }, h.demo);
    expect(early.ready).toBe(false);
    await h.putInvestigation({ ...PRE, investigationId: 'mid-inv', streamId: 'mid-stream', investigationIssueId: 'mid-issue' });
    expect((await advanceDemoRun(input(h), h.demo)).ready).toBe(true);
    await cleanupDemoRun({ deadlineMs: h.deps.nowMs() + 60_000 }, h.demo);
    expect(h.deleted.map((item) => item.issueId)).not.toContain('mid-issue');
    expect((await h.deps.getInvestigation('mid-inv'))?.investigationIssueId).toBe('mid-issue');
  });

  it('rejects a bad CSV row and overlapping serial ranges', async () => {
    const saved: string[] = [];
    const bad = await importLots(`${HEADER}\n${lotRow('', 'VH3-00010', 'VH3-00020')}`, 'admin', T, {
      putLot: async (lot) => {
        saved.push(lot.lotId);
      },
      listCurrentLots: async () => [],
    });
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.errors.some((error) => error.startsWith('Row 2:'))).toBe(true);
    expect(saved).toHaveLength(0);

    const overlap = await importLots(
      `${HEADER}\n${lotRow('A', 'VH3-00010', 'VH3-00020')}\n${lotRow('B', 'VH3-00015', 'VH3-00025')}`,
      'admin',
      T,
      {
        putLot: async (lot) => {
          saved.push(lot.lotId);
        },
        listCurrentLots: async () => [],
      },
    );
    expect(overlap.ok).toBe(false);
    if (!overlap.ok) expect(overlap.errors.some((error) => error.includes('range overlap'))).toBe(true);
    expect(saved).toHaveLength(0);
  });

  it('imports optional supplier and component lot columns and omits blanks', () => {
    const meta = { importedBy: 'admin', importedAt: T };
    const header = `${HEADER},supplier,componentLot`;
    const present = parseLotsCsv(
      `${header}\n${lotRow('A', 'VH3-00010', 'VH3-00020')},Northline Components,NC-RLY-2609`,
      meta,
    );
    expect(present.ok).toBe(true);
    if (present.ok) {
      expect(present.lots[0]?.supplier).toBe('Northline Components');
      expect(present.lots[0]?.componentLot).toBe('NC-RLY-2609');
    }
    const blank = parseLotsCsv(`${header}\n${lotRow('A', 'VH3-00010', 'VH3-00020')},,`, meta);
    expect(blank.ok).toBe(true);
    if (blank.ok) {
      expect(blank.lots[0]?.supplier).toBeUndefined();
      expect(blank.lots[0]?.componentLot).toBeUndefined();
    }
    const legacy = parseLotsCsv(`${HEADER}\n${lotRow('A', 'VH3-00010', 'VH3-00020')}`, meta);
    expect(legacy.ok).toBe(true);
    if (legacy.ok) {
      expect(legacy.lots[0]?.supplier).toBeUndefined();
      expect(legacy.lots[0]?.componentLot).toBeUndefined();
    }
  });

  it('reports readiness that is not ready with a fix', async () => {
    const report = await loadReadiness('RMA', 'BSI', 'admin', {
      getConfig: async () => undefined,
      findFieldIdsByName: async () => ({}),
      fieldsOnScreens: async () => [],
      serviceDesk: async () => ({ serviceDesk: false, requestTypes: [] }),
      intakeFormCovers: async () => false,
      appCanCreateIssues: async () => false,
      accountGroups: async () => ['jira-users'],
      listCurrentLots: async () => [],
      getActivePolicy: async () => undefined,
      pingLlm: async () => false,
    });
    const byId = new Map(report.items.map((item) => [item.id, item]));
    expect(byId.get('fields')).toMatchObject({ ok: false, fix: 'Click Configure' });
    expect(byId.get('screens')).toMatchObject({ ok: false, fix: 'Click Configure' });
    expect(byId.get('request-type')).toMatchObject({ ok: false, fix: 'Click Create intake form' });
    expect(byId.get('portal-group')).toMatchObject({
      ok: false,
      fix: 'Add the request type to a portal group.',
      link: '/jira/servicedesk/projects/RMA/settings/request-types',
    });
    expect(byId.get('service-desk')?.ok).toBe(false);
    expect(byId.get('create-issues')?.ok).toBe(false);
    expect(byId.get('approver')).toMatchObject({ ok: false });
    expect(byId.get('lots')).toMatchObject({ ok: false, fix: 'Import lots or start the demo run' });
    expect(byId.get('llm')).toMatchObject({ ok: true, note: 'Template wording will be used' });
    expect(report.provisioned).toBe(false);
  });

  it('treats stored projects and readiness fields as provisioned', async () => {
    const fields: BsConfig['mapping']['fields'] = {};
    const fieldIds: Record<string, string> = {};
    for (const row of BS_FIELDS) {
      fields[row.field] = `id-${row.field}`;
      fieldIds[row.name] = `id-${row.field}`;
    }
    const config: BsConfig = {
      installationId: 'install-1',
      mapping: { projectIds: ['10001'], fields },
      faultCodes: [],
      investigationProjectKey: 'BSI',
    };
    expect(isProvisionedSite(config, fieldIds)).toBe(true);
    expect(isProvisionedSite({ ...config, investigationProjectKey: '  ' }, fieldIds)).toBe(false);
    expect(isProvisionedSite({ ...config, mapping: { projectIds: [], fields } }, fieldIds)).toBe(false);
    expect(isProvisionedSite(config, {})).toBe(false);
    expect(isProvisionedSite(undefined, fieldIds)).toBe(false);

    const report = await loadReadiness('RMA', 'BSI', 'admin', {
      getConfig: async () => config,
      findFieldIdsByName: async () => fieldIds,
      fieldsOnScreens: async () => Object.values(fields).filter((id): id is string => typeof id === 'string'),
      serviceDesk: async () => ({ serviceDesk: true, requestTypes: [] }),
      intakeFormCovers: async () => false,
      appCanCreateIssues: async () => true,
      accountGroups: async () => ['jira-servicemanagement-users'],
      listCurrentLots: async () => [],
      getActivePolicy: async () => undefined,
      pingLlm: async () => true,
    });
    expect(report.provisioned).toBe(true);
    expect(report.items.find((item) => item.id === 'fields')?.ok).toBe(true);
  });

  it('lists the batch-only request as unresolved', async () => {
    const h = harness();
    const rows = await listUnresolved(h.deps);
    expect(rows).toContainEqual({ key: 'RMA-8', reason: 'Missing serial' });
  });
});
