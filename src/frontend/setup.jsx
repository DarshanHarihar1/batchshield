import React, { useEffect, useRef, useState } from 'react';
import ForgeReconciler, {
  Box,
  Button,
  Code,
  DatePicker,
  Heading,
  HelperMessage,
  Inline,
  Label,
  Link,
  Lozenge,
  Modal,
  ModalBody,
  ModalFooter,
  ModalHeader,
  ModalTitle,
  ModalTransition,
  SectionMessage,
  Spinner,
  Stack,
  Text,
  TextArea,
  Textfield,
  UserPicker,
  xcss,
} from '@forge/react';
import { invoke, rovo } from '@forge/bridge';

const card = xcss({
  backgroundColor: 'elevation.surface.raised',
  padding: 'space.200',
  borderColor: 'color.border',
  borderWidth: 'border.width',
  borderStyle: 'solid',
  borderRadius: 'radius.medium',
});

function readField(event) {
  if (typeof event === 'string') return event;
  const value = event && event.target ? event.target.value : '';
  return typeof value === 'string' ? value : '';
}

function accountIdFromPicker(user) {
  if (!user || typeof user !== 'object') return '';
  return typeof user.id === 'string' ? user.id : '';
}

function cleanMessage(error) {
  const text = error instanceof Error ? error.message : String(error ?? '');
  const value = text.trim();
  if (!value || value === 'undefined' || value === 'null') return 'Something went wrong. Try again.';
  return value;
}

