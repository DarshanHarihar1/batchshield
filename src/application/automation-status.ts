import type { ContainmentStatus, SignalCalculation } from '../core/index';
import type { AppDeps } from './deps';
import { loadWorld, lotIdForIssue } from './recompute';

/** Words Automation can branch on. A suspected signal is not a confirmed defect. */
export type AutomationSignal = 'suspected' | 'normal' | 'not enough data' | 'no lot';

export type AutomationHold = 'none' | 'quarantine' | 'inspect before use' | 'contained';

/** Lot-level facts only. No serials, unit lists, customer text, or money. */
export type AutomationLotStatus = {
  lotId: string | null;
  signal: AutomationSignal;
  multiplier: number | null;
  hold: AutomationHold;
  investigationKey: string | null;
  summary: string;
};

/** Stops the rule and tells the rule owner. Used for a blank request key, not for an unknown lot. */
export type AutomationInputError = {
  errors: { message: string }[];
};

export function issueKeyFromPayload(payload: unknown): string {
  if (!payload || typeof payload !== 'object') return '';
  const body = payload as { issueKey?: unknown; payload?: unknown };
  if (typeof body.issueKey === 'string') return body.issueKey;
  const nested = body.payload;
  if (nested && typeof nested === 'object' && typeof (nested as { issueKey?: unknown }).issueKey === 'string') {
    return (nested as { issueKey: string }).issueKey;
  }
  return '';
}

function noLot(): AutomationLotStatus {
  return {
    lotId: null,
    signal: 'no lot',
    multiplier: null,
    hold: 'none',
    investigationKey: null,
    summary: 'No lot matches this request.',
  };
}

function signalWord(status: SignalCalculation['status']): AutomationSignal {
  if (status === 'SUSPECTED') return 'suspected';
  if (status === 'NORMAL') return 'normal';
  return 'not enough data';
}

function holdWord(status: ContainmentStatus | undefined): AutomationHold {
  if (status === 'QUARANTINE') return 'quarantine';
  if (status === 'INSPECT_BEFORE_USE') return 'inspect before use';
  if (status === 'CONTAINED') return 'contained';
  return 'none';
}

function summaryFor(lotId: string, signal: AutomationSignal, hold: AutomationHold): string {
  const signalText = signal === 'suspected'
    ? 'is a suspected signal, not a confirmed defect'
    : signal === 'normal'
      ? 'is normal'
      : 'does not have enough data for a signal';
  if (hold === 'none') return `Lot ${lotId} ${signalText}, with no hold.`;
  return `Lot ${lotId} ${signalText}, and the hold is ${hold}.`;
}

/**
 * Lot status for an automation rule. Runs as the app: the request is resolved from
 * stored tickets, not from the signed-in user. Unknown requests return "no lot".
 * A blank key returns the error list Automation shows the rule owner.
 */
export async function automationLotStatus(
  issueKey: string,
  deps: AppDeps,
): Promise<AutomationLotStatus | AutomationInputError> {
  const key = issueKey.trim();
  if (!key) {
    return { errors: [{ message: 'Enter a request key, for example RMA-4.' }] };
  }

  const world = await loadWorld(deps, deps.nowMs());
  if (!world) return noLot();

  const ticket = world.tickets.find((record) => record.ticket.key.toLowerCase() === key.toLowerCase());
  if (!ticket) return noLot();

  const lotId = lotIdForIssue(world, ticket.ticket.issueId);
  const lot = lotId ? world.lots.find((item) => item.lotId === lotId) : undefined;
  const signal = lotId ? world.signals.find((item) => item.lotId === lotId) : undefined;
  if (!lot || !signal || !lotId) return noLot();

  const investigationId = await deps.getOpenInvestigationId(lot.lotId);
  const stored = investigationId ? await deps.getInvestigation(investigationId) : undefined;
  const investigation = stored && stored.status === 'OPEN' ? stored : undefined;
  const spoken = signalWord(signal.status);
  const hold = holdWord(investigation?.containment?.status);
  const multiplier = typeof signal.multiplier === 'number' && Number.isFinite(signal.multiplier) && spoken !== 'not enough data'
    ? Math.round(signal.multiplier * 10) / 10
    : null;

  return {
    lotId: lot.lotId,
    signal: spoken,
    multiplier,
    hold,
    investigationKey: investigation?.investigationIssueKey ?? null,
    summary: summaryFor(lot.lotId, spoken, hold),
  };
}
