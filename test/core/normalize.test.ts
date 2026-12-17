import { describe, expect, it } from 'vitest';
import {
  canonicalJson,
  hashId,
  normalizeCode,
  normalizeIntake,
  normalizeSerial,
  ticketEvidence,
  toTriBool,
  type FieldMapping,
  type RawTicket,
} from '../../src/core/index';

const T = '2026-12-17T12:00:00.000Z';
const mapping: FieldMapping = {
  projectIds: ['10202'],
  fields: {
    serial: 'cf_s',
    batch: 'cf_b',
    faultCode: 'cf_f',
    installerCertified: 'cf_i',
    inWarranty: 'cf_w',
    model: 'cf_m',
    repairType: 'cf_rt',
    faultDescription: 'cf_fd',
    softwareVersion: 'cf_sv',
    damageReport: 'cf_d',
    reportedAt: 'cf_r',
  },
};

const raw = (fields: Record<string, unknown>, over: Partial<RawTicket> = {}): RawTicket => ({
  issueId: '20001',
  key: 'RMA-1',
  projectId: '10202',
  created: T,
  fields,
  ...over,
});

const accept = (fields: Record<string, unknown>, over: Partial<RawTicket> = {}, extraction?: { serial?: string | null; batch?: string | null; faultCode?: string | null }, opts?: { allowedFaultCodes?: string[] }) => {
  const result = normalizeIntake(raw(fields, over), mapping, extraction, opts);
  if (!result.accepted) throw new Error(result.reason);
  return result.ticket;
};