function policyMessage(errors) {
  return errors.map((line) => String(line)
    .replaceAll('Approver account id', 'Approver')
    .replaceAll('Owner account id', 'Owner')
    .replaceAll('Safety reviewer account id', 'Safety reviewer'))
    .join(' ');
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

function stepDetail(step) {
  const detail = step && typeof step.detail === 'string' ? step.detail.trim() : '';
  if (!detail || detail === 'undefined' || detail === 'null') return '';
  if (detail.startsWith('{') || detail.startsWith('[')) return '';
  if (detail === 'no account id') return 'Sign in again, then start the demo run.';
  if (detail === 'Run Configure first') return 'Run Configure in Advanced, then start the demo run again.';
  return detail;
}

export function provisionSummary(steps, error, provisioned) {
  if (error) return { label: 'Failed', appearance: 'removed' };
  if (!steps.length) {
    return provisioned
      ? { label: 'Done', appearance: 'success' }
      : { label: 'Not started', appearance: 'default' };
  }
  if (steps.some((step) => step && step.status === 'failed')) return { label: 'Failed', appearance: 'removed' };
  if (steps.every((step) => step && step.status === 'done')) return { label: 'Done', appearance: 'success' };
  return { label: 'In progress', appearance: 'inprogress' };
}

function PrimaryButton({ children, ...props }) {
  return (
    <Stack alignInline="start">
      <Button {...props} appearance="primary">{children}</Button>
    </Stack>
  );
}

function readinessSummary(items, booting) {
  if (booting && items.length === 0) return { label: 'Checking', appearance: 'inprogress' };
  if (items.length === 0) return { label: 'Not checked', appearance: 'default' };
  if (items.every((item) => item.ok)) return { label: 'Ready', appearance: 'success' };
  return { label: 'Needs attention', appearance: 'moved' };
}

function demoSummary(demoStatus) {
  if (demoStatus === 'Demo ready') return { label: 'Ready', appearance: 'success' };
  if (demoStatus === 'Not started') return { label: 'Not started', appearance: 'default' };
  if (demoStatus.includes('cleaned')) return { label: 'Cleaned up', appearance: 'default' };
  if (
    demoStatus.startsWith('Demo run stopped')
    || demoStatus.startsWith('Cleanup stopped')
    || demoStatus.includes('no progress')
    || demoStatus.includes('was not')
  ) return { label: 'Stopped', appearance: 'removed' };
  return { label: 'In progress', appearance: 'inprogress' };
}

function lotsSummary(sopTitle, approverAccountId, policyStatus, importStatus) {
  if (importStatus && !importStatus.startsWith('Imported') && !importStatus.startsWith('Importing')) {
    return { label: 'Needs attention', appearance: 'moved' };
  }
  if (policyStatus && policyStatus !== 'Policy saved' && !policyStatus.startsWith('Saving')) {
    return { label: 'Needs attention', appearance: 'moved' };
  }
  if (policyStatus === 'Policy saved') return { label: 'Saved', appearance: 'success' };
  if (policyStatus.startsWith('Saving') || importStatus.startsWith('Importing')) {
    return { label: 'In progress', appearance: 'inprogress' };
  }
  if (sopTitle && approverAccountId) return { label: 'Ready', appearance: 'success' };
  return { label: 'Not set', appearance: 'default' };
}

function demoStepText(step) {
  if (step === 'lots') return 'Loading lots and the policy';
  if (step === 'rmaeu') return 'Preparing the second desk';
  if (step === 'create') return 'Creating requests';
  if (step === 'ingest') return 'Reading the requests';
  if (step === 'confirm') return 'Confirming evidence';
  if (step === 'recompute') return 'Checking the lot signal';
  if (step === 'ready') return 'Finishing the demo';
  return 'Working through the demo';
}

function demoTrouble(text) {
  return text.startsWith('Demo run stopped')
    || text.startsWith('Cleanup stopped')
    || text.includes('no progress')
    || text.includes('still in progress');
}

function statusAppearance(text) {
  if (/fail|not found|not created|was not|Couldn't|error/i.test(text)) return 'error';
  if (/Configured|Readiness checked|State loaded|Re-ingest finished|Intake form ready/.test(text)) return 'success';
  return 'information';
}

function demoError(text) {
  const clean = cleanMessage(text);
  if (clean === 'no account id') return 'Sign in again, then start the demo run.';
  if (clean === 'Run Configure first') return 'Run Configure in Advanced, then start the demo run again.';
  return clean;
}

function LoadingLine() {
  return (
    <Inline space="space.100" alignBlock="center">
      <Spinner size="small" label="Loading…" />
      <Text>Loading…</Text>
    </Inline>
  );
}

function Step({ number, title, summary, children }) {
  return (
    <Box xcss={card}>
      <Stack space="space.100">
        <Inline space="space.100" alignBlock="center" spread="space-between" shouldWrap>
          <Heading as="h3" size="small">{`${number}. ${title}`}</Heading>
          <Lozenge appearance={summary.appearance}>{summary.label}</Lozenge>
        </Inline>
        {children}
      </Stack>
    </Box>
  );
}

const App = () => {
  const [projectKey, setProjectKey] = useState('RMA');
  const [investigationProjectKey, setInvestigationProjectKey] = useState('BSI');
  const [busy, setBusy] = useState(false);
  const [booting, setBooting] = useState(true);
  const [status, setStatus] = useState('');
  const [items, setItems] = useState([]);
  const [rovoNote, setRovoNote] = useState('Rovo status is unknown. The panel works without it. The agent needs Rovo.');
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
  const [demoProgress, setDemoProgress] = useState('0 of 10 requests');
  const [demoStatus, setDemoStatus] = useState('Not started');
  const [investigationKey, setInvestigationKey] = useState('');
  const [safetyReviewKey, setSafetyReviewKey] = useState('');
  const [portalUrl, setPortalUrl] = useState('');
  const [portalState, setPortalState] = useState('idle');
  const [unresolved, setUnresolved] = useState([]);
  const [advanced, setAdvanced] = useState(null);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [showStateBody, setShowStateBody] = useState(false);
  const [confirmCleanup, setConfirmCleanup] = useState(false);
  const [provisionSteps, setProvisionSteps] = useState([]);
  const [provisionError, setProvisionError] = useState('');
  const [provisioned, setProvisioned] = useState(false);
  const busyRef = useRef(false);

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
    setProvisioned(ready && ready.provisioned === true);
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
          ? 'Rovo is enabled. The panel works without it. The agent needs Rovo.'
          : 'Rovo is not enabled. The panel works without it. The agent needs Rovo.');
      })
      .catch(() => {
        if (!live) return;
        setRovoNote('Rovo status is unknown. The panel works without it. The agent needs Rovo.');
      });
    invoke('bsDemoState')
      .then((state) => {
        if (!live || !state) return;
        const total = typeof state.total === 'number' ? state.total : 10;
        setDemoProgress(`${state.done} of ${total} requests`);
        if (state.ready) {
          setDemoStatus('Demo ready');
          if (live) loadPortal(projectKey);
        } else if (state.done > 0) setDemoStatus('Demo run started. Start or resume demo run to finish it.');
      })
      .catch(() => {});
    refreshLists()
      .catch((error) => {
        if (live) setStatus(cleanMessage(error));
      })
      .finally(() => {
        if (live) setBooting(false);
      });
    return () => {
      live = false;
    };
  }, []);

  const run = async (work) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    try {
      await work();
    } catch (error) {
      setStatus(cleanMessage(error));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const locked = busy || booting;

  const provision = () => run(async () => {
    setProvisionError('');
    let last = '';
    for (let i = 0; i < 40; i++) {
      let result;
      try {
        result = await invoke('bsProvision', { projectKey, investigationProjectKey });
      } catch (error) {
        setProvisionError(demoError(error));
        return;
      }
      const steps = result && Array.isArray(result.steps) ? result.steps : [];
      setProvisionSteps(steps);
      const failed = steps.find((step) => step && step.status === 'failed');
      if (failed) {
        setProvisionError(typeof failed.detail === 'string' ? demoError(failed.detail) : 'Provision failed');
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
    if (missing.length > 0) parts.push(`Fields not found: ${missing.join(', ')}`);
    if (filterName) parts.push(`Saved filter ${filterName}`);
    if (filterError) parts.push(`Saved filter failed: ${filterError}`);
    setStatus(parts.join('. '));
    await refreshLists();
  });

  const createForm = () => run(async () => {
    setStatus('Creating the intake form…');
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
      setImportStatus(errors.map((line) => cleanMessage(line)).join(' '));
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
      setPolicyStatus(policyMessage(errors));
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
        setDemoStatus(`Demo run stopped: ${demoError(error)}`);
        return;
      }
      const done = result && typeof result.done === 'number' ? result.done : 0;
      const total = result && typeof result.total === 'number' ? result.total : 10;
      const step = result && typeof result.step === 'string' ? result.step : '';
      setDemoProgress(`${done} of ${total} requests`);
      if (result && result.error) {
        setDemoStatus(demoError(result.error));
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
      setDemoStatus(`Demo run in progress. ${demoStepText(step)}.`);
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
        setDemoStatus(`Cleanup stopped: ${demoError(error)}`);
        return;
      }
      if (result && result.already) {
        setDemoStatus(cleaned ? 'Demo run cleaned up' : 'Demo run was already cleaned up');
        setDemoProgress('0 of 10 requests');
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
    setShowStateBody(false);
    const total = result && typeof result.total === 'number' ? result.total : 0;
    setStatus(`Re-ingest finished. ${total} issues.`);
    await refreshLists();
  });

  const showState = () => run(async () => {
    setStatus('Loading state…');
    const result = await invoke('bsState');
    setAdvanced(result);
    setShowStateBody(false);
    setStatus('State loaded. Open Show loaded state to read it.');
  });

  const provisionState = provisionSummary(provisionSteps, provisionError, provisioned);
  const readinessState = readinessSummary(items, booting);
  const demoState = demoSummary(demoStatus);
  const policyState = lotsSummary(sopTitle, approverAccountId, policyStatus, importStatus);
  const provisionDone = provisionSteps.length > 0
    && provisionSteps.every((step) => step && step.status === 'done')
    && !provisionError;
  const readinessReady = items.length > 0 && items.every((item) => item.ok);

  return (
    <Stack space="space.300">
      <Stack space="space.100">
        <Text>Work through the four steps. You can run each one again.</Text>
        {locked ? <LoadingLine /> : null}
        {status ? (
          <SectionMessage appearance={statusAppearance(status)}>
            <Text>{status}</Text>
          </SectionMessage>
        ) : null}
      </Stack>

      <Step number="1" title="Provision" summary={provisionState}>
        <Text>Creates the service project, the fields, the request type, and the investigation project.</Text>
        <Label labelFor="bs-project-key">Service project key</Label>
        <Textfield
          id="bs-project-key"
          defaultValue={projectKey}
          isDisabled={locked}
          onChange={(event) => setProjectKey(readField(event))}
        />
        <HelperMessage>Letters and numbers, such as RMA. Provision creates the project if it is missing.</HelperMessage>
        <Label labelFor="bs-inv-key">Investigation project key</Label>
        <Textfield
          id="bs-inv-key"
          defaultValue={investigationProjectKey}
          isDisabled={locked}
          onChange={(event) => setInvestigationProjectKey(readField(event))}
        />
        <HelperMessage>Where investigations and safety assessments are opened.</HelperMessage>
        <PrimaryButton isDisabled={locked} onClick={provision}>Provision</PrimaryButton>
        {provisionSteps.map((step) => (
          <Inline key={step.id} space="space.100" alignBlock="center" shouldWrap>
            <Lozenge appearance={provisionAppearance(step.status)}>{provisionLabel(step.status)}</Lozenge>
            <Text>{stepDetail(step)}</Text>
          </Inline>
        ))}
        {provisionDone ? <Text>Provision finished. Check readiness next.</Text> : null}
        {provisionError ? (
          <SectionMessage appearance="error" title="Provision stopped">
            <Text>{provisionError}</Text>
          </SectionMessage>
        ) : null}
      </Step>

      <Step number="2" title="Readiness" summary={readinessState}>
        <Text>Checks that the site can take requests and open investigations.</Text>
        <PrimaryButton isDisabled={locked} onClick={() => run(async () => {
          setStatus('Checking readiness…');
          await refreshLists();
          setStatus('Readiness checked');
        })}
        >
          Check readiness
        </PrimaryButton>
        <Text color="color.text.subtle">{rovoNote}</Text>
        {items.map((item) => (
          <Stack key={item.id} space="space.100">
            <Inline space="space.100" alignBlock="center" shouldWrap>
              <Lozenge appearance={item.ok ? 'success' : 'removed'}>{item.ok ? 'Ready' : 'Not ready'}</Lozenge>
              <Text>{item.label}</Text>
            </Inline>
            {!item.ok && item.fix ? <Text>{item.fix}</Text> : null}
            {item.note ? <Text color="color.text.subtle">{item.note}</Text> : null}
            {item.link ? <Link href={item.link}>Open request type settings</Link> : null}
          </Stack>
        ))}
        {items.length === 0 && !booting ? (
          <Text>No checks yet. Check readiness to see what is left.</Text>
        ) : null}
        {readinessReady ? <Text>Every check passed. Open a return request to see the panel.</Text> : null}
      </Step>

      <Step number="3" title="Demo" summary={demoState}>
        <Text>Loads sample lots and ten labelled requests, then stops so you can look.</Text>
        <Text>{demoProgress}</Text>
        {demoStatus === 'Not started' ? (
          <Text>No demo run yet. Start the demo to load sample lots, ten requests, and an investigation.</Text>
        ) : null}
        {demoStatus !== 'Not started' && demoStatus !== 'Demo ready' && !demoTrouble(demoStatus) ? (
          <Text>{demoStatus}</Text>
        ) : null}
        {demoTrouble(demoStatus) ? (
          <SectionMessage
            appearance={demoStatus.includes('still in progress') || demoStatus.includes('no progress') ? 'warning' : 'error'}
            title="Demo run"
          >
            <Text>{demoStatus}</Text>
          </SectionMessage>
        ) : null}
        {demoStatus === 'Demo ready' ? (
          <Stack space="space.100">
            <Text>Demo ready. Open the investigation, then try one request that is not part of the demo.</Text>
            <Text>To see a fix that did not hold, record the fix from serial VH3-B2609-00420 on a B26-09 request. Units from 00421 on then show as built after the fix and stay in the safety scope.</Text>
            {investigationKey ? (
              <Link href={`/browse/${investigationKey}`}>{`Open investigation ${investigationKey}`}</Link>
            ) : null}
            {safetyReviewKey ? (
              <Link href={`/browse/${safetyReviewKey}`}>{`Open safety assessment ${safetyReviewKey}`}</Link>
            ) : null}
            {portalUrl ? <Link href={portalUrl}>Open the RMA request form</Link> : null}
            {portalState === 'loading' ? <LoadingLine /> : null}
            {portalState === 'missing' ? <Text>The portal form is not available yet. Check readiness, then start the demo again.</Text> : null}
            <Text>Suggested request: a new serial in lot B26-09 (e.g. VH3-B2609-00431), fault E-RLY-07, installer certified yes.</Text>
            <Text>What should change: the lot count goes up by one and this request is not labelled Demo data.</Text>
          </Stack>
        ) : null}
        <Inline space="space.100" shouldWrap>
          <Button appearance="primary" isDisabled={locked} onClick={startDemo}>Start or resume demo run</Button>
          <Button appearance="subtle" isDisabled={locked} onClick={() => setConfirmCleanup(true)}>Clean up demo run</Button>
        </Inline>
      </Step>

      <Step number="4" title="Lots and policy" summary={policyState}>
        <Text>The demo loads sample lots. Importing replaces them.</Text>
        <Heading as="h4" size="xsmall">Lots</Heading>
        <Label labelFor="bs-lots-csv">Lots file</Label>
        <TextArea
          id="bs-lots-csv"
          defaultValue={csv}
          isDisabled={locked}
          minimumRows={4}
          placeholder="Paste the lot file"
          onChange={(event) => setCsv(readField(event))}
        />
        <HelperMessage>Paste the lot file. Importing replaces the lots that are loaded.</HelperMessage>
        <Stack alignInline="start">
          <Button appearance="default" isDisabled={locked} onClick={importCsv}>Import lots</Button>
        </Stack>
        {importStatus ? (
          <SectionMessage appearance={importStatus.startsWith('Imported') ? 'success' : importStatus.startsWith('Importing') ? 'information' : 'error'}>
            <Text>{importStatus}</Text>
          </SectionMessage>
        ) : null}
        <Heading as="h4" size="xsmall">Policy</Heading>
        <Text>Name the people who approve plans, own the investigation, and record the safety decision.</Text>
        <UserPicker
          key={`bs-approver-${policyLoads}`}
          label="Approver"
          name="bs-approver"
          description="The person who can approve a routing plan."
          placeholder="Select a person"
          {...(approverAccountId ? { defaultValue: approverAccountId } : {})}
          onChange={(user) => setApproverAccountId(accountIdFromPicker(user))}
        />
        <UserPicker
          key={`bs-owner-${policyLoads}`}
          label="Investigation owner"
          name="bs-owner"
          description="The person who owns the investigation."
          placeholder="Select a person"
          {...(ownerAccountId ? { defaultValue: ownerAccountId } : {})}
          onChange={(user) => setOwnerAccountId(accountIdFromPicker(user))}
        />
        <UserPicker
          key={`bs-reviewer-${policyLoads}`}
          label="Safety reviewer"
          name="bs-reviewer"
          description="The person who records the safety decision."
          placeholder="Select a person"
          {...(safetyReviewerAccountId ? { defaultValue: safetyReviewerAccountId } : {})}
          onChange={(user) => setSafetyReviewerAccountId(accountIdFromPicker(user))}
        />
        <Label labelFor="bs-sop">SOP title</Label>
        <Textfield
          id="bs-sop"
          key={`bs-sop-${policyLoads}`}
          defaultValue={sopTitle}
          isDisabled={locked}
          onChange={(event) => setSopTitle(readField(event))}
        />
        <Label labelFor="bs-revision">Revision</Label>
        <Textfield
          id="bs-revision"
          key={`bs-revision-${policyLoads}`}
          defaultValue={revision}
          isDisabled={locked}
          onChange={(event) => setRevision(readField(event))}
        />
        <HelperMessage>The revision name on the policy, such as 2.1.</HelperMessage>
        <Label labelFor="bs-review-due">Review due date</Label>
        <DatePicker
          id="bs-review-due"
          key={`bs-review-due-${policyLoads}`}
          placeholder="Choose a date"
          isDisabled={locked}
          {...(reviewDueAt ? { defaultValue: reviewDueAt } : {})}
          onChange={(value) => setReviewDueAt(typeof value === 'string' ? value : '')}
        />
        <HelperMessage>The date this policy should be reviewed.</HelperMessage>
        <PrimaryButton isDisabled={locked} onClick={save}>Save policy</PrimaryButton>
        {policyStatus ? (
          <SectionMessage appearance={policyStatus === 'Policy saved' ? 'success' : policyStatus.startsWith('Saving') ? 'information' : 'error'}>
            <Text>{policyStatus}</Text>
          </SectionMessage>
        ) : null}
      </Step>

      <Box xcss={card}>
        <Stack space="space.100">
          <Heading as="h3" size="small">Advanced</Heading>
          <Text>Configure, rebuild the intake form, or re-read every request. Show state stays collapsed.</Text>
          <Button appearance="subtle" isDisabled={locked} onClick={() => {
            setShowAdvanced((open) => !open);
            setShowStateBody(false);
          }}
          >
            {showAdvanced ? 'Hide advanced tools' : 'Show advanced tools'}
          </Button>
          {showAdvanced ? (
            <Stack space="space.100">
              <Button appearance="subtle" isDisabled={locked} onClick={configure}>Configure</Button>
              <Button appearance="subtle" isDisabled={locked} onClick={createForm}>Create intake form</Button>
              <Button appearance="subtle" isDisabled={locked} onClick={reingest}>Re-ingest all</Button>
              <Button appearance="subtle" isDisabled={locked} onClick={showState}>Show state</Button>
              {advanced !== null ? (
                <Stack space="space.100">
                  <Button appearance="subtle" onClick={() => setShowStateBody((open) => !open)}>
                    {showStateBody ? 'Hide loaded state' : 'Show loaded state'}
                  </Button>
                  {showStateBody ? <Code>{JSON.stringify(advanced, null, 2) ?? ''}</Code> : null}
                </Stack>
              ) : null}
            </Stack>
          ) : null}
        </Stack>
      </Box>

      <Box xcss={card}>
        <Stack space="space.100">
          <Heading as="h3" size="small">Use BatchShield from Claude, Cursor or Rovo Studio</Heading>
          <Text>{'A site admin enables the tools once: Atlassian Administration → Apps → Sites → <site> → Connected apps → BatchShield → Details → Tools → Enable tools.'}</Text>
          <Link href="https://mcp.atlassian.com/forge/0ddb0864-6b8a-4d2e-83fd-db7c52173824">https://mcp.atlassian.com/forge/0ddb0864-6b8a-4d2e-83fd-db7c52173824</Link>
          <Text>The panel works without it.</Text>
        </Stack>
      </Box>

      <Box xcss={card}>
        <Stack space="space.100">
          <Heading as="h3" size="small">Unresolved requests</Heading>
          {unresolved.length === 0 ? (
            <Text>No requests are waiting. A request shows up here when it has no serial, or when the lot cannot be matched.</Text>
          ) : unresolved.map((row) => (
            <Inline key={row.key} space="space.100" alignBlock="center" shouldWrap>
              <Link href={`/browse/${row.key}`}>{row.key}</Link>
              <Lozenge appearance={row.reason === 'Conflict' ? 'removed' : row.reason === 'Missing serial' ? 'inprogress' : 'default'}>
                {row.reason || 'Needs review'}
              </Lozenge>
            </Inline>
          ))}
        </Stack>
      </Box>

      <ModalTransition>
        {confirmCleanup ? (
          <Modal onClose={() => { if (!busyRef.current) setConfirmCleanup(false); }}>
            <ModalHeader>
              <ModalTitle appearance="danger">Clean up the demo run?</ModalTitle>
            </ModalHeader>
            <ModalBody>
              <Text>This deletes the requests, investigation, and safety assessment that this demo run created. Lots and the policy stay loaded.</Text>
            </ModalBody>
            <ModalFooter>
              <Button appearance="subtle" isDisabled={busy} onClick={() => setConfirmCleanup(false)}>Cancel</Button>
              <Button appearance="danger" isDisabled={busy} onClick={() => {
                if (busyRef.current) return;
                setConfirmCleanup(false);
                cleanDemo();
              }}
              >
                Clean up demo run
              </Button>
            </ModalFooter>
          </Modal>
        ) : null}
      </ModalTransition>
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
