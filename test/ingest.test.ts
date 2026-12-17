import { describe, expect, it, vi } from 'vitest';
import type { BsConfig } from '../src/application/config';
import {
  ingestTicket,
  toRawTicket,
  type IngestDeps,
  type TicketRecord,
} from '../src/application/ingest-ticket';

const config: BsConfig = {
  installationId: 'install-1',
  mapping: {
    projectIds: ['10202'],
    fields: {
      serial: 'cf_s',
      batch: 'cf_b',
      faultCode: 'cf_f',
      damageReport: 'cf_d',
    },
  },
  requestTypeFieldId: 'cf_rt',
  faultCodes: [{ code: 'E-RLY-07', label: 'Relay fault' }],
};

const adf = (text: string) => ({
  type: 'doc',
  version: 1,
  content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
});

function issue(fields: Record<string, unknown> = {}, over: Record<string, unknown> = {}) {
  return {
    id: '20001',
    key: 'RMA-1',
    fields: {
      project: { id: '10202', key: 'RMA' },
      summary: 'Charger will not start',
      description: adf('Serial VH3-B2609-00412'),
      created: '2026-12-01T00:00:00.000Z',
      cf_rt: { requestType: { id: '323', name: 'Fault' } },
      ...fields,
    },
    ...over,
  };
}

function harness(body: unknown, gapFill?: IngestDeps['gapFill'], over: Partial<BsConfig> = {}) {
  const store = new Map<string, TicketRecord>();
  let writes = 0;
  const deps: IngestDeps = {
    config: {
      ...config,
      ...over,
      mapping: over.mapping ?? config.mapping,
      faultCodes: over.faultCodes ?? config.faultCodes,
    },
    readIssue: async () => body,
    getTicket: async (id) => store.get(id),
    putTicket: async (record) => {
      writes += 1;
      store.set(record.ticket.issueId, structuredClone(record));
    },
    gapFill: gapFill ?? (async () => ({ ok: true, facts: {} })),
    now: () => '2026-12-17T12:00:00.000Z',
  };
  return { deps, store, writes: () => writes };
}