describe('normalize', () => {
  it('canonicalizes objects and hashes the parts array', () => {
    expect(canonicalJson({ b: 1, a: { d: 1, c: 2 } })).toBe('{"a":{"c":2,"d":1},"b":1}');
    expect(canonicalJson({ b: 1, a: undefined, c: null })).toBe('{"b":1,"c":null}');
    expect(canonicalJson([{ b: 1, a: 2 }, 3])).toBe('[{"a":2,"b":1},3]');
    const parts = ['ticket', '20001', 'SERIAL', 'REQUEST_FORM', 'AB-01'];
    expect(canonicalJson(parts)).toBe('["ticket","20001","SERIAL","REQUEST_FORM","AB-01"]');
    expect(hashId(...parts)).toBe('a9b71b819a1ee0bfa2dc05940a18f3a9b8dee67cc9e6df9b6ff18c6c8e75415b');
    expect(hashId('a', 'b')).toBe(hashId('a', 'b'));
    expect(hashId('a', 'b')).not.toBe(hashId('b', 'a'));
  });

  it('normalizes serials: trim, uppercase, drop inner whitespace, keep zeros and punctuation', () => {
    expect(normalizeSerial('  ab-00 12  ')).toBe('AB-0012');
    expect(normalizeSerial('00-ab')).toBe('00-AB');
    expect(normalizeSerial('')).toBeUndefined();
    expect(normalizeSerial('   ')).toBeUndefined();
    expect(normalizeSerial(12)).toBeUndefined();
    expect(normalizeSerial(null)).toBeUndefined();
  });

  it('normalizes codes to the first uppercased token, unwrapping selects', () => {
    expect(normalizeCode('F02 Overheat')).toBe('F02');
    expect(normalizeCode('  f02   hot  ')).toBe('F02');
    expect(normalizeCode({ value: 'e-rly-07 relay' })).toBe('E-RLY-07');
    expect(normalizeCode('   ')).toBeUndefined();
    expect(normalizeCode(12)).toBeUndefined();
    expect(normalizeCode(null)).toBeUndefined();
  });

  it('maps yes/no tokens, booleans, numbers, and selects to tri-bools', () => {
    for (const token of ['y', 'Y', ' yes ', 'true', 'TRUE', 'certified', 'Certified', '1']) {
      expect(toTriBool(token)).toBe(true);
    }
    for (const token of ['n', 'N', ' no ', 'false', '0', 'not certified', ' NOT CERTIFIED ']) {
      expect(toTriBool(token)).toBe(false);
    }
    expect(toTriBool(true)).toBe(true);
    expect(toTriBool(false)).toBe(false);
    expect(toTriBool(1)).toBe(true);
    expect(toTriBool(0)).toBe(false);
    expect(toTriBool(2)).toBe('unknown');
    expect(toTriBool({ value: 'No' })).toBe(false);
    expect(toTriBool({ value: 'Yes' })).toBe(true);
    expect(toTriBool('certified installer')).toBe('unknown');
    expect(toTriBool('yes please')).toBe('unknown');
    expect(toTriBool('')).toBe('unknown');
    expect(toTriBool(null)).toBe('unknown');
    expect(toTriBool(undefined)).toBe('unknown');
  });

  it('rejects a project or request type that is not configured', () => {
    expect(normalizeIntake(raw({ cf_s: 'AB-1' }, { projectId: '9' }), mapping)).toEqual({
      accepted: false,
      reason: 'PROJECT_NOT_CONFIGURED',
    });
    const limited: FieldMapping = { ...mapping, requestTypeIds: ['rt-1'] };
    expect(normalizeIntake(raw({ cf_s: 'AB-1' }, { requestTypeId: 'rt-2' }), limited)).toEqual({
      accepted: false,
      reason: 'REQUEST_TYPE_NOT_CONFIGURED',
    });
    expect(normalizeIntake(raw({ cf_s: 'AB-1' }), limited)).toEqual({
      accepted: false,
      reason: 'REQUEST_TYPE_NOT_CONFIGURED',
    });
    expect(normalizeIntake(raw({ cf_s: 'AB-1' }, { requestTypeId: 'rt-1' }), limited).accepted).toBe(true);
    expect(normalizeIntake(raw({ cf_s: 'AB-1' }), { ...mapping, requestTypeIds: [] }).accepted).toBe(true);
    expect(normalizeIntake(raw({ cf_s: 'AB-1' }, { requestTypeId: 'anything' }), mapping).accepted).toBe(true);
  });

  it('reads strings, numbers, selects, and ADF, and leaves blanks absent', () => {
    const ticket = accept({
      cf_s: { value: ' ab-01 ' },
      cf_b: 2609,
      cf_f: {
        type: 'doc',
        content: [
          { type: 'paragraph', content: [{ type: 'text', text: 'F02 ' }, { type: 'text', text: 'Overheat' }] },
          { type: 'paragraph', content: [{ type: 'text', text: 'ignored' }] },
        ],
      },
      cf_i: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Yes' }] }] },
      cf_w: false,
      cf_m: '  Gen 3  ',
      cf_rt: '   ',
      cf_fd: 'arc on start',
      cf_sv: '1.2.3',
      cf_d: {
        type: 'doc',
        content: [
          { type: 'paragraph', content: [{ type: 'text', text: 'Hello ' }, { type: 'text', text: 'world' }] },
          { type: 'paragraph', content: [{ type: 'text', text: 'Line 2' }] },
        ],
      },
      cf_other: 'not mapped',
    });
    expect(ticket.serial).toEqual({ value: 'AB-01', source: 'REQUEST_FORM' });
    expect(ticket.batch).toEqual({ value: '2609', source: 'REQUEST_FORM' });
    expect(ticket.faultCode).toEqual({ value: 'F02', source: 'REQUEST_FORM' });
    expect(ticket.installerCertified).toBe(true);
    expect(ticket.attributes).toEqual({
      model: 'Gen 3',
      inWarranty: false,
      faultDescription: 'arc on start',
      softwareVersion: '1.2.3',
      damageReport: 'Hello world\nLine 2',
    });
    expect(ticket.attributes.repairType).toBeUndefined();
  });

  it('uses a parsed Reported at, otherwise created, and keeps createdAt on the issue', () => {
    const reported = '2026-01-02T03:04:05.000Z';
    const dated = accept({ cf_r: reported, cf_s: 'AB-1' });
    expect(dated.reportedAt).toBe(reported);
    expect(dated.createdAt).toBe(T);
    const fallback = accept({ cf_r: 'not-a-date', cf_s: 'AB-1' });
    expect(fallback.reportedAt).toBe(T);
    expect(fallback.createdAt).toBe(T);
    const selectDate = accept({ cf_r: { value: reported }, cf_s: 'AB-1' });
    expect(selectDate.reportedAt).toBe(reported);
  });

  it('lets extraction fill only blank serial, batch, and fault, then drops invalid values', () => {
    const filled = accept({ cf_i: 'Yes' }, {}, { serial: ' ab-1 ', batch: 'b-9', faultCode: 'f02 overheat' }, { allowedFaultCodes: ['F02'] });
    expect(filled.serial).toEqual({ value: 'AB-1', source: 'CUSTOMER_TEXT' });
    expect(filled.batch).toEqual({ value: 'B-9', source: 'CUSTOMER_TEXT' });
    expect(filled.faultCode).toEqual({ value: 'F02', source: 'CUSTOMER_TEXT' });

    const formWins = accept(
      { cf_s: 'AA-1', cf_b: 'B-1', cf_f: 'KEEP' },
      {},
      { serial: 'ZZ-9', batch: 'B-9', faultCode: 'DROP' },
    );
    expect(formWins.serial).toEqual({ value: 'AA-1', source: 'REQUEST_FORM' });
    expect(formWins.batch).toEqual({ value: 'B-1', source: 'REQUEST_FORM' });
    expect(formWins.faultCode).toEqual({ value: 'KEEP', source: 'REQUEST_FORM' });

    // The LLM never overrides a form value, even one that would fail LLM validation.
    const formKept = accept({ cf_s: 'A', cf_b: 'bad_batch', cf_f: 'NOPE' }, {}, { serial: 'OK-1', batch: 'B-2', faultCode: 'F02' }, { allowedFaultCodes: ['F02'] });
    expect(formKept.serial).toEqual({ value: 'A', source: 'REQUEST_FORM' });
    expect(formKept.batch).toEqual({ value: 'BAD_BATCH', source: 'REQUEST_FORM' });
    expect(formKept.faultCode).toEqual({ value: 'NOPE', source: 'REQUEST_FORM' });

    // Invalid LLM values are dropped when the form is blank.
    const dropped = accept({}, {}, { serial: '???', faultCode: 'ALSO-NO' }, { allowedFaultCodes: ['F02'] });
    expect(dropped.serial).toBeUndefined();
    expect(dropped.faultCode).toBeUndefined();

    const openList = accept({ cf_f: 'zzz' });
    expect(openList.faultCode).toEqual({ value: 'ZZZ', source: 'REQUEST_FORM' });
    const emptyList = accept({}, {}, { faultCode: 'F02' }, { allowedFaultCodes: [] });
    expect(emptyList.faultCode).toBeUndefined(); // empty allow-list rejects every LLM fault code
    expect(accept({ cf_f: 'F02' }, {}, undefined, { allowedFaultCodes: [] }).faultCode).toEqual({ value: 'F02', source: 'REQUEST_FORM' });
    expect(accept({}, {}, { serial: null, batch: null, faultCode: null }).serial).toBeUndefined();
  });

  it('hashes every normalized value except issue id and key', () => {
    const first = accept({ cf_s: 'AB-1', cf_f: 'F02', cf_i: 'No', cf_d: 'scratched' });
    const same = accept({ cf_s: 'AB-1', cf_f: 'F02', cf_i: 'No', cf_d: 'scratched' }, { issueId: '999', key: 'OTHER' });
    const changed = accept({ cf_s: 'AB-1', cf_f: 'F02', cf_i: 'No', cf_d: 'dented' });
    expect(first.sourceVersion).toBe(same.sourceVersion);
    expect(changed.sourceVersion).not.toBe(first.sourceVersion);
    expect(first.sourceVersion).toHaveLength(64);
  });

  it('emits unconfirmed serial, fault, and installer evidence, never damage or replacement', () => {
    const ticket = accept({
      cf_s: 'ab-1',
      cf_f: { value: 'F02 hot' },
      cf_i: 'No',
      cf_d: 'case is cracked',
      cf_r: '2026-12-01T00:00:00.000Z',
    });
    const items = ticketEvidence(ticket);
    expect(items.map(item => item.key)).toEqual(['SERIAL', 'FAULT_CODE', 'INSTALLER_CERTIFIED']);
    expect(items.map(item => item.value)).toEqual(['AB-1', 'F02', false]);
    expect(items.every(item => item.confirmed === false && item.supersedes.length === 0)).toBe(true);
    expect(items.every(item => item.observedAt === ticket.reportedAt && item.sourceVersion === ticket.sourceVersion)).toBe(true);
    expect(items.find(item => item.key === 'SERIAL')?.source).toBe('REQUEST_FORM');
    expect(items.find(item => item.key === 'INSTALLER_CERTIFIED')?.source).toBe('REQUEST_FORM');
    for (const item of items) {
      expect(item.evidenceId).toBe(hashId('ticket', ticket.issueId, item.key, item.source, item.value));
      expect(item.issueId).toBe(ticket.issueId);
      expect(item.ticketKey).toBe(ticket.key);
    }

    const unknownInstaller = accept({ cf_s: 'AB-1', cf_i: 'Unknown' });
    expect(ticketEvidence(unknownInstaller).map(item => item.key)).toEqual(['SERIAL']);

    const extracted = accept({}, {}, { serial: 'AB-9', faultCode: 'F9' });
    const extractedItems = ticketEvidence(extracted);
    expect(extractedItems.map(item => item.source)).toEqual(['CUSTOMER_TEXT', 'CUSTOMER_TEXT']);
  });
});

describe('form values are not filtered by LLM validators', () => {
  it('keeps a punctuated form serial and an unlisted form fault code', async () => {
    const { normalizeIntake } = await import('../../src/core/index');
    const res = normalizeIntake(
      { issueId: '1', key: 'RMA-1', projectId: 'p', created: '2026-12-17T00:00:00.000Z', fields: { s: 'sn/123.a', f: { value: 'X9 Other' } } },
      { projectIds: ['p'], fields: { serial: 's', faultCode: 'f' } },
      { serial: 'LLM-SERIAL', faultCode: 'ZZ' },
      { allowedFaultCodes: ['E-RLY-07'] },
    );
    expect(res.accepted && res.ticket.serial).toEqual({ value: 'SN/123.A', source: 'REQUEST_FORM' });
    expect(res.accepted && res.ticket.faultCode).toEqual({ value: 'X9', source: 'REQUEST_FORM' });
  });
});
