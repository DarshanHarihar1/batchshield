/** MCP server from SKILL.md. The panel works without it. */
export const MCP_URL = 'https://mcp.atlassian.com/forge/0ddb0864-6b8a-4d2e-83fd-db7c52173824';

/** Site admin path that turns the tools on. `<site>` is the site name. */
export const MCP_ADMIN_PATH =
  'Atlassian Administration → Apps → Sites → <site> → Connected apps → BatchShield → Details → Tools → Enable tools';

/** A serial that is not in the demo run, in lot B26-09. */
export const PORTAL_TRY_SERIAL = 'VH3-B2609-00431';
export const PORTAL_TRY_LOT = 'B26-09';
export const PORTAL_TRY_FAULT = 'E-RLY-07';

export const PORTAL_TRY_TEXT =
  `A new serial in lot ${PORTAL_TRY_LOT} (e.g. ${PORTAL_TRY_SERIAL}), fault ${PORTAL_TRY_FAULT}, installer certified yes.`;

export const PORTAL_TRY_CHANGE =
  'The lot count goes up by one and this request is not labelled Demo data.';

export const LOTS_IMPORT_NOTE = 'The demo loads sample lots. Importing replaces them.';

export type PortalDesk =
  | { serviceDeskId: string; requestTypeId: string; portalId?: string }
  | { error: string };

export type PortalRequest = {
  suggestion: string;
  change: string;
  url?: string;
  error?: string;
};

/** Customer portal create form. Ids are the service desk id and the request type id. */
export function portalRequestPath(serviceDeskId: string, requestTypeId: string): string | undefined {
  const desk = serviceDeskId.trim();
  const type = requestTypeId.trim();
  if (!/^[0-9]+$/.test(desk) || !/^[0-9]+$/.test(type)) return undefined;
  return `/servicedesk/customer/portal/${desk}/create/${type}`;
}

export async function loadPortalRequest(
  projectKey: string,
  deps: { serviceDesk(projectKey: string): Promise<PortalDesk> },
): Promise<PortalRequest> {
  const copy = { suggestion: PORTAL_TRY_TEXT, change: PORTAL_TRY_CHANGE };
  let desk: PortalDesk;
  try {
    desk = await deps.serviceDesk(projectKey);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ...copy, error: message || 'The portal form is not available yet.' };
  }
  if ('error' in desk) return { ...copy, error: desk.error };
  const url = portalRequestPath(desk.portalId ?? desk.serviceDeskId, desk.requestTypeId);
  if (!url) return { ...copy, error: 'The portal form is not available yet.' };
  return { ...copy, url };
}
