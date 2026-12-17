import type { UnresolvedReason } from '../core/index';
import type { AppDeps } from './deps';
import { loadWorld } from './recompute';

const PLAIN: Record<UnresolvedReason, string> = {
  SERIAL_MISSING: 'Missing serial',
  LOT_UNKNOWN: 'Unknown lot',
  LOT_CONFLICT: 'Conflict',
};

export async function listUnresolved(
  deps: Pick<AppDeps, 'getConfig' | 'listTickets' | 'listExtraEvidence' | 'listCurrentLots' | 'getActivePolicy' | 'nowMs'>,
): Promise<{ key: string; reason: string }[]> {
  const world = await loadWorld(deps, deps.nowMs());
  if (!world) return [];
  return world.unresolved.map((item) => ({ key: item.ticketKey, reason: PLAIN[item.reason] }));
}
