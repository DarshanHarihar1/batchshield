import React, { useEffect, useRef, useState } from 'react';
import ForgeReconciler, {
  Button,
  DynamicTable,
  ErrorMessage,
  Form,
  Heading,
  Inline,
  Label,
  Lozenge,
  Modal,
  ModalBody,
  ModalFooter,
  ModalTransition,
  SectionMessage,
  Select,
  Stack,
  Text,
  Textfield,
} from '@forge/react';
import { invoke, rovo } from '@forge/bridge';

const KEY_OPTIONS = [
  { label: 'Serial', value: 'SERIAL' },
  { label: 'Fault code', value: 'FAULT_CODE' },
  { label: 'Installer certified', value: 'INSTALLER_CERTIFIED' },
  { label: 'Physical damage', value: 'PHYSICAL_DAMAGE' },
  { label: 'Replacement shipped', value: 'REPLACEMENT_SHIPPED' },
];

const SOURCE_OPTIONS = [
  { label: 'Agent confirmed', value: 'AGENT_CONFIRMED' },
  { label: 'Tech inspection', value: 'TECH_INSPECTION' },
  { label: 'Device log', value: 'DEVICE_LOG' },
];

const YES_NO = [
  { label: 'Yes', value: 'yes' },
  { label: 'No', value: 'no' },
];

const REASON_TEXT = {
  SUPERSEDED: 'The plan changed after you opened it. Review the updated plan, then approve again.',
  STALE: 'The evidence changed after this plan was made. Review the updated plan, then approve again.',
  EXPIRED: 'This plan expired. Review the updated plan, then approve again.',
  ALREADY_APPROVED: 'This plan is already approved.',
  NOT_APPROVER: 'Only the policy approver can approve this plan.',
  PARTIAL_VIEW: "You can't see every ticket in this lot, so you can't approve.",
  BUSY: 'BatchShield is applying another change. Try again in a minute.',
  NO_PROPOSAL: 'There is no plan to approve.',
  NO_APPROVAL: 'Nothing has been approved yet.',
  NOT_VISIBLE: "You can't see every ticket in this lot.",
  NO_GUIDANCE: 'This unit has no routing guidance to record against.',
  NOT_ACTIVE: 'This unit is under review, so the outcome cannot be recorded.',
  BAD_OUTCOME: 'Choose repaired with kit, replacement required, or unresolved.',
  NO_INVESTIGATION: 'There is no open investigation for this request.',
};

function reasonText(reason) {
  return REASON_TEXT[reason] || String(reason || 'Something went wrong.');
}

const BOOLEAN_KEYS = new Set(['INSTALLER_CERTIFIED', 'PHYSICAL_DAMAGE', 'REPLACEMENT_SHIPPED']);

function readValue(event) {
  if (typeof event === 'string') return event;
  if (event && typeof event === 'object') {
    if (typeof event.value === 'string') return event.value;
    if (event.target && typeof event.target.value === 'string') return event.target.value;
  }
  return '';
}

function optionOf(options, value) {
  return options.find((option) => option.value === value) || null;
}

function money(cents) {
  const amount = Number(cents);
  if (!Number.isFinite(amount)) return '$0';
  const sign = amount < 0 ? '-' : '';
  const dollars = Math.abs(amount) / 100;
  const whole = Math.round(dollars);
  const text = Math.abs(dollars - whole) < 0.001
    ? whole.toLocaleString('en-US')
    : dollars.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return `${sign}$${text}`;
}

function outcomeText(kind) {
  if (kind === 'REPAIRED_WITH_KIT') return 'repaired with kit';
  if (kind === 'REPLACEMENT_REQUIRED') return 'replacement required';
  if (kind === 'UNRESOLVED') return 'unresolved';
  return '';
}

function guidanceText(value) {
  if (value === 'ACTIVE') return 'Active';
  if (value === 'UNDER_REVIEW') return 'Under review';
  if (value === 'WITHDRAWN') return 'Withdrawn';
  return '—';
}

