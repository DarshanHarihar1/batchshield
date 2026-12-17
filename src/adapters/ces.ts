import { Filter, FilterConditions, kvs } from '@forge/kvs';
import type { LedgerEntry } from '../core/index';

const LOCK = 'bslock';
const LEDGER = 'bsledger';

type LockValue = {
  investigationId: string;
  owner: string;
  expiresAt: number;
};

function lockKey(investigationId: string): string {
  return `lock:${investigationId}`;
}

function seconds(ms: number): number {
  return Math.floor(ms / 1000);
}

/**
 * CES integers reject milliseconds. expiresAt is epoch seconds.
 * FAIL_IF_EXISTS, then a conditional take-over only when the stored expiry is in the past.
 */
export async function acquireLock(
  investigationId: string,
  owner: string,
  nowMs: number,
  ttlSec = 60,
): Promise<'ACQUIRED' | 'BUSY'> {
  const key = lockKey(investigationId);
  const value = {
    investigationId,
    owner,
    expiresAt: seconds(nowMs) + ttlSec,
  };
  try {
    await kvs.entity<LockValue>(LOCK).set(key, value, { keyPolicy: 'FAIL_IF_EXISTS' });
    return 'ACQUIRED';
  } catch {
    // held: take it over only if the stored expiresAt is already in the past
  }
  try {
    await kvs.transact()
      .set(key, value, {
        entityName: LOCK,
        conditions: new Filter<LockValue>().and('expiresAt', FilterConditions.lessThan(seconds(nowMs))),
      })
      .execute();
    return 'ACQUIRED';
  } catch {
    return 'BUSY';
  }
}

/** Conditional delete. A failed condition means someone else owns the lock. */
export async function releaseLock(investigationId: string, owner: string): Promise<void> {
  try {
    await kvs.transact()
      .delete(lockKey(investigationId), {
        entityName: LOCK,
        conditions: new Filter<LockValue>().and('owner', FilterConditions.equalTo(owner)),
      })
      .execute();
  } catch {
    // not our lock, or already gone
  }
}

export async function listLedger(investigationId: string): Promise<LedgerEntry[]> {
  const entries: LedgerEntry[] = [];
  let cursor: string | undefined;
  for (;;) {
    const built = kvs.entity<LedgerEntry>(LEDGER).query().index('by-investigation', { partition: [investigationId] }).limit(100);
    const page = cursor ? await built.cursor(cursor).getMany() : await built.getMany();
    for (const row of page.results) entries.push(row.value);
    if (!page.nextCursor || page.nextCursor === cursor) break;
    cursor = page.nextCursor;
  }
  return entries;
}

/** Key is the action id. CES rejects undefined attribute values. */
export async function putLedger(entry: LedgerEntry): Promise<void> {
  const value: LedgerEntry = { ...entry };
  for (const key of Object.keys(value) as (keyof LedgerEntry)[]) {
    if (value[key] === undefined) delete value[key];
  }
  await kvs.entity<LedgerEntry>(LEDGER).set(entry.actionId, value);
}

/** Removes every action record of an investigation, so a later run with the same ids starts clean. */
export async function deleteLedger(investigationId: string): Promise<void> {
  for (const entry of await listLedger(investigationId)) {
    await kvs.entity<LedgerEntry>(LEDGER).delete(entry.actionId);
  }
}
