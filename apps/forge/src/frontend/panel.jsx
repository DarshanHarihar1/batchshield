import React, { useEffect, useState } from 'react';
import ForgeReconciler, {
  Button,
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
      const enabled = await rovo.isEnabled();
      if (!enabled) {
        setRovoError('Rovo is not enabled on this site.');
        return;
      }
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
