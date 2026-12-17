import React, { useEffect, useState } from 'react';
import ForgeReconciler, {
  Button,
  Code,
  Heading,
  Inline,
  Label,
  Link,
  Lozenge,
  SectionMessage,
  Stack,
  Text,
  TextArea,
  Textfield,
  UserPicker,
} from '@forge/react';
import { invoke, rovo } from '@forge/bridge';

function readField(event) {
  if (typeof event === 'string') return event;
  const value = event && event.target ? event.target.value : '';
  return typeof value === 'string' ? value : '';
}

function accountIdFromPicker(user) {
  if (!user || typeof user !== 'object') return '';
  return typeof user.id === 'string' ? user.id : '';
}

function errorText(error) {
  return error instanceof Error ? error.message : String(error);
}

function provisionAppearance(status) {
  if (status === 'done') return 'success';
  if (status === 'failed') return 'removed';
  return 'inprogress';
}

function provisionLabel(status) {
  if (status === 'done') return 'Done';
  if (status === 'failed') return 'Failed';
  return 'Pending';
}

const App = () => {
  const [projectKey, setProjectKey] = useState('RMA');
  const [investigationProjectKey, setInvestigationProjectKey] = useState('BSI');
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [items, setItems] = useState([]);
  const [rovoNote, setRovoNote] = useState('Without Rovo the panel still works; the agent needs Rovo.');
  const [csv, setCsv] = useState('');
  const [importStatus, setImportStatus] = useState('');
  const [approverAccountId, setApproverAccountId] = useState('');
  const [ownerAccountId, setOwnerAccountId] = useState('');
  const [safetyReviewerAccountId, setSafetyReviewerAccountId] = useState('');
  const [sopTitle, setSopTitle] = useState('');
  const [revision, setRevision] = useState('');
  const [reviewDueAt, setReviewDueAt] = useState('');
  const [policyStatus, setPolicyStatus] = useState('');
  // Text fields and user pickers are uncontrolled (controlled UI Kit fields drop keystrokes); remount them when saved values load.
  const [policyLoads, setPolicyLoads] = useState(0);
  const [demoProgress, setDemoProgress] = useState('0 of 8 requests');
  const [demoStatus, setDemoStatus] = useState('Not started');
  const [investigationKey, setInvestigationKey] = useState('');
  const [safetyReviewKey, setSafetyReviewKey] = useState('');
  const [portalUrl, setPortalUrl] = useState('');
  const [portalState, setPortalState] = useState('idle');
  const [unresolved, setUnresolved] = useState([]);
  const [advanced, setAdvanced] = useState(null);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [provisionSteps, setProvisionSteps] = useState([]);
  const [provisionError, setProvisionError] = useState('');

  const loadPortal = async (key) => {
    setPortalState('loading');
    try {
      const result = await invoke('bsPortalRequest', { projectKey: key });
      const url = result && typeof result.url === 'string' ? result.url : '';
      setPortalUrl(url);
      setPortalState(url ? 'ready' : 'missing');
    } catch {
      setPortalUrl('');
      setPortalState('missing');
    }
  };

  const refreshLists = async (keys) => {
    const project = keys && keys.projectKey ? keys.projectKey : projectKey;
    const investigation = keys && keys.investigationProjectKey ? keys.investigationProjectKey : investigationProjectKey;
    const [ready, open] = await Promise.all([
      invoke('bsReadiness', { projectKey: project, investigationProjectKey: investigation }),
      invoke('bsUnresolved'),
    ]);
    const nextItems = ready && Array.isArray(ready.items) ? ready.items : [];
    setItems(nextItems);
    setUnresolved(open && Array.isArray(open) ? open : []);
    const policy = ready && ready.policy;
    if (policy) {
      setApproverAccountId(typeof policy.approverAccountId === 'string' ? policy.approverAccountId : '');
      setOwnerAccountId(typeof policy.investigationOwnerAccountId === 'string' ? policy.investigationOwnerAccountId : '');
      setSafetyReviewerAccountId(typeof policy.safetyReviewerAccountId === 'string' ? policy.safetyReviewerAccountId : '');
      setSopTitle(typeof policy.sopTitle === 'string' ? policy.sopTitle : '');
      setRevision(typeof policy.revision === 'string' ? policy.revision : '');
      setReviewDueAt(typeof policy.reviewDueAt === 'string' ? policy.reviewDueAt.slice(0, 10) : '');
      setPolicyLoads((count) => count + 1);
    }
  };

  useEffect(() => {
    let live = true;
    rovo.isEnabled()
      .then((enabled) => {
        if (!live) return;
        setRovoNote(enabled
          ? 'Rovo is enabled. Without Rovo the panel still works; the agent needs Rovo.'
          : 'Rovo is not enabled. Without Rovo the panel still works; the agent needs Rovo.');
      })
      .catch(() => {
        if (!live) return;
        setRovoNote('Rovo status is unknown. Without Rovo the panel still works; the agent needs Rovo.');
      });
    invoke('bsDemoState')
      .then((state) => {
        if (!live || !state) return;
        setDemoProgress(`${state.done} of 8 requests`);
        if (state.ready) {
          setDemoStatus('Demo ready');
          if (live) loadPortal(projectKey);
        } else if (state.done > 0) setDemoStatus('Demo run started. Start or resume demo run to finish it.');
      })
      .catch(() => {});
    refreshLists().catch((error) => {
      if (live) setStatus(errorText(error));
    });
    return () => {
      live = false;
    };
  }, []);

  const run = async (work) => {
    setBusy(true);
    try {
      await work();
    } catch (error) {
      setStatus(errorText(error));
    } finally {
      setBusy(false);
    }
  };

  const provision = () => run(async () => {
    setProvisionError('');
    let last = '';
    for (let i = 0; i < 40; i++) {
      let result;
      try {
        result = await invoke('bsProvision', { projectKey, investigationProjectKey });
      } catch (error) {
        setProvisionError(errorText(error));
        return;
      }
      const steps = result && Array.isArray(result.steps) ? result.steps : [];
      setProvisionSteps(steps);
      const failed = steps.find((step) => step && step.status === 'failed');
      if (failed) {
        setProvisionError(typeof failed.detail === 'string' ? failed.detail : 'Provision failed');
        await refreshLists();
        return;
      }
      if (result && result.done) {
        await refreshLists();
        return;
      }
      const stamp = steps.map((step) => `${step && step.id}:${step && step.status}:${step && step.detail}`).join('|');
      if (stamp === last) {
        setProvisionError('Provision made no progress. Run Provision again.');
        return;
      }
      last = stamp;
    }
    setProvisionError('Provision is still in progress. Run Provision again.');
  });

  const configure = () => run(async () => {
    setStatus('Configuring…');
    const result = await invoke('bsConfigure', { projectKey, investigationProjectKey });
    const missing = result && Array.isArray(result.missingFields) ? result.missingFields : [];
    const filterName = result && result.filter && result.filter.name ? result.filter.name : '';
    const filterError = result && typeof result.filterError === 'string' ? result.filterError : '';
    const parts = ['Configured'];
    if (missing.length > 0) parts.push(`BS fields not found: ${missing.join(', ')}`);
    if (filterName) parts.push(`Saved filter ${filterName}`);
    if (filterError) parts.push(`Saved filter failed: ${filterError}`);
    setStatus(parts.join('. '));
    await refreshLists();
  });

  const createForm = () => run(async () => {
    setStatus('Creating intake form…');
    const result = await invoke('bsProvisionIntake', { projectKey });
    const name = result && result.requestType && result.requestType.name ? result.requestType.name : '';
    setStatus(result && result.ok === false
      ? `Intake form was not created. ${result.reason || ''}`.trim()
      : `Intake form ready${name ? ` on ${name}` : ''}`);
    await refreshLists();
  });

  const importCsv = () => run(async () => {
    setImportStatus('Importing lots…');
    const result = await invoke('bsImportLots', { csv });
    if (result && result.ok) setImportStatus(`Imported ${result.count} lots`);
    else {
      const errors = result && Array.isArray(result.errors) ? result.errors : ['Import failed'];
      setImportStatus(errors.join(' '));
    }
    await refreshLists();
  });

  const save = () => run(async () => {
    setPolicyStatus('Saving policy…');
    const result = await invoke('bsSavePolicy', {
      approverAccountId,
      investigationOwnerAccountId: ownerAccountId,
      safetyReviewerAccountId,
      sopTitle,
      revision,
      reviewDueAt,
    });
    if (result && result.ok) setPolicyStatus('Policy saved');
    else {
      const errors = result && Array.isArray(result.errors) ? result.errors : ['Policy was not saved'];
      setPolicyStatus(errors.join(' '));
    }
    await refreshLists();
  });

  const startDemo = () => run(async () => {
    setDemoStatus('Starting demo run');
    setInvestigationKey('');
    setSafetyReviewKey('');
    setPortalUrl('');
    setPortalState('idle');
    let last = '';
    for (let i = 0; i < 40; i++) {
      let result;
      try {
        result = await invoke('bsDemoRun', { projectKey });
      } catch (error) {
        setDemoStatus(`Demo run stopped: ${errorText(error)}`);
        return;
      }
      const done = result && typeof result.done === 'number' ? result.done : 0;
      const total = result && typeof result.total === 'number' ? result.total : 8;
      const step = result && typeof result.step === 'string' ? result.step : '';
      setDemoProgress(`${done} of ${total} requests`);
      if (result && result.error) {
        setDemoStatus(String(result.error));
        return;
      }
      if (result && result.ready) {
        setDemoStatus('Demo ready');
        setInvestigationKey(typeof result.investigationKey === 'string' ? result.investigationKey : '');
        setSafetyReviewKey(typeof result.safetyReviewKey === 'string' ? result.safetyReviewKey : '');
        await refreshLists();
        await loadPortal(projectKey);
        return;
      }
      const confirmed = result && typeof result.confirmed === 'number' ? result.confirmed : 0;
      const stamp = `${step}:${done}:${confirmed}`;
      if (stamp === last) {
        setDemoStatus('Demo run made no progress. Start or resume demo run again.');
        return;
      }
      last = stamp;
      setDemoStatus(`Demo run in progress. Step ${step}.`);
    }
    setDemoStatus('Demo run is still in progress. Start or resume demo run again.');
  });

  const cleanDemo = () => run(async () => {
    let cleaned = false;
    for (let i = 0; i < 40; i++) {
      let result;
      try {
        result = await invoke('bsDemoCleanup');
      } catch (error) {
        setDemoStatus(`Cleanup stopped: ${errorText(error)}`);
        return;
      }
      if (result && result.already) {
        setDemoStatus(cleaned ? 'Demo run cleaned up' : 'Demo run was already cleaned up');
        setDemoProgress('0 of 8 requests');
        setInvestigationKey('');
        setSafetyReviewKey('');
        setPortalUrl('');
        setPortalState('idle');
        await refreshLists();
        return;
      }
      cleaned = true;
      setDemoStatus('Cleaning up demo run');
    }
    setDemoStatus('Cleanup is still in progress. Clean up demo run again.');
  });

  const reingest = () => run(async () => {
    setStatus('Re-ingesting…');
    const result = await invoke('bsReingest');
    setAdvanced(result);
    const total = result && typeof result.total === 'number' ? result.total : 0;
    setStatus(`Re-ingest finished. ${total} issues.`);
    await refreshLists();
  });

  const showState = () => run(async () => {
    setStatus('Loading state…');
    const result = await invoke('bsState');
    setAdvanced(result);
    setStatus('State loaded');
  });

  return (
    <Stack space="space.200">
      <Heading as="h1">BatchShield setup</Heading>
      {busy ? <Text>Working…</Text> : null}
      {status ? <Text>{status}</Text> : null}

      <Heading as="h2">Provision</Heading>
      <Label labelFor="bs-project-key">Project key</Label>
      <Textfield id="bs-project-key" defaultValue={projectKey} onChange={(event) => setProjectKey(readField(event))} />
      <Label labelFor="bs-inv-key">Investigation project key</Label>
      <Textfield id="bs-inv-key" defaultValue={investigationProjectKey} onChange={(event) => setInvestigationProjectKey(readField(event))} />
      <Button isDisabled={busy} onClick={provision}>Provision</Button>
      {provisionSteps.map((step) => (
        <Inline key={step.id} space="space.100" alignBlock="center">
          <Lozenge appearance={provisionAppearance(step.status)}>{provisionLabel(step.status)}</Lozenge>
          <Text>{typeof step.detail === 'string' ? step.detail : ''}</Text>
        </Inline>
      ))}
      {provisionError ? (
        <SectionMessage appearance="error" title="Provision stopped">
          <Text>{provisionError}</Text>
        </SectionMessage>
      ) : null}

      <Heading as="h2">Readiness</Heading>
      <Button isDisabled={busy} onClick={() => run(async () => {
        setStatus('Checking readiness…');
        await refreshLists();
        setStatus('Readiness checked');
      })}
      >
        Check readiness
      </Button>
      <Text>{rovoNote}</Text>
      {items.map((item) => (
        <Stack key={item.id} space="space.050">
          <Inline space="space.100" alignBlock="center">
            <Lozenge appearance={item.ok ? 'success' : 'removed'}>{item.ok ? 'Ready' : 'Not ready'}</Lozenge>
            <Text>{`${item.ok ? 'Ready' : 'Not ready'}: ${item.label}`}</Text>
          </Inline>
          {!item.ok && item.fix ? <Text>{item.fix}</Text> : null}
          {item.note ? <Text>{item.note}</Text> : null}
          {item.link ? <Link href={item.link}>Open request type settings</Link> : null}
        </Stack>
      ))}

      <Heading as="h2">Demo</Heading>
      <Text>{demoProgress}</Text>
      <Text>{demoStatus}</Text>
      <Button isDisabled={busy} onClick={startDemo}>Start or resume demo run</Button>
      {demoStatus === 'Demo ready' ? (
        <Stack space="space.100">
          <Text>Demo ready</Text>
          {investigationKey ? (
            <Link href={`/browse/${investigationKey}`}>{`Demo investigation ${investigationKey}`}</Link>
          ) : null}
          {safetyReviewKey ? (
            <Link href={`/browse/${safetyReviewKey}`}>{`Safety assessment ${safetyReviewKey}`}</Link>
          ) : null}
          {portalUrl ? <Link href={portalUrl}>Open the RMA request form</Link> : null}
          {portalState === 'loading' ? <Text>Loading the portal form…</Text> : null}
          {portalState === 'missing' ? <Text>The portal form is not available yet.</Text> : null}
          <Text>Suggested request: a new serial in lot B26-09 (e.g. VH3-B2609-00431), fault E-RLY-07, installer certified yes.</Text>
          <Text>What should change: the lot count goes up by one and this request is not labelled Demo data.</Text>
        </Stack>
      ) : null}
      <Button isDisabled={busy} onClick={cleanDemo}>Clean up demo run</Button>

      <Heading as="h2">Lots and policy</Heading>
      <Text>The demo loads sample lots. Importing replaces them.</Text>
      <Label labelFor="bs-lots-csv">Lots CSV</Label>
      <TextArea id="bs-lots-csv" defaultValue={csv} onChange={(event) => setCsv(readField(event))} />
      <Button isDisabled={busy} onClick={importCsv}>Import</Button>
      {importStatus ? <Text>{importStatus}</Text> : null}
      <UserPicker
        key={`bs-approver-${policyLoads}`}
        label="Approver"
        name="bs-approver"
        placeholder="Select a person"
        {...(approverAccountId ? { defaultValue: approverAccountId } : {})}
        onChange={(user) => setApproverAccountId(accountIdFromPicker(user))}
      />
      <UserPicker
        key={`bs-owner-${policyLoads}`}
        label="Owner"
        name="bs-owner"
        placeholder="Select a person"
        {...(ownerAccountId ? { defaultValue: ownerAccountId } : {})}
        onChange={(user) => setOwnerAccountId(accountIdFromPicker(user))}
      />
      <UserPicker
        key={`bs-reviewer-${policyLoads}`}
        label="Safety reviewer"
        name="bs-reviewer"
        placeholder="Select a person"
        {...(safetyReviewerAccountId ? { defaultValue: safetyReviewerAccountId } : {})}
        onChange={(user) => setSafetyReviewerAccountId(accountIdFromPicker(user))}
      />
      <Label labelFor="bs-sop">SOP title</Label>
      <Textfield id="bs-sop" key={`bs-sop-${policyLoads}`} defaultValue={sopTitle} onChange={(event) => setSopTitle(readField(event))} />
      <Label labelFor="bs-revision">Revision</Label>
      <Textfield id="bs-revision" key={`bs-revision-${policyLoads}`} defaultValue={revision} onChange={(event) => setRevision(readField(event))} />
      <Label labelFor="bs-review-due">Review due date (YYYY-MM-DD)</Label>
      <Textfield id="bs-review-due" key={`bs-review-due-${policyLoads}`} defaultValue={reviewDueAt} onChange={(event) => setReviewDueAt(readField(event))} />
      <Button isDisabled={busy} onClick={save}>Save</Button>
      {policyStatus ? <Text>{policyStatus}</Text> : null}

      <Heading as="h2">Advanced</Heading>
      <Button isDisabled={busy} onClick={() => setShowAdvanced((open) => !open)}>
        {showAdvanced ? 'Hide advanced tools' : 'Show advanced tools'}
      </Button>
      {showAdvanced ? (
        <Stack space="space.100">
          <Button isDisabled={busy} onClick={configure}>Configure</Button>
          <Button isDisabled={busy} onClick={createForm}>Create intake form</Button>
          <Button isDisabled={busy} onClick={reingest}>Re-ingest all</Button>
          <Button isDisabled={busy} onClick={showState}>Show state</Button>
          {advanced !== null ? <Code>{JSON.stringify(advanced, null, 2) ?? ''}</Code> : null}
        </Stack>
      ) : null}

      <Heading as="h2">Use BatchShield from Claude, Cursor or Rovo Studio (MCP)</Heading>
      <Text>{'A site admin enables the tools once: Atlassian Administration → Apps → Sites → <site> → Connected apps → BatchShield → Details → Tools → Enable tools.'}</Text>
      <Text>https://mcp.atlassian.com/forge/0ddb0864-6b8a-4d2e-83fd-db7c52173824</Text>
      <Text>The panel works without it.</Text>

      <Heading as="h2">Unresolved requests</Heading>
      {unresolved.length === 0 ? <Text>No unresolved requests</Text> : unresolved.map((row) => (
        <Text key={row.key}>{`${row.key}: ${row.reason}`}</Text>
      ))}
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
