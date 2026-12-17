import React, { useEffect, useRef, useState } from 'react';
import ForgeReconciler, {
  Button,
  DynamicTable,
  ErrorMessage,
  Form,
  Heading,
  Inline,
  Label,
  Link,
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

const ESTIMATES = [
  ['proposed', 'Proposed estimate', 'proposedCents'],
  ['applied', 'Applied estimate', 'appliedCents'],
  ['underReview', 'Under review estimate', 'underReviewCents'],
  ['realised', 'Realised estimate', 'confirmedCents'],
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
  BAD_OUTCOME: 'Choose repaired with kit, replacement required, no trouble found, or unresolved.',
  NOT_ALLOWED: 'You cannot change this.',
  BAD_STATUS: 'Choose one of the listed options.',
  BAD_NOTE: 'Keep the note under 500 characters.',
  NO_INVESTIGATION: 'There is no open investigation for this request.',
  BAD_KEY: 'Choose an evidence item.',
  BAD_SOURCE: 'Choose a verification source.',
  UNKNOWN_VALUE: 'That value is not one of the choices.',
  BAD_VALUE: 'Enter a confirmed value.',
  NO_CONFIG: 'BatchShield is not configured yet.',
  NOT_STORED: 'This request is not in BatchShield yet. Refresh and try again.',
  NOTHING_TO_ASK: 'Nothing needs to be asked of the customer. Nothing was posted.',
  UNCONFIRMED: 'Could not check for an earlier draft. Nothing was posted. Try again.',
  NO_UNIT: 'No unit on this request needs an evidence draft.',
  NO_ISSUE: 'Open a request first.',
};

function reasonText(reason) {
  return REASON_TEXT[reason] || 'Something went wrong. Try again.';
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
  if (kind === 'NO_TROUBLE_FOUND') return 'no trouble found';
  return '';
}

function guidanceText(value) {
  if (value === 'ACTIVE') return 'Active';
  if (value === 'UNDER_REVIEW') return 'Under review';
  if (value === 'WITHDRAWN') return 'Withdrawn';
  return '';
}

function guidanceAppearance(value) {
  if (value === 'ACTIVE') return 'success';
  if (value === 'UNDER_REVIEW') return 'inprogress';
  if (value === 'WITHDRAWN') return 'removed';
  return 'default';
}

function words(code) {
  if (typeof code !== 'string' || !code) return '';
  const text = code.toLowerCase().replace(/_/g, ' ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function when(iso) {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

function day(iso) {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString(undefined, { dateStyle: 'medium' });
}

function times(value) {
  return typeof value === 'number' && Number.isFinite(value) ? `${value.toFixed(1)}×` : '';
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
  if (Array.isArray(unit.missingKeys) && unit.missingKeys.length > 0) {
    return `Missing ${unit.missingKeys.map(words).join(', ').toLowerCase()}`;
  }
  return '';
}

function evidenceLine(row) {
  const shown = typeof row.value === 'boolean' ? (row.value ? 'yes' : 'no') : row.value;
  const value = shown === undefined || shown === null || shown === '' ? '' : ` ${shown}`;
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

function faultRule(key) {
  if (!key || key === 'ALL') return 'any fault';
  return key;
}

function signalLine(signal) {
  const multiple = times(signal.multiplier);
  const expected = multiple ? `${multiple} expected` : 'expected count not available';
  return `${signal.n} units reported ${faultRule(signal.countRuleKey)} · ${signal.shippedUnits} shipped · ${expected}`;
}

function signalLabel(status) {
  if (status === 'SUSPECTED') return 'Suspected';
  if (status === 'NORMAL') return 'Normal';
  if (status === 'INSUFFICIENT_DATA') return 'Not enough data';
  return words(status) || 'Unknown';
}

function signalAppearance(status) {
  if (status === 'SUSPECTED') return 'warning';
  if (status === 'NORMAL') return 'success';
  return 'default';
}

function containmentLabel(status) {
  if (status === 'QUARANTINE') return 'Quarantine';
  if (status === 'INSPECT_BEFORE_USE') return 'Inspect before use';
  if (status === 'CONTAINED') return 'Contained';
  return 'No hold';
}

function containmentAppearance(status) {
  if (status === 'QUARANTINE') return 'removed';
  if (status === 'INSPECT_BEFORE_USE') return 'inprogress';
  if (status === 'CONTAINED') return 'success';
  return 'default';
}

function safetyLabel(status) {
  if (status === 'NOT_SAFETY') return 'Not a safety issue';
  if (status === 'POSSIBLE_REPORTABLE') return 'Possible reportable hazard';
  return 'Not assessed';
}

function safetyAppearance(status) {
  if (status === 'NOT_SAFETY') return 'success';
  if (status === 'POSSIBLE_REPORTABLE') return 'warning';
  return 'default';
}

function newReportsLine(count) {
  const n = Number(count) || 0;
  return n === 1 ? '1 new report since the hold' : `${n} new reports since the hold`;
}

function recordedLine(record, daysAfter) {
  const date = when(record && record.setAt);
  const who = record && record.setByLabel ? `Set by the ${record.setByLabel}` : 'Set';
  const base = date ? `${who} on ${date}` : who;
  if (typeof daysAfter !== 'number') return `${base}.`;
  const word = daysAfter === 1 ? 'day' : 'days';
  return `${base}. ${daysAfter} ${word} after the first report.`;
}

function holdActive(containment) {
  if (!containment) return false;
  return containment.status === 'QUARANTINE'
    || containment.status === 'INSPECT_BEFORE_USE'
    || containment.status === 'CONTAINED';
}

function assumption(pricing) {
  if (!pricing) return '';
  return `${money(pricing.replacementCents)} replacement, including the truck roll and reinstall, minus ${money(pricing.kitCents)} for the kit and the technician visit, is ${money(pricing.perUnitCents)} a unit. These are estimates.`;
}

function lotSource(view) {
  const parts = [];
  if (view.supplier) parts.push(`Supplier ${view.supplier}`);
  if (view.componentLot) parts.push(`component lot ${view.componentLot}`);
  return parts.join(' · ');
}

function confirmKeyOf(unit) {
  if (unit && typeof unit.confirmKey === 'string' && unit.confirmKey) return unit.confirmKey;
  if (unit && Array.isArray(unit.missingKeys) && unit.missingKeys.length > 0) return unit.missingKeys[0];
  return 'INSTALLER_CERTIFIED';
}

function otherEstimates(view) {
  return ESTIMATES
    .filter(([key]) => key !== view.headlineEstimate)
    .map(([, label, field]) => ({ label, cents: view.money[field] }));
}

const App = () => {
  const [view, setView] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [errorTitle, setErrorTitle] = useState("Couldn't refresh.");
  const [modal, setModal] = useState(null);
  const [formToken, setFormToken] = useState(0);
  const [keyName, setKeyName] = useState('INSTALLER_CERTIFIED');
  const [confirmed, setConfirmed] = useState('');
  const [source, setSource] = useState('AGENT_CONFIRMED');
  const [sourceRef, setSourceRef] = useState('');
  const [formError, setFormError] = useState('');
  const [rovoOn, setRovoOn] = useState(false);
  const [showDetails, setShowDetails] = useState(false);
  const [holdNote, setHoldNote] = useState('');
  const [noteDirty, setNoteDirty] = useState(false);
  const [holdError, setHoldError] = useState('');
  const [holdPlain, setHoldPlain] = useState(false);
  const [safetyError, setSafetyError] = useState('');
  const [safetyPlain, setSafetyPlain] = useState(false);
  const [draftNotes, setDraftNotes] = useState({});
  const [noteToken, setNoteToken] = useState(0);
  const saving = useRef(false);

  const refresh = async () => {
    setLoading(true);
    setError('');
    setErrorTitle("Couldn't refresh.");
    setNoteDirty(false);
    setHoldNote('');
    setHoldError('');
    setHoldPlain(false);
    setSafetyError('');
    setSafetyPlain(false);
    setDraftNotes({});
    setNoteToken((token) => token + 1);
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
    setKeyName(confirmKeyOf(unit));
    setConfirmed('');
    setSource('AGENT_CONFIRMED');
    setSourceRef('');
    setFormError('');
    setFormToken((token) => token + 1);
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
        setFormError(reasonText(result && result.error));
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
    if (!view || !view.proposal || !view.proposal.proposalId || saving.current) return;
    saving.current = true;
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
    } finally {
      saving.current = false;
    }
  };

  const onContainment = async (status) => {
    if (!view || !view.containment || saving.current) return;
    saving.current = true;
    setHoldError('');
    setHoldPlain(false);
    const note = noteDirty ? holdNote : (view.containment.note || '');
    try {
      const result = await invoke('bsSetContainment', { status, note });
      await refresh();
      if (result && result.ok === false) {
        setHoldPlain(result.reason === 'NOT_ALLOWED');
        setHoldError(reasonText(result.reason));
      }
    } catch (err) {
      setHoldError(err instanceof Error ? err.message : String(err));
    } finally {
      saving.current = false;
    }
  };

  const onSafety = async (status) => {
    if (saving.current) return;
    saving.current = true;
    setSafetyError('');
    setSafetyPlain(false);
    try {
      const result = await invoke('bsSetSafety', { status });
      await refresh();
      if (result && result.ok === false) {
        setSafetyPlain(result.reason === 'NOT_ALLOWED');
        setSafetyError(reasonText(result.reason));
      }
    } catch (err) {
      setSafetyError(err instanceof Error ? err.message : String(err));
    } finally {
      saving.current = false;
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

  const onDraft = async (unit) => {
    if (saving.current) return;
    saving.current = true;
    setDraftNotes((prev) => ({ ...prev, [unit.serial]: '' }));
    try {
      const result = await invoke('bsDraftEvidence', { serial: unit.serial });
      const message = result && typeof result.message === 'string' && result.message
        ? result.message
        : reasonText(result && (result.reason || result.error));
      setDraftNotes((prev) => ({ ...prev, [unit.serial]: message }));
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setDraftNotes((prev) => ({ ...prev, [unit.serial]: message }));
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
    if (!view || !view.investigationId || saving.current) return;
    saving.current = true;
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
    } finally {
      saving.current = false;
    }
  };

  const booleanKey = BOOLEAN_KEYS.has(keyName);
  const units = view && Array.isArray(view.units) ? view.units : [];
  const checked = view && view.state === 'INVESTIGATION' ? when(view.lastCheckedAt) : '';

  return (
    <Stack space="space.200">
      <Inline space="space.100" alignBlock="center" shouldWrap>
        <Heading as="h2">BatchShield</Heading>
        {checked ? <Text>{`Last checked ${checked}`}</Text> : null}
        {view && view.demo ? <Lozenge appearance="information">Demo data</Lozenge> : null}
      </Inline>
      <Inline space="space.100" alignBlock="center" shouldWrap>
        <Button appearance="subtle" isDisabled={loading} onClick={refresh}>Refresh</Button>
        {rovoOn ? <Button appearance="rovo" onClick={askBatchShield}>Ask BatchShield</Button> : null}
      </Inline>
      {loading && !view ? <Text>Checking the lot signal…</Text> : null}
      {error ? (
        <SectionMessage appearance="error" title={errorTitle}>
          <Text>{error}</Text>
        </SectionMessage>
      ) : null}

      {view && view.partial ? (
        <Stack space="space.200">
          <SectionMessage appearance="warning" title="Partial view">
            <Text>{`${view.visibleCount} of ${view.totalCount} tickets are visible. Approval stays off until you can see every ticket in the lot.`}</Text>
          </SectionMessage>
          {lotSource(view) ? <Text>{lotSource(view)}</Text> : null}
          {view.containment ? (
            <ContainmentSection containment={view.containment} canEdit={false} partial />
          ) : null}
          {units.length > 0 ? (
            <UnitTable units={units} />
          ) : (
            <Text>No visible units yet. Units appear here when you can open their requests.</Text>
          )}
        </Stack>
      ) : null}

      {view && view.state === 'NO_SIGNAL' ? (
        <Stack space="space.200">
          <Stack space="space.100">
            <Heading as="h3">Signal</Heading>
            <Text>No suspected lot signal yet. BatchShield checks again when a request is added or on the hourly run.</Text>
            {view.signal ? (
              <Text>{`${view.signal.n} reported · ${view.signal.shippedUnits} shipped · ${times(view.signal.multiplier) || 'no rate yet'} · threshold 3 units and 3×`}</Text>
            ) : null}
          </Stack>
          <Stack space="space.100">
            <Heading as="h3">Units</Heading>
            {view.unit ? (
              <UnitTable units={[view.unit]} onDraft={onDraft} draftNotes={draftNotes} />
            ) : (
              <Text>No identified units yet. Add a serial on the request and BatchShield will match it to a lot.</Text>
            )}
          </Stack>
        </Stack>
      ) : null}

      {view && view.state === 'INVESTIGATION' ? (
        <Stack space="space.200">
          <Stack space="space.100">
            <IssueRef label="Investigation" issueKey={view.investigationKey} />
            <IssueRef label="Safety assessment" issueKey={view.safetyReviewKey} />
            <Inline space="space.100" alignBlock="center" shouldWrap>
              <Text>{view.policyTitle ? `Policy ${view.policyTitle}${view.policyRevision ? ` ${view.policyRevision}` : ''}` : 'No policy is loaded for this lot.'}</Text>
              {view.reviewDueAt && day(view.reviewDueAt) ? <Text>{`Review due ${day(view.reviewDueAt)}`}</Text> : null}
            </Inline>
            {view.policyOverdue ? (
              <SectionMessage appearance="warning" title="Policy review overdue">
                <Text>Eligible units now need a policy review.</Text>
              </SectionMessage>
            ) : null}
            {lotSource(view) ? <Text>{lotSource(view)}</Text> : null}
          </Stack>

          <ContainmentSection
            containment={view.containment}
            canEdit={view.containment && view.containment.canSet === true}
            noteKey={`${view.containment && view.containment.setAt ? view.containment.setAt : 'none'}-${noteToken}`}
            onNote={(value) => {
              setNoteDirty(true);
              setHoldNote(value);
            }}
            onSet={onContainment}
            error={holdError}
            plainError={holdPlain}
          />

          {view.safety ? (
            <SafetySection
              safety={view.safety}
              onSet={onSafety}
              error={safetyError}
              plainError={safetyPlain}
            />
          ) : null}

          <Stack space="space.100">
            <Heading as="h3">Signal</Heading>
            <Inline space="space.100" alignBlock="center" shouldWrap>
              <Lozenge appearance={signalAppearance(view.signal.status)}>{signalLabel(view.signal.status)}</Lozenge>
              <Text>{signalLine(view.signal)}</Text>
            </Inline>
            {view.signal.firstReportAt ? <Text>{`First report ${when(view.signal.firstReportAt)}`}</Text> : null}
            {view.signal.thresholdCrossedAt ? <Text>{`Threshold crossed ${when(view.signal.thresholdCrossedAt)}`}</Text> : null}
            <Text>{`All ${view.signal.n} units remain in the safety scope.`}</Text>
            {view.siblings.map((item) => (
              <Text key={item.lotId}>{`Lot ${item.lotId}: ${item.n} of ${item.shipped} · ${times(item.multiplier) || 'no rate'} · ${signalLabel(item.status)}`}</Text>
            ))}
            <Text>Suspected signal, not a confirmed defect.</Text>
          </Stack>

          <Stack space="space.100">
            <Heading as="h3">Units</Heading>
            <Text>{unitSummary(view.counts)}</Text>
            {units.length > 0 ? (
              <UnitTable
                units={units}
                onConfirm={openConfirm}
                onDraft={onDraft}
                onOutcome={onOutcome}
                draftNotes={draftNotes}
              />
            ) : (
              <Text>No identified units yet. Requests without a serial stay out of the count until the serial is added.</Text>
            )}
            {view.unresolvedCount > 0 ? (
              <Text>{`${view.unresolvedCount} ${view.unresolvedCount === 1 ? 'request needs' : 'requests need'} a serial before ${view.unresolvedCount === 1 ? 'it counts' : 'they count'}: ${(view.unresolvedKeys || []).join(', ')}.`}</Text>
            ) : null}
          </Stack>

          <PlanSection
            view={view}
            showDetails={showDetails}
            onToggleDetails={() => setShowDetails((open) => !open)}
            onApprove={onApprove}
            onContinue={onContinue}
          />
        </Stack>
      ) : null}

      <ModalTransition>
        {modal ? (
          <Modal onClose={() => setModal(null)} title={`Confirm evidence for ${modal.serial}`}>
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
                    <Textfield
                      id="bs-evidence-value"
                      key={`${formToken}-${keyName}`}
                      onChange={(event) => {
                        setConfirmed(readValue(event));
                        setFormError('');
                      }}
                    />
                  )}
                  <Label labelFor="bs-evidence-source">Verification source</Label>
                  <Select
                    id="bs-evidence-source"
                    options={SOURCE_OPTIONS}
                    value={optionOf(SOURCE_OPTIONS, source)}
                    onChange={(next) => setSource(readValue(next))}
                  />
                  <Label labelFor="bs-evidence-ref">Source reference</Label>
                  <Textfield
                    id="bs-evidence-ref"
                    key={`ref-${formToken}`}
                    onChange={(event) => setSourceRef(readValue(event))}
                  />
                  {formError ? <ErrorMessage>{formError}</ErrorMessage> : null}
                </Stack>
              </ModalBody>
              <ModalFooter>
                <Button appearance="primary" onClick={submit}>Save confirmation</Button>
              </ModalFooter>
            </Form>
          </Modal>
        ) : null}
      </ModalTransition>
    </Stack>
  );
};

function IssueRef({ label, issueKey }) {
  if (!issueKey) return <Text>{`${label} not opened yet.`}</Text>;
  if (issueKey === 'restricted') return <Text>{`${label} restricted`}</Text>;
  return <Link href={`/browse/${issueKey}`}>{`${label} ${issueKey}`}</Link>;
}

function ContainmentSection({ containment, canEdit, partial, noteKey, onNote, onSet, error, plainError }) {
  if (!containment) return null;
  return (
    <Stack space="space.100">
      <Heading as="h3">Containment</Heading>
      <Lozenge appearance={containmentAppearance(containment.status)}>{containmentLabel(containment.status)}</Lozenge>
      {containment.status === 'NONE' ? (
        <Text>No hold is set. Later requests from this lot stay on the normal route until someone sets a hold.</Text>
      ) : null}
      {containment.note ? <Text>{containment.note}</Text> : null}
      {containment.setAt ? <Text>{recordedLine(containment)}</Text> : null}
      {holdActive(containment) ? <Text>{newReportsLine(containment.newReports)}</Text> : null}
      {canEdit ? (
        <Stack space="space.100">
          <Label labelFor="bs-hold-note">Note</Label>
          <Textfield
            id="bs-hold-note"
            key={`note-${noteKey || 'none'}`}
            defaultValue={containment.note || ''}
            onChange={(event) => onNote(readValue(event))}
          />
          {error ? (plainError ? <Text>{error}</Text> : <ErrorMessage>{error}</ErrorMessage>) : null}
          <Inline space="space.100" alignBlock="center" shouldWrap>
            <Button isSelected={containment.status === 'NONE'} onClick={() => onSet('NONE')}>No hold</Button>
            <Button isSelected={containment.status === 'QUARANTINE'} onClick={() => onSet('QUARANTINE')}>Quarantine</Button>
            <Button isSelected={containment.status === 'INSPECT_BEFORE_USE'} onClick={() => onSet('INSPECT_BEFORE_USE')}>Inspect before use</Button>
            <Button isSelected={containment.status === 'CONTAINED'} onClick={() => onSet('CONTAINED')}>Contained</Button>
          </Inline>
        </Stack>
      ) : (
        <Text>
          {partial
            ? "You can't see every ticket in this lot, so the hold can't be changed here."
            : 'Only the approver, the investigation owner, or the safety reviewer can change the hold.'}
        </Text>
      )}
    </Stack>
  );
}

function SafetySection({ safety, onSet, error, plainError }) {
  return (
    <Stack space="space.100">
      <Heading as="h3">Safety assessment</Heading>
      <Lozenge appearance={safetyAppearance(safety.status)}>{safetyLabel(safety.status)}</Lozenge>
      <Text>Suspected signal, not a confirmed defect. This is not a filing.</Text>
      {safety.status === 'NOT_ASSESSED' && !safety.setAt ? (
        <Text>Not assessed yet. The safety reviewer records a decision here.</Text>
      ) : null}
      {safety.setAt ? <Text>{recordedLine(safety, safety.daysAfterFirstReport)}</Text> : null}
      {safety.canSet ? (
        <Inline space="space.100" alignBlock="center" shouldWrap>
          <Button isSelected={safety.status === 'NOT_ASSESSED'} onClick={() => onSet('NOT_ASSESSED')}>Not assessed</Button>
          <Button isSelected={safety.status === 'NOT_SAFETY'} onClick={() => onSet('NOT_SAFETY')}>Not a safety issue</Button>
          <Button isSelected={safety.status === 'POSSIBLE_REPORTABLE'} onClick={() => onSet('POSSIBLE_REPORTABLE')}>Possible reportable hazard</Button>
        </Inline>
      ) : (
        <Text>Only the safety reviewer can record this decision.</Text>
      )}
      {error ? (plainError ? <Text>{error}</Text> : <ErrorMessage>{error}</ErrorMessage>) : null}
    </Stack>
  );
}

function PlanSection({ view, showDetails, onToggleDetails, onApprove, onContinue }) {
  const actions = view.plan && Array.isArray(view.plan.remedy) ? view.plan.remedy : [];
  const primaryIsApprove = view.canApprove === true;
  return (
    <Stack space="space.100">
      <Heading as="h3">Repair-routing plan</Heading>
      {view.changes ? (
        <Stack space="space.100">
          <Heading as="h4">Changed since the last plan</Heading>
          {view.changes.added.map((line, index) => (
            <Text key={`added-${index}`}>{`Added: ${line}`}</Text>
          ))}
          {view.changes.removed.map((line, index) => (
            <Text key={`removed-${index}`}>{`Removed: ${line}`}</Text>
          ))}
          <Text>{`Estimate change ${money(view.changes.estimateDeltaCents)}`}</Text>
        </Stack>
      ) : null}
      {view.busy ? <Text>This investigation is busy. Refresh in a moment.</Text> : null}
      <Text>{view.headline}</Text>
      <Button appearance="subtle" onClick={onToggleDetails}>{showDetails ? 'Hide details' : 'Details'}</Button>
      {showDetails ? (
        <Stack space="space.100">
          {otherEstimates(view).map((row) => (
            <Text key={row.label}>{`${row.label} ${money(row.cents)}`}</Text>
          ))}
          {assumption(view.pricing) ? <Text>{assumption(view.pricing)}</Text> : null}
        </Stack>
      ) : null}
      {view.reconcile > 0 ? (
        <Text>{`${view.reconcile} ${view.reconcile === 1 ? 'action needs' : 'actions need'} a check. Continue looks in Jira before writing anything.`}</Text>
      ) : null}
      {view.underReview.map((unit) => (
        <SectionMessage key={unit.unitId} appearance="warning" title={`Guidance under review for ${unit.serial}`}>
          <Text>{Array.isArray(unit.reasonCodes) && unit.reasonCodes.length > 0 ? unit.reasonCodes.map(words).join(', ') : 'The evidence no longer matches the approved route.'}</Text>
        </SectionMessage>
      ))}
      {actions.length > 0 ? actions.map((action) => (
        <Text key={action.actionId}>{action.sentence}</Text>
      )) : (
        <Text>No routing actions are ready. When a unit is eligible, the note to approve shows up here.</Text>
      )}
      {view.canApprove ? (
        <Button appearance="primary" onClick={onApprove}>{`Approve ${actions.length} ${actions.length === 1 ? 'action' : 'actions'}`}</Button>
      ) : null}
      {view.canContinue ? (
        <Button appearance={primaryIsApprove ? 'default' : 'primary'} onClick={onContinue}>Continue</Button>
      ) : null}
      {!view.canApprove && !view.canContinue && actions.length > 0 ? (
        <Text>Only the policy approver can approve this plan.</Text>
      ) : null}
    </Stack>
  );
}

function UnitTable({ units, onConfirm, onDraft, onOutcome, draftNotes }) {
  const notes = draftNotes || {};
  const head = [
    { key: 'serial', content: 'Serial' },
    { key: 'state', content: 'State' },
    { key: 'why', content: 'Why' },
    { key: 'guidance', content: 'Guidance' },
    { key: 'confirm', content: 'Evidence' },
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
              <Stack space="space.100">
                <Text>{unit.serial}</Text>
                {Array.isArray(unit.evidence) ? unit.evidence.map((row) => (
                  <Text key={row.key}>{evidenceLine(row)}</Text>
                )) : null}
              </Stack>
            ),
          },
          { key: 'state', content: <Lozenge appearance={appearance(unit.state)}>{words(unit.state) || 'Unknown'}</Lozenge> },
          { key: 'why', content: why(unit) || '—' },
          {
            key: 'guidance',
            content: guidanceText(unit.guidance)
              ? <Lozenge appearance={guidanceAppearance(unit.guidance)}>{guidanceText(unit.guidance)}</Lozenge>
              : '—',
          },
          {
            key: 'confirm',
            content: (
              <Stack space="space.100">
                {onConfirm ? <Button onClick={() => onConfirm(unit)}>Confirm evidence</Button> : null}
                {onDraft && unit.state === 'NEEDS_EVIDENCE' ? (
                  <Button onClick={() => onDraft(unit)}>Draft evidence request</Button>
                ) : null}
                {notes[unit.serial] ? <Text>{notes[unit.serial]}</Text> : null}
                {!onConfirm && !(onDraft && unit.state === 'NEEDS_EVIDENCE') ? <Text>—</Text> : null}
              </Stack>
            ),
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
    <Stack space="space.100">
      {label ? <Text>{label}</Text> : <Text>Record what happened after the visit.</Text>}
      <Button onClick={() => onOutcome(unit, 'REPAIRED_WITH_KIT')}>Repaired with kit</Button>
      <Button onClick={() => onOutcome(unit, 'REPLACEMENT_REQUIRED')}>Replacement required</Button>
      <Button onClick={() => onOutcome(unit, 'NO_TROUBLE_FOUND')}>No trouble found</Button>
      <Button onClick={() => onOutcome(unit, 'UNRESOLVED')}>Unresolved</Button>
    </Stack>
  );
}

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
