import React, { useState } from 'react';
import ForgeReconciler, {
  Button,
  Code,
  Heading,
  Stack,
  Text,
} from '@forge/react';
import { invoke } from '@forge/bridge';

const App = () => {
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState(null);

  const run = async (name) => {
    setLoading(true);
    try {
      setResult(await invoke(name));
    } catch (error) {
      setResult({ error: error instanceof Error ? error.message : String(error) });
    } finally {
      setLoading(false);
    }
  };

  const pretty = result === null ? '' : (JSON.stringify(result, null, 2) ?? 'undefined');

  return (
    <Stack space="space.200">
      <Heading as="h1">BatchShield setup (spike)</Heading>
      <Button isDisabled={loading} onClick={() => run('s7Inspect')}>
        Inspect existing forms
      </Button>
      <Button isDisabled={loading} onClick={() => run('s7Create')}>
        Create S7 form
      </Button>
      {loading ? <Text>Loading...</Text> : null}
      {result !== null ? <Code>{pretty}</Code> : null}
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
