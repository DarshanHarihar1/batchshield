import { Filter, FilterConditions, kvs } from '@forge/kvs';

// Custom entity declared in manifest.yml. Conditions below use the names
// exported by the installed @forge/kvs typings: lessThan, equalTo.
const ENTITY = 'bslock';

function errorText(error) {
  return error instanceof Error ? error.message : String(error);
}

// ponytail: CES integer attributes reject Date.now() milliseconds; expiresAt is epoch SECONDS.
const sec = (ms) => Math.floor(ms / 1000);

function lockValue(key, owner, expiresAt) {
  return {
    investigationId: key,
    owner,
    expiresAt: sec(expiresAt),
  };
}

// Each step records what happened. A failed expectation is a row, not a throw.
function record(results, step, expected, actual, pass) {
  results.push({ step, expected, actual: String(actual), pass: Boolean(pass) });
}

async function readLock(key) {
  return kvs.entity(ENTITY).get(key);
}

export async function runLockTest() {
  const results = [];
  const key = `lock:spike-${Date.now()}`;
  const entity = kvs.entity(ENTITY);

  try {
    const now = Date.now();
    await entity.set(
      key,
      lockValue(key, 'A', now + 60000),
      { keyPolicy: 'FAIL_IF_EXISTS' },
    );
    record(results, 'a', 'success', 'success', true);
  } catch (error) {
    console.log('lock a failed', error);
    record(results, 'a', 'success', errorText(error), false);
  }

  try {
    const now = Date.now();
    await entity.set(
      key,
      lockValue(key, 'B', now + 60000),
      { keyPolicy: 'FAIL_IF_EXISTS' },
    );
    record(results, 'b', 'failure', 'success', false);
  } catch (error) {
    console.log('lock b rejected', errorText(error));
    record(results, 'b', 'failure', errorText(error), true);
  }

  try {
    const now = Date.now();
    await kvs.transact()
      .set(key, lockValue(key, 'B', now + 60000), {
        entityName: ENTITY,
        conditions: new Filter().and('expiresAt', FilterConditions.lessThan(sec(now))),
      })
      .execute();
    record(results, 'c', 'failure', 'success', false);
  } catch (error) {
    console.log('lock c rejected', errorText(error));
    record(results, 'c', 'failure', errorText(error), true);
  }

  try {
    await entity.set(key, lockValue(key, 'A', Date.now() - 1000));
    const now = Date.now();
    await kvs.transact()
      .set(key, lockValue(key, 'B', now + 60000), {
        entityName: ENTITY,
        conditions: new Filter().and('expiresAt', FilterConditions.lessThan(sec(now))),
      })
      .execute();
    const stored = await readLock(key);
    const owner = stored?.owner;
    record(results, 'd', 'success', `success owner=${owner}`, owner === 'B');
  } catch (error) {
    console.log('lock d failed', error);
    record(results, 'd', 'success', errorText(error), false);
  }

  try {
    await kvs.transact()
      .delete(key, {
        entityName: ENTITY,
        conditions: new Filter().and('owner', FilterConditions.equalTo('A')),
      })
      .execute();
    const stored = await readLock(key);
    const owner = stored === undefined ? 'undefined' : stored?.owner;
    record(results, 'e', 'failure', `success owner=${owner}`, false);
  } catch (error) {
    let owner = 'unread';
    try {
      const stored = await readLock(key);
      owner = stored === undefined ? 'undefined' : String(stored?.owner);
    } catch (readError) {
      owner = `read error ${errorText(readError)}`;
    }
    console.log('lock e rejected', errorText(error), owner);
    record(results, 'e', 'failure', `${errorText(error)}; owner=${owner}`, owner === 'B');
  }

  try {
    await kvs.transact()
      .delete(key, {
        entityName: ENTITY,
        conditions: new Filter().and('owner', FilterConditions.equalTo('B')),
      })
      .execute();
    const stored = await readLock(key);
    const gone = stored === undefined;
    record(
      results,
      'f',
      'success',
      gone ? 'success read=undefined' : `success read=${JSON.stringify(stored)}`,
      gone,
    );
  } catch (error) {
    console.log('lock f failed', error);
    record(results, 'f', 'success', errorText(error), false);
  }

  return results;
}
