import Resolver from '@forge/resolver';
import { kvs } from '@forge/kvs';
import { runLockTest } from './lock.js';

const resolver = new Resolver();

// Issue panel context. extension.issue.key is the work item this panel is on.
resolver.define('getInfo', async ({ context }) => {
  return {
    issueKey: context.extension.issue.key,
    accountId: context.accountId,
    lastNote: await kvs.get('spike:last-note'),
  };
});

resolver.define('runLockTest', async () => {
  return runLockTest();
});

export const handler = resolver.getDefinitions();
