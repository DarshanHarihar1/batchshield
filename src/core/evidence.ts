import { EVIDENCE_KEYS, type EffectiveEvidence, type EvidenceItem, type EvidenceKey, type EvidenceValue } from './types';

export function reduceKey(key: EvidenceKey, items: readonly EvidenceItem[]): EffectiveEvidence {
  const mine = dedupe(items.filter(item => item.key === key));
  const superseded = supersededIds(mine);
  const active = mine.filter(item => !item.retractedAt && !superseded.has(item.evidenceId) && item.value !== 'unknown');
  const confirmed = active.filter(item => item.confirmed);
  const unconfirmed = active.filter(item => !item.confirmed);

  if (confirmed.length > 0) {
    const value = confirmed[0]!.value;
    if (confirmed.every(item => item.value === value)) return pack(key, 'CONFIRMED', confirmed, value);
    return pack(key, 'CONFLICT', confirmed);
  }
  if (unconfirmed.length > 0) {
    const value = unconfirmed[0]!.value;
    if (unconfirmed.every(item => item.value === value)) return pack(key, 'UNCONFIRMED', unconfirmed, value);
    return pack(key, 'CONFLICT', unconfirmed);
  }
  return pack(key, 'MISSING', []);
}

export function reduceEvidence(items: readonly EvidenceItem[]): EffectiveEvidence[] {
  return EVIDENCE_KEYS.map(key => reduceKey(key, items));
}

function pack(
  key: EvidenceKey,
  status: EffectiveEvidence['status'],
  used: readonly EvidenceItem[],
  value?: EvidenceValue,
): EffectiveEvidence {
  const result: EffectiveEvidence = {
    key,
    status,
    evidenceIds: [...new Set(used.map(item => item.evidenceId))].sort(),
    issueIds: [...new Set(used.map(item => item.issueId))].sort(),
  };
  if ((status === 'CONFIRMED' || status === 'UNCONFIRMED') && value !== undefined) result.value = value;
  return result;
}

function dedupe(items: readonly EvidenceItem[]): EvidenceItem[] {
  const seen = new Set<string>();
  const out: EvidenceItem[] = [];
  for (const item of items) {
    if (seen.has(item.evidenceId)) continue;
    seen.add(item.evidenceId);
    out.push(item);
  }
  return out;
}

/** Ids named by any item's supersedes list, including retracted items, closed transitively. */
function supersededIds(items: readonly EvidenceItem[]): Set<string> {
  const byId = new Map<string, EvidenceItem>();
  for (const item of items) byId.set(item.evidenceId, item);
  const superseded = new Set<string>();
  const queue: string[] = [];
  const push = (id: string) => {
    if (superseded.has(id)) return;
    superseded.add(id);
    queue.push(id);
  };
  for (const item of items) {
    for (const id of item.supersedes) push(id);
  }
  while (queue.length > 0) {
    const id = queue.pop();
    if (id === undefined) break;
    const item = byId.get(id);
    if (!item) continue;
    for (const child of item.supersedes) push(child);
  }
  return superseded;
}
