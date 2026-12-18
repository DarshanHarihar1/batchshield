import {
  certifyHold,
  parseHoldRangeText,
  presentHold,
  type HoldView,
} from '../core/index';
import type { AppDeps } from './deps';
import { loadWorld, lotIdForIssue, seesEveryUnitIssue, type World } from './recompute';

export type HoldCheckResult =
  | { ok: true; message: string }
  | { ok: false; reason: 'NO_LOT' | 'NO_INVESTIGATION' | 'BAD_RANGE' };

/** Certificate for the stored hold, or for proposed ranges when `ranges` is set. */
export async function checkHold(
  input: { issueId?: string; lotId?: string; ranges?: string },
  deps: AppDeps,
): Promise<HoldCheckResult> {
  const world = await loadWorld(deps, deps.nowMs());
  if (!world) return { ok: false, reason: 'NO_LOT' };
  const lotId = await lotOf(deps, world, input);
  if (!lotId) return { ok: false, reason: 'NO_LOT' };
  const investigationId = await deps.getOpenInvestigationId(lotId);
  const stored = investigationId ? await deps.getInvestigation(investigationId) : undefined;
  if (!stored || stored.status !== 'OPEN') return { ok: false, reason: 'NO_INVESTIGATION' };

  const proposed = typeof input.ranges === 'string' ? input.ranges.trim() : '';
  let ranges = stored.containment?.ranges ?? [];
  if (proposed) {
    const parsed = parseHoldRangeText(proposed, world.lots);
    if (!parsed.ok) return { ok: false, reason: 'BAD_RANGE' };
    ranges = parsed.ranges;
  }

  const certificate = certifyHold({
    lots: world.lots,
    units: world.units,
    componentSignals: world.componentSignals,
    investigation: stored,
    ranges,
  });
  const watched = certificate.required.map((row) => row.lotId);
  for (const range of ranges) watched.push(range.lotId);
  let countsOnly = false;
  for (const memberId of watched) {
    if (!(await seesEveryUnitIssue(deps, world, memberId))) {
      countsOnly = true;
      break;
    }
  }
  const view = presentHold(certificate, ranges, countsOnly);
  if (!proposed && stored.containment?.gapReason) view.gapReason = stored.containment.gapReason;
  return { ok: true, message: holdMessage(view) };
}

async function lotOf(
  deps: AppDeps,
  world: World,
  input: { issueId?: string; lotId?: string },
): Promise<string | undefined> {
  const named = input.lotId?.trim() ?? '';
  if (named) return world.lots.some((lot) => lot.lotId === named) ? named : undefined;
  const issueId = input.issueId?.trim() ?? '';
  if (!issueId) return undefined;
  const direct = lotIdForIssue(world, issueId);
  if (direct) return direct;
  const investigations = await deps.listInvestigations();
  const match = investigations.find((item) =>
    item.status === 'OPEN' && (item.investigationIssueId === issueId || item.safetyIssueId === issueId));
  return match?.lotId;
}

function holdMessage(view: HoldView): string {
  const lines = [view.headline];
  if (view.fixNote) lines.push(view.fixNote);
  for (const gap of view.gaps) lines.push(gap);
  for (const extra of view.overHolds) lines.push(extra);
  if (view.required.length > 0) lines.push(`Required: ${view.required.join(' ')}`);
  lines.push(view.held.length > 0 ? `Held: ${view.held.join('; ')}.` : 'Held: nothing.');
  if (view.gapReason) lines.push(`Reason for the gap: ${view.gapReason}`);
  return lines.join('\n');
}
