import React, { useEffect, useState } from 'react';
import ForgeReconciler, {
  Button,
  Code,
  DynamicTable,
  Heading,
  SectionMessage,
  Stack,
  Text,
} from '@forge/react';
import { invoke, rovo } from '@forge/bridge';

const App = () => {
  const [info, setInfo] = useState(null);
  const [loadError, setLoadError] = useState('');
  const [rovoError, setRovoError] = useState('');
  const [rows, setRows] = useState(null);
  const [lockError, setLockError] = useState('');
  const [running, setRunning] = useState(false);
  const [s8, setS8] = useState(null);
  const [s8Error, setS8Error] = useState('');
  const [s8Running, setS8Running] = useState(false);

  useEffect(() => {
    let cancelled = false;
    invoke('getInfo')
      .then((result) => {
        if (!cancelled) setInfo(result);
      })
      .catch((error) => {
        if (!cancelled) setLoadError(error instanceof Error ? error.message : String(error));
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const openAgent = async () => {
    setRovoError('');
    try {
      // ponytail: rovo.isEnabled() returned false on a site where Rovo is on (Dec 17); call open() and surface real errors.
      await rovo.open({
        type: 'forge',
        agentKey: 'bs-agent',
        agentName: 'BatchShield',
        prompt: 'Post a test note on this request',
      });
    } catch (error) {
      setRovoError(error instanceof Error ? error.message : String(error));
    }
  };

  const runLock = async () => {
    setRunning(true);
    setLockError('');
    try {
      const result = await invoke('runLockTest');
      setRows(Array.isArray(result) ? result : []);
    } catch (error) {
      setLockError(error instanceof Error ? error.message : String(error));
    } finally {
      setRunning(false);
    }
  };

  const runS8 = async () => {
    setS8Running(true);
    setS8Error('');
    try {
      setS8(await invoke('s8Check'));
    } catch (error) {
      setS8Error(error instanceof Error ? error.message : String(error));
    } finally {
      setS8Running(false);
    }
  };

  const userSees = s8 && Array.isArray(s8.userSees) ? s8.userSees.length : 0;
  const appSees = s8 && Array.isArray(s8.appSees) ? s8.appSees.length : 0;

  const lastNote = !info?.lastNote
    ? 'none'
    : `${info.lastNote.commentId ?? JSON.stringify(info.lastNote)} at ${info.lastNote.at ?? ''}`.trim();

  return (
    <Stack space="space.200">
      <Heading as="h2">BatchShield</Heading>
      {loadError ? (
        <SectionMessage appearance="error" title="Could not load this request">
          <Text>{loadError}</Text>
        </SectionMessage>
      ) : null}
      <Text>Issue: {info ? info.issueKey : 'Loading...'}</Text>
      <Text>Last note: {info ? lastNote : 'Loading...'}</Text>
      <Button onClick={openAgent}>Open BatchShield agent</Button>
      {rovoError ? (
        <SectionMessage appearance="error" title="Rovo unavailable">
          <Text>{rovoError}</Text>
        </SectionMessage>
      ) : null}
      <Button isDisabled={running} onClick={runLock}>Run lock test (S9)</Button>
      <Button isDisabled={s8Running} onClick={runS8}>S8 check</Button>
      {s8Error ? (
        <SectionMessage appearance="error" title="S8 check failed">
          <Text>{s8Error}</Text>
        </SectionMessage>
      ) : null}
      {s8 ? <Code>{JSON.stringify(s8, null, 2)}</Code> : null}
      {s8 ? (
        <Text>{`Partial view: ${userSees} of ${appSees} linked investigation issues visible`}</Text>
      ) : null}
      {lockError ? (
        <SectionMessage appearance="error" title="Lock test failed">
          <Text>{lockError}</Text>
        </SectionMessage>
      ) : null}
      {rows ? (
        <DynamicTable
          label="Lock test results"
          head={{
            cells: [
              { key: 'step', content: 'Step' },
              { key: 'expected', content: 'Expected' },
              { key: 'actual', content: 'Actual' },
              { key: 'pass', content: 'Pass' },
            ],
          }}
          rows={rows.map((row, index) => ({
            key: `lock-${index}`,
            cells: [
              { key: 'step', content: String(row.step) },
              { key: 'expected', content: String(row.expected) },
              { key: 'actual', content: String(row.actual) },
              { key: 'pass', content: row.pass ? 'pass' : 'fail' },
            ],
          }))}
        />
      ) : null}
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