// Codes like NEEDS_EVIDENCE read as words: "Needs evidence".
function words(code) {
  if (typeof code !== 'string' || !code) return '—';
  const text = code.toLowerCase().replace(/_/g, ' ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function when(iso) {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return String(iso);
  return date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

function times(value) {
  return typeof value === 'number' && Number.isFinite(value) ? `${value.toFixed(1)}×` : '—';
}

function appearance(state) {
  if (state === 'ELIGIBLE') return 'success';
  if (state === 'EXCLUDED') return 'removed';
  if (state === 'NEEDS_EVIDENCE') return 'inprogress';
  if (state === 'NOT_COVERED') return 'moved';
  return 'default';
}

function why(unit) {
  if (unit.exclusionLabel) return unit.exclusionLabel;
  if (Array.isArray(unit.reasonCodes) && unit.reasonCodes.length > 0) return unit.reasonCodes.map(words).join(', ');
  if (Array.isArray(unit.missingKeys) && unit.missingKeys.length > 0) return `Missing: ${unit.missingKeys.map(words).join(', ').toLowerCase()}`;
  return '—';
}

function evidenceLine(row) {
  const shown = typeof row.value === 'boolean' ? (row.value ? 'yes' : 'no') : row.value;
  const value = shown === undefined || shown === null ? '' : ` ${shown}`;
  const source = row.source ? ` · ${words(row.source)}` : '';
  return `${words(row.key)}: ${words(row.status).toLowerCase()}${value}${source}`;
}

function unitSummary(counts) {
  const parts = [
    `${counts.eligible} eligible`,
    `${counts.excluded} excluded`,
    `${counts.needsEvidence} needs evidence`,
  ];
  if (counts.notCovered > 0) parts.push(`${counts.notCovered} not covered`);
  return `${parts.join(' · ')} — ${counts.units} units · ${counts.requests} requests`;
}

function headline(signal) {
  return `${signal.n} units reported ${signal.countRuleKey} · ${signal.shippedUnits} shipped · ${times(signal.multiplier)} expected`;
}

function statusLine(view) {
  const remedy = view.plan && Array.isArray(view.plan.remedy) ? view.plan.remedy : [];
  const notes = remedy.filter((action) => action.kind === 'ROUTE_UNIT').length;
  const status = view.proposal && view.proposal.status === 'APPROVED_IN_PROGRESS'
    ? 'Approved · execution in progress'
    : view.proposal && view.proposal.status === 'PENDING'
      ? 'Awaiting approval'
      : 'No routing actions ready';
  return `${status} · ${notes} routing notes · Proposed estimate ${money(view.money.proposedCents)} · Applied estimate ${money(view.money.appliedCents)} · Under review estimate ${money(view.money.underReviewCents)} · Confirmed estimate ${money(view.money.confirmedCents)}`;
}

function assumption(pricing) {
  if (!pricing) return '';
  return `${money(pricing.replacementCents)} replacement incl. truck roll & re-install − ${money(pricing.kitCents)} kit + tech visit = ${money(pricing.perUnitCents)}/unit (estimates)`;
}

function visibilityWord(value) {
  return value === 'INTERNAL' ? 'Internal' : 'Restricted project';
}

const App = () => {
  const [view, setView] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [errorTitle, setErrorTitle] = useState("Couldn't refresh.");
  const [modal, setModal] = useState(null);
  const [keyName, setKeyName] = useState('INSTALLER_CERTIFIED');
  const [confirmed, setConfirmed] = useState('');
  const [source, setSource] = useState('AGENT_CONFIRMED');
  const [sourceRef, setSourceRef] = useState('');
  const [formError, setFormError] = useState('');
  const [rovoOn, setRovoOn] = useState(false);
  const saving = useRef(false);

  const refresh = async () => {
    setLoading(true);
    setError('');
    setErrorTitle("Couldn't refresh.");
    try {
      setView(await invoke('bsPanel'));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    refresh();
  }, []);

  useEffect(() => {
    let live = true;
    rovo.isEnabled()
      .then((enabled) => {
        if (live) setRovoOn(enabled === true);
      })
      .catch(() => {
        if (live) setRovoOn(false);
      });
    return () => {
      live = false;
    };
  }, []);

  const openConfirm = (unit) => {
    setKeyName('INSTALLER_CERTIFIED');
    setConfirmed('');
    setSource('AGENT_CONFIRMED');
    setSourceRef('');
    setFormError('');
    setModal({ issueId: unit.canonicalIssueId, serial: unit.serial });
  };

  const submit = async () => {
    if (saving.current || !modal) return;
    if (!keyName || !source || confirmed === '') {
      setFormError('Choose an evidence item, a value, and a source.');
      return;
    }
    saving.current = true;
    try {
      const value = BOOLEAN_KEYS.has(keyName) ? confirmed === 'yes' : confirmed.trim();
      const payload = { key: keyName, value, source, issueId: modal.issueId };
      if (sourceRef.trim()) payload.sourceRef = sourceRef.trim();
      const result = await invoke('bsConfirm', payload);
      if (!result || result.ok === false) {
        setFormError((result && result.error) || 'Confirmation failed');
        return;
      }
      setModal(null);
      await refresh();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : String(err));
    } finally {
      saving.current = false;
    }
  };

  const onApprove = async () => {
    if (!view || !view.proposal || !view.proposal.proposalId) return;
    setError('');
    try {
      const result = await invoke('bsApprove', { proposalId: view.proposal.proposalId });
      await refresh();
      if (result && result.ok === false) {
        setErrorTitle('Not approved.');
        setError(reasonText(result.reason));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const onOutcome = async (unit, outcome) => {
    if (saving.current) return;
    saving.current = true;
    setError('');
    try {
      const result = await invoke('bsRecordOutcome', { serial: unit.serial, outcome });
      await refresh();
      if (result && result.ok === false) {
        setErrorTitle("Couldn't record the outcome.");
        setError(reasonText(result.reason));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      saving.current = false;
    }
  };

  const askBatchShield = async () => {
    try {
      await rovo.open({
        type: 'forge',
        agentName: 'BatchShield',
        agentKey: 'bs-agent',
        prompt: 'Explain the units on this request',
      });
    } catch (err) {
      setErrorTitle("Couldn't open BatchShield.");
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const onContinue = async () => {
    if (!view || !view.investigationId) return;
    setError('');
    try {
      const result = await invoke('bsContinue', { investigationId: view.investigationId });
      await refresh();
      if (result && result.ok === false) {
        setErrorTitle("Couldn't continue.");
        setError(reasonText(result.reason));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const booleanKey = BOOLEAN_KEYS.has(keyName);
  const units = view && Array.isArray(view.units) ? view.units : [];

  return (
    <Stack space="space.200">
      <Inline space="space.100" alignBlock="center">
        <Heading as="h2">BatchShield</Heading>
        {view && view.demo ? <Text>Demo data</Text> : null}
      </Inline>
      {view && view.state === 'INVESTIGATION' ? (
        <Text>{`BatchShield · Last checked ${when(view.lastCheckedAt)}`}</Text>
      ) : (
        <Text>BatchShield</Text>
      )}
      <Button isDisabled={loading} onClick={refresh}>Refresh</Button>
      {rovoOn ? <Button onClick={askBatchShield}>Ask BatchShield</Button> : null}
      {loading && !view ? <Text>Checking lot signal…</Text> : null}
      {error ? (
        <SectionMessage appearance="error" title={errorTitle}>
          <Text>{error}</Text>
        </SectionMessage>
      ) : null}

      {view && view.partial ? (
        <Stack space="space.100">
          <SectionMessage appearance="warning">
            <Text>{`Partial view: ${view.visibleCount} of ${view.totalCount} tickets visible`}</Text>
            <Text>Approval is disabled in a partial view.</Text>
          </SectionMessage>
          <UnitTable units={units} onConfirm={null} />
        </Stack>
      ) : null}

      {view && view.state === 'NO_SIGNAL' ? (
        <Stack space="space.100">
          <Heading as="h3">Signal</Heading>
          <Text>No suspected lot signal yet</Text>
          {view.signal ? (
            <Text>{`${view.signal.n} reported · ${view.signal.shippedUnits} shipped · ${times(view.signal.multiplier)} expected · threshold 3 units and 3×`}</Text>
          ) : null}
          {view.unit ? <UnitTable units={[view.unit]} onConfirm={null} /> : <Text>No identified units yet</Text>}
        </Stack>
      ) : null}

      {view && view.state === 'INVESTIGATION' ? (
        <Stack space="space.200">
          <Text>{view.investigationKey === 'restricted' ? 'Investigation restricted' : view.investigationKey ? `Investigation ${view.investigationKey}` : 'Investigation not opened'}</Text>
          <Text>{view.safetyReviewKey === 'restricted' ? 'Safety review restricted' : view.safetyReviewKey ? `Safety review ${view.safetyReviewKey}` : 'Safety review not opened'}</Text>
          <Text>{`Policy ${view.policyTitle} ${view.policyRevision}`}</Text>

          <Heading as="h3">Signal</Heading>
          <Text>{headline(view.signal)}</Text>
          <Text>{`First report ${when(view.signal.firstReportAt)}`}</Text>
          <Text>{`Threshold crossed ${when(view.signal.thresholdCrossedAt)}`}</Text>
          <Text>{`All ${view.signal.n} units remain in safety scope.`}</Text>
          {view.siblings.map((item) => (
            <Text key={item.lotId}>{`Lot ${item.lotId}: ${item.n} of ${item.shipped} · ${times(item.multiplier)} · ${words(item.status).toLowerCase()}`}</Text>
          ))}
          <Text>Suspected signal, not a confirmed defect.</Text>

          <Heading as="h3">Units</Heading>
          <Text>{unitSummary(view.counts)}</Text>
          <UnitTable units={units} onConfirm={openConfirm} onOutcome={onOutcome} />
          {view.unresolvedCount > 0 ? (
            <Text>{`${view.unresolvedCount} ${view.unresolvedCount === 1 ? 'request needs' : 'requests need'} identification: ${(view.unresolvedKeys || []).join(', ')}. Not counted until the serial on the request is corrected.`}</Text>
          ) : null}

          <Heading as="h3">Repair-routing plan</Heading>
          {view.changes ? (
            <Stack space="space.050">
              <Heading as="h4">Changed since the last plan</Heading>
              {view.changes.added.map((line, index) => (
                <Text key={`added-${index}`}>{`Added: ${line}`}</Text>
              ))}
              {view.changes.removed.map((line, index) => (
                <Text key={`removed-${index}`}>{`Removed: ${line}`}</Text>
              ))}
              <Text>{`Estimate change ${money(view.changes.estimateDeltaCents)} (estimate)`}</Text>
            </Stack>
          ) : null}
          {view.busy ? <Text>This investigation is busy. Refresh in a moment.</Text> : null}
          <Text>{statusLine(view)}</Text>
          {view.reconcile > 0 ? (
            <Text>{`${view.reconcile} ${view.reconcile === 1 ? 'action needs' : 'actions need'} a check. Continue looks in Jira before writing anything.`}</Text>
          ) : null}
          <Text>{assumption(view.pricing)}</Text>
          {view.underReview.map((unit) => (
            <SectionMessage key={unit.unitId} appearance="warning" title={`Guidance under review — ${unit.serial}`}>
              <Text>{Array.isArray(unit.reasonCodes) ? unit.reasonCodes.map(words).join(', ') : ''}</Text>
            </SectionMessage>
          ))}
          {view.plan.remedy.map((action) => (
            <Stack key={action.actionId} space="space.050">
              <Text>{`${words(action.kind)} · ${action.serial || '—'} · ${action.targetTicketKey || '—'} · ${visibilityWord(action.visibility)}`}</Text>
              <Text>{action.body}</Text>
            </Stack>
          ))}
          {view.canApprove ? (
            <Button onClick={onApprove}>{`Approve ${view.plan.remedy.length} actions`}</Button>
          ) : null}
          {view.canContinue ? <Button onClick={onContinue}>Continue</Button> : null}
          {!view.canApprove && !view.canContinue && view.plan.remedy.length > 0 ? (
            <Text>Only the policy approver can approve this plan.</Text>
          ) : null}
          {!view.canApprove && !view.canContinue && view.plan.remedy.length === 0 ? (
            <Text>No routing actions ready.</Text>
          ) : null}
        </Stack>
      ) : null}

      <ModalTransition>
        {modal ? (
          <Modal onClose={() => setModal(null)} title={`Confirm / correct ${modal.serial}`}>
            <Form onSubmit={submit}>
              <ModalBody>
                <Stack space="space.100">
                  <Label labelFor="bs-evidence-key">Evidence item</Label>
                  <Select
                    id="bs-evidence-key"
                    options={KEY_OPTIONS}
                    value={optionOf(KEY_OPTIONS, keyName)}
                    onChange={(next) => {
                      setKeyName(readValue(next));
                      setConfirmed('');
                      setFormError('');
                    }}
                  />
                  <Label labelFor="bs-evidence-value">Confirmed value</Label>
                  {booleanKey ? (
                    <Select
                      id="bs-evidence-value"
                      options={YES_NO}
                      value={optionOf(YES_NO, confirmed)}
                      onChange={(next) => {
                        setConfirmed(readValue(next));
                        setFormError('');
                      }}
                    />
                  ) : (
                    <Textfield id="bs-evidence-value" key={keyName} onChange={(event) => {
                      setConfirmed(readValue(event));
                      setFormError('');
                    }} />
                  )}
                  <Label labelFor="bs-evidence-source">Verification source</Label>
                  <Select
                    id="bs-evidence-source"
                    options={SOURCE_OPTIONS}
                    value={optionOf(SOURCE_OPTIONS, source)}
                    onChange={(next) => setSource(readValue(next))}
                  />
                  <Label labelFor="bs-evidence-ref">Source reference</Label>
                  <Textfield id="bs-evidence-ref" onChange={(event) => setSourceRef(readValue(event))} />
                  {formError ? <ErrorMessage>{formError}</ErrorMessage> : null}
                </Stack>
              </ModalBody>
              <ModalFooter>
                <Button onClick={submit}>Save confirmation</Button>
              </ModalFooter>
            </Form>
          </Modal>
        ) : null}
      </ModalTransition>
    </Stack>
  );
};

function UnitTable({ units, onConfirm, onOutcome }) {
  const head = [
    { key: 'serial', content: 'Serial' },
    { key: 'state', content: 'State' },
    { key: 'why', content: 'Why' },
    { key: 'guidance', content: 'Guidance' },
    { key: 'confirm', content: 'Confirm / correct' },
  ];
  if (onOutcome) head.push({ key: 'outcome', content: 'Outcome' });
  return (
    <DynamicTable
      label="Units"
      head={{ cells: head }}
      rows={units.map((unit) => {
        const cells = [
          {
            key: 'serial',
            content: (
              <Stack space="space.050">
                <Text>{unit.serial}</Text>
                {Array.isArray(unit.evidence) ? unit.evidence.map((row) => (
                  <Text key={row.key}>{evidenceLine(row)}</Text>
                )) : null}
              </Stack>
            ),
          },
          { key: 'state', content: <Lozenge appearance={appearance(unit.state)}>{words(unit.state)}</Lozenge> },
          { key: 'why', content: why(unit) },
          { key: 'guidance', content: guidanceText(unit.guidance) },
          {
            key: 'confirm',
            content: onConfirm ? <Button onClick={() => onConfirm(unit)}>{`Confirm ${unit.serial}`}</Button> : '—',
          },
        ];
        if (onOutcome) cells.push({ key: 'outcome', content: <OutcomeCell unit={unit} onOutcome={onOutcome} /> });
        return { key: unit.serial, cells };
      })}
    />
  );
}

function OutcomeCell({ unit, onOutcome }) {
  const label = unit.outcome ? `Outcome: ${outcomeText(unit.outcome)}` : '';
  if (!unit.canRecordOutcome) return label ? <Text>{label}</Text> : <Text>—</Text>;
  return (
    <Stack space="space.050">
      {label ? <Text>{label}</Text> : null}
      <Button onClick={() => onOutcome(unit, 'REPAIRED_WITH_KIT')}>Repaired with kit</Button>
      <Button onClick={() => onOutcome(unit, 'REPLACEMENT_REQUIRED')}>Replacement required</Button>
      <Button onClick={() => onOutcome(unit, 'UNRESOLVED')}>Unresolved</Button>
    </Stack>
  );
}

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
