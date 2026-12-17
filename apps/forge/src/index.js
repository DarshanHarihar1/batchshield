import Resolver from '@forge/resolver';
import { kvs } from '@forge/kvs';
import { createS7Form, inspectForms } from './forms.js';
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

resolver.define('s7Inspect', async () => inspectForms());

resolver.define('s7Create', async () => createS7Form());

export const handler = resolver.getDefinitions();
