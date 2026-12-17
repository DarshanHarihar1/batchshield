import React, { useState } from 'react';
import ForgeReconciler, {
  Button,
  Code,
  Heading,
  Label,
  List,
  ListItem,
  Stack,
  Text,
  Textfield,
} from '@forge/react';
import { invoke } from '@forge/bridge';

const App = () => {
  const [projectKey, setProjectKey] = useState('RMA');
  const [investigationProjectKey, setInvestigationProjectKey] = useState('BSI');
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState(null);

  const run = async (name, payload) => {
    setLoading(true);
    try {
      setResult(await invoke(name, payload));
    } catch (error) {
      setResult({ error: error instanceof Error ? error.message : String(error) });
    } finally {
      setLoading(false);
    }
  };

  const readField = (event) => {
    if (typeof event === 'string') return event;
    const value = event && event.target ? event.target.value : '';
    return typeof value === 'string' ? value : '';
  };

  const missing = result && Array.isArray(result.missingFields) ? result.missingFields : [];
  const shown = result && result.config && Array.isArray(result.missingFields) ? result.config : result;
  const pretty = shown === null ? '' : (JSON.stringify(shown, null, 2) ?? 'undefined');

  return (
    <Stack space="space.200">
      <Heading as="h1">BatchShield setup</Heading>
      <Label labelFor="bs-project-key">Project key</Label>
      <Textfield id="bs-project-key" defaultValue="RMA" onChange={(event) => setProjectKey(readField(event))} />
      <Label labelFor="bs-inv-key">Investigation project key</Label>
      <Textfield id="bs-inv-key" defaultValue="BSI" onChange={(event) => setInvestigationProjectKey(readField(event))} />
      <Button isDisabled={loading} onClick={() => run('bsConfigure', { projectKey, investigationProjectKey })}>
        Configure
      </Button>
      <Button isDisabled={loading} onClick={() => run('bsProvisionIntake', { projectKey })}>
        Create intake form
      </Button>
      <Button isDisabled={loading} onClick={() => run('bsLoadDemoLots')}>
        Load demo lots & policy
      </Button>
      <Button isDisabled={loading} onClick={() => run('bsReingest')}>
        Re-ingest all
      </Button>
      <Button isDisabled={loading} onClick={() => run('bsState')}>
        Show state
      </Button>
      {loading ? <Text>Loading...</Text> : null}
      {missing.length > 0 ? (
        <Stack space="space.100">
          <Text>BS fields not found</Text>
          <List>
            {missing.map((name) => (
              <ListItem key={name}>{name}</ListItem>
            ))}
          </List>
        </Stack>
      ) : null}
      {result !== null ? <Code>{pretty}</Code> : null}
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
