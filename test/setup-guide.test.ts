import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { resolveLot } from '../src/core/lots';
import { normalizeSerial } from '../src/core/normalize';
import { DEMO_REQUESTS, buildDemoSeed } from '../src/application/demo-seed';
import {
  LOTS_IMPORT_NOTE,
  MCP_ADMIN_PATH,
  MCP_URL,
  PORTAL_TRY_CHANGE,
  PORTAL_TRY_FAULT,
  PORTAL_TRY_LOT,
  PORTAL_TRY_SERIAL,
  PORTAL_TRY_TEXT,
  loadPortalRequest,
  portalRequestPath,
} from '../src/application/setup-guide';

describe('setup guide', () => {
  it('uses the MCP url published in SKILL.md', () => {
    const skill = readFileSync(new URL('../SKILL.md', import.meta.url), 'utf8');
    const published = skill.match(/https:\/\/mcp\.atlassian\.com\/forge\/[0-9a-f-]+/);
    expect(published?.[0]).toBe(MCP_URL);
    expect(MCP_ADMIN_PATH).toBe(
      'Atlassian Administration → Apps → Sites → <site> → Connected apps → BatchShield → Details → Tools → Enable tools',
    );
  });

  it('builds the portal form from the service desk id and the request type id', () => {
    expect(portalRequestPath('15', '11001')).toBe('/servicedesk/customer/portal/15/create/11001');
    expect(portalRequestPath(' 15 ', '11001')).toBe('/servicedesk/customer/portal/15/create/11001');
    expect(portalRequestPath('', '11001')).toBeUndefined();
    expect(portalRequestPath('15', '')).toBeUndefined();
    expect(portalRequestPath('RMA', '11001')).toBeUndefined();
    expect(portalRequestPath('15', '../11001')).toBeUndefined();
  });

  it('suggests a new serial in lot B26-09 that the demo did not create', () => {
    const { lots } = buildDemoSeed('2026-01-01T00:00:00.000Z', 'admin');
    const demoSerials = new Set(
      DEMO_REQUESTS.map((row) => normalizeSerial(row.serial)).filter((serial): serial is string => !!serial),
    );
    const serial = normalizeSerial(PORTAL_TRY_SERIAL);
    expect(serial).toBe('VH3-B2609-00431');
    if (!serial) throw new Error('serial');
    expect(demoSerials.has(serial)).toBe(false);
    expect(resolveLot({ serial, batch: PORTAL_TRY_LOT }, lots)).toEqual({
      status: 'RESOLVED',
      lotId: 'B26-09',
      method: 'BATCH',
    });
    expect(PORTAL_TRY_TEXT).toBe(
      'A new serial in lot B26-09 (e.g. VH3-B2609-00431), fault E-RLY-07, installer certified yes.',
    );
    expect(PORTAL_TRY_TEXT).toContain(PORTAL_TRY_FAULT);
    expect(PORTAL_TRY_CHANGE).toBe(
      'The lot count goes up by one and this request is not labelled Demo data.',
    );
    expect(LOTS_IMPORT_NOTE).toBe('The demo loads sample lots. Importing replaces them.');
    const page = readFileSync(new URL('../src/frontend/setup.jsx', import.meta.url), 'utf8');
    expect(page).toContain(MCP_URL);
    expect(page).toContain('Connected apps → BatchShield → Details → Tools → Enable tools');
    expect(page).toContain('The panel works without it.');
    expect(page).toContain('a new serial in lot B26-09 (e.g. VH3-B2609-00431), fault E-RLY-07, installer certified yes.');
    expect(page).toContain('the lot count goes up by one and this request is not labelled Demo data.');
    expect(page).toContain(LOTS_IMPORT_NOTE);
  });

  it('returns the portal link when the desk has the RMA request type', async () => {
    const ready = await loadPortalRequest('RMA', {
      serviceDesk: async (projectKey) => {
        expect(projectKey).toBe('RMA');
        return { serviceDeskId: '15', requestTypeId: '11001' };
      },
    });
    expect(ready).toEqual({
      url: '/servicedesk/customer/portal/15/create/11001',
      suggestion: PORTAL_TRY_TEXT,
      change: PORTAL_TRY_CHANGE,
    });

    const missing = await loadPortalRequest('RMA', {
      serviceDesk: async () => ({ error: 'RMA is not a service desk' }),
    });
    expect(missing.url).toBeUndefined();
    expect(missing.error).toBe('RMA is not a service desk');
    expect(missing.suggestion).toBe(PORTAL_TRY_TEXT);

    const badIds = await loadPortalRequest('RMA', {
      serviceDesk: async () => ({ serviceDeskId: 'desk', requestTypeId: '11001' }),
    });
    expect(badIds.url).toBeUndefined();
    expect(badIds.error).toBe('The portal form is not available yet.');
  });
});

describe('portal link id', () => {
  it('uses the portal id when it differs from the service desk id', async () => {
    const { loadPortalRequest } = await import('../src/application/setup-guide');
    const got = await loadPortalRequest('RMA', { serviceDesk: async () => ({ serviceDeskId: '7', requestTypeId: '4', portalId: '3' }) });
    expect(got.url).toBe('/servicedesk/customer/portal/3/create/4');
  });
});