describe('ingest', () => {
  it('maps project, created, request type and field values from issue JSON', () => {
    const damage = adf('scorch mark on the relay');
    const select = { value: 'E-RLY-07 Relay open' };
    const raw = toRawTicket(issue({
      cf_s: { value: 'VH3-B2609-00412' },
      cf_b: 'B26-09',
      cf_f: select,
      cf_d: damage,
      customfield_unused: 'nope',
    }), config);
    expect(raw.issueId).toBe('20001');
    expect(raw.key).toBe('RMA-1');
    expect(raw.projectId).toBe('10202');
    expect(raw.created).toBe('2026-12-01T00:00:00.000Z');
    expect(raw.requestTypeId).toBe('323');
    expect(raw.fields.cf_s).toEqual({ value: 'VH3-B2609-00412' });
    expect(raw.fields.cf_b).toBe('B26-09');
    expect(raw.fields.cf_f).toEqual(select);
    expect(raw.fields.cf_d).toEqual(damage);
    expect(raw.fields.customfield_unused).toBeUndefined();
    expect(raw.fields.summary).toBeUndefined();
  });

  it('rejects a ticket in an unconfigured project without writing or calling gapFill', async () => {
    const gapFill = vi.fn(async () => ({ ok: true as const, facts: { serial: 'VH3-B2609-00412' } }));
    const { deps, writes } = harness(issue({}, { fields: undefined }), gapFill);
    const body = issue();
    body.fields.project = { id: '99999', key: 'OTHER' };
    deps.readIssue = async () => body;
    const result = await ingestTicket('20001', deps);
    expect(result).toEqual({ outcome: 'REJECTED', reason: 'PROJECT_NOT_CONFIGURED' });
    expect(writes()).toBe(0);
    expect(gapFill).not.toHaveBeenCalled();
  });

  it('stores a complete form once and leaves a replay unchanged', async () => {
    const gapFill = vi.fn(async () => ({ ok: true as const, facts: { serial: 'NOPE' } }));
    const { deps, store, writes } = harness(issue({
      cf_s: 'VH3-B2609-00412',
      cf_b: 'B26-09',
      cf_f: { value: 'E-RLY-07 Relay' },
    }), gapFill);
    const first = await ingestTicket('20001', deps);
    expect(first.outcome).toBe('STORED');
    expect(gapFill).not.toHaveBeenCalled();
    const saved = store.get('20001');
    expect(saved?.ticket.serial).toEqual({ value: 'VH3-B2609-00412', source: 'REQUEST_FORM' });
    expect(saved?.ticket.batch).toEqual({ value: 'B26-09', source: 'REQUEST_FORM' });
    expect(saved?.ticket.faultCode).toEqual({ value: 'E-RLY-07', source: 'REQUEST_FORM' });
    const second = await ingestTicket('20001', deps);
    expect(second).toEqual({ outcome: 'UNCHANGED', sourceVersion: first.sourceVersion });
    expect(writes()).toBe(1);
    expect(gapFill).not.toHaveBeenCalled();
  });

  it('gap-fills a missing serial once and reuses the extraction when the description is unchanged', async () => {
    const gapFill = vi.fn(async (text: { summary: string; description: string }) => {
      expect(text.description).toContain('VH3-B2609-00412');
      expect(text.summary).toBe('Charger will not start');
      return { ok: true as const, facts: { serial: 'VH3-B2609-00412' } };
    });
    const { deps, store, writes } = harness(issue({
      cf_b: 'B26-09',
      cf_f: { value: 'E-RLY-07' },
    }), gapFill);
    const first = await ingestTicket('20001', deps);
    expect(first.outcome).toBe('STORED');
    expect(store.get('20001')?.ticket.serial).toEqual({ value: 'VH3-B2609-00412', source: 'CUSTOMER_TEXT' });
    expect(gapFill).toHaveBeenCalledTimes(1);
    const second = await ingestTicket('20001', deps);
    expect(second.outcome).toBe('UNCHANGED');
    expect(gapFill).toHaveBeenCalledTimes(1);
    expect(writes()).toBe(1);
  });

  it('keeps the form serial when the model returns a different one', async () => {
    const gapFill = vi.fn(async () => ({ ok: true as const, facts: { serial: 'VH3-OTHER', batch: 'B26-09' } }));
    const { deps, store } = harness(issue({
      cf_s: { value: 'VH3-KEEP' },
      cf_f: { value: 'E-RLY-07' },
    }), gapFill);
    const result = await ingestTicket('20001', deps);
    expect(result.outcome).toBe('STORED');
    expect(gapFill).toHaveBeenCalledTimes(1);
    expect(store.get('20001')?.ticket.serial).toEqual({ value: 'VH3-KEEP', source: 'REQUEST_FORM' });
  });

  it('drops a fault code the model returns that is not in config', async () => {
    const gapFill = vi.fn(async () => ({ ok: true as const, facts: { faultCode: 'F99' } }));
    const { deps, store } = harness(issue({
      cf_s: 'VH3-B2609-00412',
      cf_b: 'B26-09',
    }), gapFill);
    const result = await ingestTicket('20001', deps);
    expect(result.outcome).toBe('STORED');
    expect(store.get('20001')?.ticket.faultCode).toBeUndefined();
    expect(store.get('20001')?.extraction?.faultCode).toBe('F99');
  });

  it('stores the ticket when gapFill fails and does not keep an extraction', async () => {
    const gapFill = vi.fn(async () => ({ ok: false as const, error: 'model down' }));
    const { deps, store } = harness(issue({
      cf_b: 'B26-09',
      cf_f: { value: 'E-RLY-07' },
    }), gapFill);
    const result = await ingestTicket('20001', deps);
    expect(result.outcome).toBe('STORED');
    expect(store.get('20001')?.ticket.serial).toBeUndefined();
    expect(store.get('20001')?.extraction).toBeUndefined();
    expect(gapFill).toHaveBeenCalledTimes(1);
  });

  it('calls gapFill again when the description changes and stores the new version', async () => {
    const gapFill = vi.fn(async (text: { description: string }) => {
      const serial = text.description.includes('00430') ? 'VH3-B2609-00430' : 'VH3-B2609-00412';
      return { ok: true as const, facts: { serial } };
    });
    const body = issue({ cf_b: 'B26-09', cf_f: { value: 'E-RLY-07' } });
    const { deps, store } = harness(body, gapFill);
    const first = await ingestTicket('20001', deps);
    expect(first.outcome).toBe('STORED');
    body.fields.description = adf('Serial VH3-B2609-00430');
    const second = await ingestTicket('20001', deps);
    expect(second.outcome).toBe('STORED');
    expect(second.sourceVersion).not.toBe(first.sourceVersion);
    expect(gapFill).toHaveBeenCalledTimes(2);
    expect(store.get('20001')?.ticket.serial).toEqual({ value: 'VH3-B2609-00430', source: 'CUSTOMER_TEXT' });
  });
});
