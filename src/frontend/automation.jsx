import React, { useEffect, useState } from 'react';
import { events, view } from '@forge/bridge';
import ForgeReconciler, {
  ErrorMessage,
  Form,
  HelperMessage,
  Label,
  Stack,
  Text,
  Textfield,
  useProductContext,
} from '@forge/react';

const SMART_KEY = '{{issue.key}}';

function readField(event) {
  if (typeof event === 'string') return event;
  const value = event && event.target ? event.target.value : '';
  return typeof value === 'string' ? value : '';
}

function savedIssueKey(context) {
  const inputs = context && context.extension && context.extension.data && context.extension.data.inputs;
  const value = inputs && typeof inputs.issueKey === 'string' ? inputs.issueKey.trim() : '';
  return value || SMART_KEY;
}

function platformError(context) {
  const invalid = context && context.extension && context.extension.errors && context.extension.errors.invalidInputs;
  const issue = invalid && invalid.issueKey;
  const message = issue && typeof issue.message === 'string' ? issue.message.trim() : '';
  if (!message) return '';
  return 'Enter a request key.';
}

const IssueKeyForm = ({ context, isValidating }) => {
  const initial = savedIssueKey(context);
  const [issueKey, setIssueKey] = useState(initial);
  const [error, setError] = useState(platformError(context));

  useEffect(() => {
    view.submit({ issueKey: initial }).catch(() => {});
  }, [initial]);

  const publish = (value) => {
    setIssueKey(value);
    setError(value.trim() ? '' : 'Enter a request key.');
    view.submit({ issueKey: value }).catch(() => {});
  };

  return (
    <Form onSubmit={() => publish(issueKey)}>
      <Stack space="space.100">
        <Label labelFor="bs-automation-issue-key">Request key</Label>
        <Textfield
          id="bs-automation-issue-key"
          name="issueKey"
          key={`issue-key-${initial}`}
          defaultValue={initial}
          isDisabled={isValidating}
          isRequired
          isInvalid={!!error}
          onChange={(event) => publish(readField(event))}
        />
        <HelperMessage>{`Use ${SMART_KEY} so the rule reads the request that started it.`}</HelperMessage>
        {error ? <ErrorMessage>{error}</ErrorMessage> : null}
      </Stack>
    </Form>
  );
};

const App = () => {
  const context = useProductContext();
  const [isValidating, setIsValidating] = useState(false);

  useEffect(() => {
    const subscription = events.on('AUTOMATION_ACTION_VALIDATE_RULE_EVENT', (payload) => {
      setIsValidating(!!(payload && payload.isValidating));
    });
    return () => {
      subscription.then((sub) => sub.unsubscribe());
    };
  }, []);

  if (!context) return <Text>Loading...</Text>;
  return <IssueKeyForm context={context} isValidating={isValidating} />;
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
