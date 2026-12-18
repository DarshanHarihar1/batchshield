import React, { useEffect, useRef, useState } from 'react';
import ForgeReconciler, {
  Box,
  Button,
  Checkbox,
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
  Spinner,
  Stack,
  Text,
  Textfield,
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

const HOLD_OPTIONS = [
  { label: 'No hold', value: 'NONE' },
  { label: 'Quarantine', value: 'QUARANTINE' },
  { label: 'Inspect before use', value: 'INSPECT_BEFORE_USE' },
  { label: 'Contained', value: 'CONTAINED' },
];

const SAFETY_OPTIONS = [
  { label: 'Not assessed', value: 'NOT_ASSESSED' },
  { label: 'Not a safety issue', value: 'NOT_SAFETY' },
  { label: 'Possible reportable hazard', value: 'POSSIBLE_REPORTABLE' },
];

const OUTCOMES = [
  ['REPAIRED_WITH_KIT', 'Repaired with kit'],
  ['REPLACEMENT_REQUIRED', 'Replacement required'],
  ['NO_TROUBLE_FOUND', 'No trouble found'],
  ['UNRESOLVED', 'Unresolved'],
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
  BAD_RANGE: 'That range is not valid. Use a whole lot, or a from serial and a to serial in the same lot.',
  NO_INVESTIGATION: 'There is no open investigation for this request.',
  BAD_SERIAL: 'That serial is not in this lot.',
  BAD_DATE: 'Enter the date as YYYY-MM-DD.',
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

const REASON_PHRASE = {
  CONFLICT: 'Confirmed values disagree',
  EXCLUDED_BY_RULE: 'A policy exclusion applies',
  ALREADY_REPLACED: 'A replacement was already shipped',
  WRONG_COMPONENT: 'The component is not covered by the policy',
  FAULT_NOT_COVERED: 'The fault code is not covered by the policy',
  OUT_OF_WARRANTY: 'Out of warranty',
  POLICY_MISSING: 'No active policy',
  POLICY_RETIRED: 'The policy is retired',
  POLICY_REVIEW_DUE: 'The policy is past its review date',
  EVIDENCE_REQUIRED: 'Required evidence is missing or unconfirmed',
  ALL_EVIDENCE_CONFIRMED: 'All required evidence is confirmed',
  BUILT_AFTER_FIX: 'Built after the fix — the fix may not have worked',
};

const EVIDENCE_LABEL = {
  SERIAL: 'Serial number',
  FAULT_CODE: 'Fault code',
  INSTALLER_CERTIFIED: 'Installer certificate',
  PHYSICAL_DAMAGE: 'Physical damage check',
  REPLACEMENT_SHIPPED: 'Replacement already shipped check',
};

const BOOLEAN_KEYS = new Set(['INSTALLER_CERTIFIED', 'PHYSICAL_DAMAGE', 'REPLACEMENT_SHIPPED']);

const OUTCOME_OPTIONS = OUTCOMES.map(([value, label]) => ({ label, value }));

const GROUP_LIMIT = 8;

const rowCard = xcss({
  backgroundColor: 'elevation.surface.raised',
  padding: 'space.100',
  borderColor: 'color.border',
  borderWidth: 'border.width',
  borderStyle: 'solid',
  borderRadius: 'radius.medium',
});

function reasonText(reason) {
  return REASON_TEXT[reason] || 'Something went wrong. Try again.';
}

function readValue(event) {
  if (typeof event === 'string') return event;
  if (event && typeof event === 'object') {
    if (typeof event.value === 'string') return event.value;
    if (event.target && typeof event.target.value === 'string') return event.target.value;
  }
  return '';
}

function readChecked(event) {
  if (event && typeof event === 'object') {
    if (typeof event.checked === 'boolean') return event.checked;
    const target = event.target || event.currentTarget;
    if (target && typeof target.checked === 'boolean') return target.checked;
  }
  return false;
}

function rangeRows(containment) {
  const stored = containment && Array.isArray(containment.ranges) ? containment.ranges : [];
  if (stored.length === 0) {
    const first = containment && Array.isArray(containment.lotChoices) ? containment.lotChoices[0] : null;
    return [{ id: 1, lotId: first ? first.lotId : '', whole: true, from: '', to: '' }];
  }
  return stored.map((range, index) => ({
    id: index + 1,
    lotId: range.lotId || '',
    whole: !range.fromSerial && !range.toSerial,
    from: range.fromSerial || '',
    to: range.toSerial || '',
  }));
}

function rowToRange(row) {
  if (!row.lotId) return null;
  if (row.whole) return { lotId: row.lotId };
  const fromSerial = row.from.trim();
  const toSerial = row.to.trim();
  if (!fromSerial || !toSerial) return { lotId: row.lotId, fromSerial: fromSerial || '-', toSerial: toSerial || undefined };
  return { lotId: row.lotId, fromSerial, toSerial };
}

function optionOf(options, value) {
  return options.find((option) => option.value === value) || null;
}

function plainError(error) {
  const text = error instanceof Error ? error.message : String(error ?? '');
  if (!text || text === 'undefined' || text === 'null') return 'Something went wrong. Try again.';
  return text;
}

function cleanLine(line) {
  if (typeof line !== 'string') return '';
  const text = line.trim();
  if (!text || text === 'undefined' || text === 'null') return '';
  return text;
}

export function formatCount(value) {
  const amount = Number(value);
  if (!Number.isFinite(amount)) return '0';
  return amount.toLocaleString('en-US');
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

export function outcomeText(kind) {
  const match = OUTCOMES.find(([value]) => value === kind);
  return match ? match[1].toLowerCase() : humanEnum(kind);
}

export function guidanceText(value) {
  if (value === 'ACTIVE') return 'Active';
  if (value === 'UNDER_REVIEW') return 'Under review';
  if (value === 'WITHDRAWN') return 'Withdrawn';
  return humanEnum(value);
}

function guidanceAppearance(value) {
  if (value === 'ACTIVE') return 'success';
  if (value === 'UNDER_REVIEW') return 'inprogress';
  if (value === 'WITHDRAWN') return 'removed';
  return 'default';
}

function reasonPhrase(code) {
  if (REASON_PHRASE[code]) return REASON_PHRASE[code];
  if (typeof code !== 'string' || !code) return '';
  const text = code.toLowerCase().replace(/_/g, ' ');
  if (!text || text === 'undefined' || text === 'null') return '';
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

function formatTimes(value) {
  return typeof value === 'number' && Number.isFinite(value) ? `${value.toFixed(1)}×` : '';
}

const ENUM_CODE = /^[A-Z0-9]+(?:_[A-Z0-9]+)+$/;

export function humanEnum(code) {
  if (typeof code !== 'string' || !ENUM_CODE.test(code)) return '';
  const text = code.toLowerCase().replace(/_/g, ' ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export function signalAppearance(status) {
  if (status === 'SUSPECTED') return 'moved';
  if (status === 'NORMAL') return 'success';
  return 'default';
}

export function signalLabel(status) {
  if (status === 'SUSPECTED') return 'Suspected';
  if (status === 'NORMAL') return 'Normal';
  if (status === 'INSUFFICIENT_DATA') return 'Insufficient data';
  return humanEnum(status) || 'Unknown';
}

export function unitAppearance(state) {
  if (state === 'ELIGIBLE') return 'success';
  if (state === 'NEEDS_EVIDENCE') return 'inprogress';
  return 'default';
}

export function stateLabel(state) {
  if (state === 'ELIGIBLE') return 'Eligible';
  if (state === 'EXCLUDED') return 'Excluded';
  if (state === 'NOT_COVERED') return 'Not covered';
  if (state === 'NEEDS_EVIDENCE') return 'Needs evidence';
  return humanEnum(state) || 'Unknown';
}

export function evidenceAppearance(status) {
  if (status === 'CONFLICT') return 'removed';
  if (status === 'CONFIRMED') return 'success';
  if (status === 'UNCONFIRMED') return 'inprogress';
  return 'default';
}

function evidenceStatusLabel(status) {
  if (status === 'CONFIRMED') return 'Confirmed';
  if (status === 'UNCONFIRMED') return 'Unconfirmed';
  if (status === 'MISSING') return 'Missing';
  if (status === 'CONFLICT') return 'Conflict';
  return humanEnum(status) || 'Unknown';
}

function evidenceLabel(key) {
  return EVIDENCE_LABEL[key] || reasonPhrase(key);
}

function evidenceValue(row) {
  if (typeof row.value === 'boolean') return row.value ? 'Yes' : 'No';
  if (row.value === undefined || row.value === null || row.value === '') return '';
  const text = String(row.value).trim();
  if (!text || text === 'undefined' || text === 'null') return '';
  return humanEnum(text) || text;
}

function hasConflict(unit) {
  if (Array.isArray(unit.reasonCodes) && unit.reasonCodes.includes('CONFLICT')) return true;
  return Array.isArray(unit.evidence) && unit.evidence.some((row) => row.status === 'CONFLICT');
}

export function why(unit) {
  if (unit.exclusionLabel) return humanEnum(unit.exclusionLabel) || unit.exclusionLabel;
  if (Array.isArray(unit.reasonCodes) && unit.reasonCodes.length > 0) {
    const lines = unit.reasonCodes.map(reasonPhrase).filter(Boolean);
    if (lines.length > 0) return lines.join('. ');
  }
  if (Array.isArray(unit.missingKeys) && unit.missingKeys.length > 0) {
    const labels = unit.missingKeys.map((key) => evidenceLabel(key)).filter(Boolean);
    if (labels.length > 0) return `Missing ${labels.join(', ').toLowerCase()}`;
  }
  return '';
}

function unitSummary(counts) {
  const parts = [
    `${formatCount(counts.eligible)} eligible`,
    `${formatCount(counts.excluded)} excluded`,
    `${formatCount(counts.needsEvidence)} needs evidence`,
  ];
  if (counts.notCovered > 0) parts.push(`${formatCount(counts.notCovered)} not covered`);
  return `${parts.join(' · ')} — ${formatCount(counts.units)} units · ${formatCount(counts.requests)} requests`;
}

function faultRule(key) {
  if (!key || key === 'ALL') return 'any fault';
  return String(key).split('+').filter((part) => part && part !== 'undefined' && part !== 'null').map((part) => humanEnum(part) || part).join(', ');
}

function signalLine(signal) {
  const multiple = formatTimes(signal.multiplier);
  const expected = multiple ? `${multiple} expected` : 'No rate yet';
  const fault = signal.countRuleKey ? faultRule(signal.countRuleKey) : '';
  const reported = fault
    ? `${formatCount(signal.n)} units reported ${fault}`
    : `${formatCount(signal.n)} units reported`;
  return `${reported} · ${formatCount(signal.shippedUnits)} shipped · ${expected}`;
}

function baselineLine(signal) {
  if (!signal || typeof signal.expectedCount !== 'number' || !signal.windowDays) return '';
  const expected = signal.expectedCount < 10 ? (Math.round(signal.expectedCount * 10) / 10).toString() : formatCount(Math.round(signal.expectedCount));
  return `At this lot's normal failure rate, about ${expected} ${expected === '1' ? 'report was' : 'reports were'} expected in ${formatCount(signal.windowDays)} days.`;
}

function lotLine(view) {
  const signal = view && view.signal;
  if (!signal || !signal.lotId) return '';
  return signal.product ? `Lot ${signal.lotId} · ${signal.product}` : `Lot ${signal.lotId}`;
}

export function requestBrowsePath(issueKey) {
  return `/browse/${issueKey}`;
}

/** Label: value · confirmed|unconfirmed, or Label: missing. */
export function evidenceLine(row) {
  const label = evidenceLabel(row.key);
  if (!label) return '';
  const value = evidenceValue(row);
  const status = evidenceStatusLabel(row.status).toLowerCase();
  if (!status) return '';
  return value ? `${label}: ${value} · ${status}` : `${label}: ${status}`;
}

function groupUnits(units) {
  const attention = [];
  const eligible = [];
  const excluded = [];
  for (const unit of units) {
    if (Array.isArray(unit.reasonCodes) && unit.reasonCodes.includes('BUILT_AFTER_FIX')) attention.push(unit);
    else if (unit.state === 'NEEDS_EVIDENCE' || hasConflict(unit)) attention.push(unit);
    else if (unit.state === 'ELIGIBLE' || unit.guidance === 'ACTIVE') eligible.push(unit);
    else excluded.push(unit);
  }
  return [
    { id: 'attention', title: 'Needs attention', units: attention },
    { id: 'eligible', title: 'Eligible', units: eligible },
    { id: 'excluded', title: 'Excluded', units: excluded },
  ].filter((group) => group.units.length > 0);
}

export function containmentLabel(status) {
  if (status === 'QUARANTINE') return 'Quarantine';
  if (status === 'INSPECT_BEFORE_USE') return 'Inspect before use';
  if (status === 'CONTAINED') return 'Contained';
  return humanEnum(status) || 'No hold';
}

function containmentAppearance(status) {
  if (status === 'QUARANTINE') return 'removed';
  if (status === 'INSPECT_BEFORE_USE') return 'inprogress';
  if (status === 'CONTAINED') return 'success';
  return 'default';
}

export function safetyLabel(status) {
  if (status === 'NOT_SAFETY') return 'Not a safety issue';
  if (status === 'POSSIBLE_REPORTABLE') return 'Possible reportable hazard';
  return humanEnum(status) || 'Not assessed';
}

function safetyAppearance(status) {
  if (status === 'NOT_SAFETY') return 'success';
  if (status === 'POSSIBLE_REPORTABLE') return 'removed';
  return 'default';
}

function newReportsLine(count) {
  const n = Number(count) || 0;
  return n === 1 ? '1 new report since the hold' : `${formatCount(n)} new reports since the hold`;
}

function escapeReportsLine(count) {
  const n = Number(count);
  const amount = Number.isFinite(n) ? n : 0;
  return amount === 1
    ? '1 report from units built after the fix'
    : `${formatCount(amount)} reports from units built after the fix`;
}

function cutInLine(cut) {
  const who = cut.setByLabel || 'someone';
  const date = when(cut.setAt);
  return `Fixed from serial ${cut.fromSerial} (set by ${who}${date ? `, ${date}` : ''}).`;
}

function recordedLine(record, daysAfter) {
  const date = when(record && record.setAt);
  const who = record && record.setByLabel ? `Set by ${record.setByLabel}` : 'Set';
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

function LoadingLine() {
  return (
    <Inline space="space.100" alignBlock="center">
      <Spinner size="small" label="Loading…" />
      <Text>Loading…</Text>
    </Inline>
  );
}

function Card({ title, children }) {
  return (
    <Box xcss={card}>
      <Stack space="space.100">
        {title ? <Heading as="h3" size="small">{title}</Heading> : null}
        {children}
      </Stack>
    </Box>
  );
}

function Fact({ label, children }) {
  if (children === undefined || children === null || children === '') return null;
  return (
    <Inline space="space.100" alignBlock="center" shouldWrap>
      <Text color="color.text.subtle">{label}</Text>
      {typeof children === 'string' || typeof children === 'number' ? <Text>{String(children)}</Text> : children}
    </Inline>
  );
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
  const [holdGaps, setHoldGaps] = useState([]);
  const [holdPlain, setHoldPlain] = useState(false);
  const [safetyError, setSafetyError] = useState('');
  const [safetyPlain, setSafetyPlain] = useState(false);
  const [draftNotes, setDraftNotes] = useState({});
  const [noteToken, setNoteToken] = useState(0);
  const [pending, setPending] = useState('');
  const pendingRef = useRef('');

  const busy = loading || !!pending;

  const refresh = async () => {
    setLoading(true);
    setError('');
    setErrorTitle("Couldn't refresh.");
    setNoteDirty(false);
    setHoldNote('');
    setHoldError('');
    setHoldGaps([]);
    setHoldPlain(false);
    setSafetyError('');
    setSafetyPlain(false);
    setDraftNotes({});
    setNoteToken((token) => token + 1);
    try {
      setView(await invoke('bsPanel'));
    } catch (err) {
      setError(plainError(err));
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
    if (pendingRef.current) return;
    setKeyName(confirmKeyOf(unit));
    setConfirmed('');
    setSource('AGENT_CONFIRMED');
    setSourceRef('');
    setFormError('');
    setFormToken((token) => token + 1);
    setModal({ issueId: unit.canonicalIssueId, serial: unit.serial });
  };

  const submit = async () => {
    if (pendingRef.current || !modal) return;
    if (!keyName || !source || confirmed === '') {
      setFormError('Choose an evidence item, a value, and a source.');
      return;
    }
    pendingRef.current = 'confirm';
    setPending('confirm');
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
      setFormError(plainError(err));
    } finally {
      pendingRef.current = '';
      setPending('');
    }
  };

  const onApprove = async () => {
    if (!view || !view.proposal || !view.proposal.proposalId || pendingRef.current) return;
    pendingRef.current = 'approve';
    setPending('approve');
    setError('');
    try {
      const result = await invoke('bsApprove', { proposalId: view.proposal.proposalId });
      await refresh();
      if (result && result.ok === false) {
        setErrorTitle('Not approved.');
        setError(reasonText(result.reason));
      }
    } catch (err) {
      setError(plainError(err));
    } finally {
      pendingRef.current = '';
      setPending('');
    }
  };

  const onCutIn = async (input) => {
    if (pendingRef.current) return;
    pendingRef.current = 'cut-in';
    setPending('cut-in');
    setHoldError('');
    setHoldPlain(false);
    try {
      const result = await invoke('bsSetCutIn', input);
      await refresh();
      if (result && result.ok === false) {
        setHoldPlain(result.reason === 'NOT_ALLOWED');
        setHoldError(reasonText(result.reason));
      }
    } catch (err) {
      setHoldError(plainError(err));
    } finally {
      pendingRef.current = '';
      setPending('');
    }
  };

  const onContainment = async (input) => {
    if (!view || !view.containment || pendingRef.current) return;
    pendingRef.current = 'hold';
    setPending('hold');
    setHoldError('');
    setHoldGaps([]);
    setHoldPlain(false);
    const note = noteDirty ? holdNote : (view.containment.note || '');
    const payload = { status: input.status, note };
    if (input.ranges !== undefined) payload.ranges = input.ranges;
    if (typeof input.gapReason === 'string') payload.gapReason = input.gapReason;
    try {
      const result = await invoke('bsSetContainment', payload);
      if (result && result.reason === 'GAP') {
        setHoldGaps(Array.isArray(result.gaps) ? result.gaps : []);
        return;
      }
      await refresh();
      if (result && result.ok === false) {
        setHoldPlain(result.reason === 'NOT_ALLOWED');
        setHoldError(reasonText(result.reason));
      }
    } catch (err) {
      setHoldError(plainError(err));
    } finally {
      pendingRef.current = '';
      setPending('');
    }
  };

  const onSafety = async (status) => {
    if (pendingRef.current) return;
    pendingRef.current = 'safety';
    setPending('safety');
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
      setSafetyError(plainError(err));
    } finally {
      pendingRef.current = '';
      setPending('');
    }
  };

  const onOutcome = async (unit, outcome) => {
    if (pendingRef.current) return;
    pendingRef.current = 'outcome';
    setPending('outcome');
    setError('');
    try {
      const result = await invoke('bsRecordOutcome', { serial: unit.serial, outcome });
      await refresh();
      if (result && result.ok === false) {
        setErrorTitle("Couldn't record the outcome.");
        setError(reasonText(result.reason));
      }
    } catch (err) {
      setError(plainError(err));
    } finally {
      pendingRef.current = '';
      setPending('');
    }
  };

  const onDraft = async (unit) => {
    if (pendingRef.current) return;
    pendingRef.current = 'draft';
    setPending('draft');
    setDraftNotes((prev) => ({ ...prev, [unit.serial]: null }));
    try {
      const result = await invoke('bsDraftEvidence', { serial: unit.serial });
      if (result && result.ok === false) {
        setDraftNotes((prev) => ({
          ...prev,
          [unit.serial]: { error: true, text: reasonText(result.reason || result.error) },
        }));
      } else {
        const message = result && typeof result.message === 'string' && result.message
          ? result.message
          : reasonText(result && (result.reason || result.error));
        setDraftNotes((prev) => ({ ...prev, [unit.serial]: { error: false, text: message } }));
      }
    } catch (err) {
      setDraftNotes((prev) => ({ ...prev, [unit.serial]: { error: true, text: plainError(err) } }));
    } finally {
      pendingRef.current = '';
      setPending('');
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
      setError(plainError(err));
    }
  };

  const onContinue = async () => {
    if (!view || !view.investigationId || pendingRef.current) return;
    pendingRef.current = 'continue';
    setPending('continue');
    setError('');
    try {
      const result = await invoke('bsContinue', { investigationId: view.investigationId });
      await refresh();
      if (result && result.ok === false) {
        setErrorTitle("Couldn't continue.");
        setError(reasonText(result.reason));
      }
    } catch (err) {
      setError(plainError(err));
    } finally {
      pendingRef.current = '';
      setPending('');
    }
  };

  const closeModal = () => {
    if (pendingRef.current) return;
    setModal(null);
  };

  const booleanKey = BOOLEAN_KEYS.has(keyName);
  const units = view && Array.isArray(view.units) ? view.units : [];
  const checked = view && view.state === 'INVESTIGATION' ? when(view.lastCheckedAt) : '';
  const title = lotLine(view);

  return (
    <Stack space="space.300">
      <Stack space="space.100">
        <Inline space="space.100" alignBlock="center" shouldWrap>
          {title ? <Heading as="h2" size="medium">{title}</Heading> : null}
          {view && view.demo ? <Lozenge appearance="information">Demo data</Lozenge> : null}
        </Inline>
        {checked ? <Fact label="Last checked">{checked}</Fact> : null}
        <Text>A suspected lot is not a confirmed defect.</Text>
        <Inline space="space.100" alignBlock="center" shouldWrap>
          <Button appearance="subtle" isDisabled={busy} onClick={refresh} iconBefore="refresh">Refresh</Button>
          {rovoOn ? <Button appearance="rovo" onClick={askBatchShield}>Ask BatchShield</Button> : null}
        </Inline>
        {busy ? <LoadingLine /> : null}
        {error ? (
          <SectionMessage appearance="error" title={errorTitle}>
            <Text>{error}</Text>
          </SectionMessage>
        ) : null}
      </Stack>

      {view && view.partial ? (
        <PartialView
          view={view}
          units={units}
          noteToken={noteToken}
          busy={busy}
        />
      ) : null}

      {view && view.state === 'NO_SIGNAL' ? (
        <NoSignal view={view} busy={busy} onDraft={onDraft} draftNotes={draftNotes} />
      ) : null}

      {view && view.state === 'INVESTIGATION' ? (
        <Investigation
          view={view}
          units={units}
          busy={busy}
          noteToken={noteToken}
          showDetails={showDetails}
          holdError={holdError}
          holdGaps={holdGaps}
          holdPlain={holdPlain}
          safetyError={safetyError}
          safetyPlain={safetyPlain}
          draftNotes={draftNotes}
          onToggleDetails={() => setShowDetails((open) => !open)}
          onNote={(value) => {
            setNoteDirty(true);
            setHoldNote(value);
          }}
          onContainment={onContainment}
          onCutIn={onCutIn}
          onSafety={onSafety}
          onApprove={onApprove}
          onContinue={onContinue}
          onConfirm={openConfirm}
          onDraft={onDraft}
          onOutcome={onOutcome}
        />
      ) : null}

      <ModalTransition>
        {modal ? (
          <Modal onClose={closeModal} title={`Confirm evidence for ${modal.serial}`}>
            <Form onSubmit={submit}>
              <ModalBody>
                <Stack space="space.100">
                  <Label labelFor="bs-evidence-key">Evidence item</Label>
                  <Select
                    id="bs-evidence-key"
                    options={KEY_OPTIONS}
                    value={optionOf(KEY_OPTIONS, keyName)}
                    isDisabled={pending === 'confirm'}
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
                      placeholder="Choose yes or no"
                      value={optionOf(YES_NO, confirmed)}
                      isDisabled={pending === 'confirm'}
                      isInvalid={!!formError}
                      onChange={(next) => {
                        setConfirmed(readValue(next));
                        setFormError('');
                      }}
                    />
                  ) : (
                    <Textfield
                      id="bs-evidence-value"
                      key={`${formToken}-${keyName}`}
                      placeholder="Enter the confirmed value"
                      isDisabled={pending === 'confirm'}
                      isInvalid={!!formError}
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
                    isDisabled={pending === 'confirm'}
                    onChange={(next) => setSource(readValue(next))}
                  />
                  <Label labelFor="bs-evidence-ref">Source reference</Label>
                  <Textfield
                    id="bs-evidence-ref"
                    key={`ref-${formToken}`}
                    placeholder="Optional note you can find later"
                    isDisabled={pending === 'confirm'}
                    onChange={(event) => setSourceRef(readValue(event))}
                  />
                  {formError ? <ErrorMessage>{formError}</ErrorMessage> : null}
                </Stack>
              </ModalBody>
              <ModalFooter>
                <Button appearance="subtle" isDisabled={pending === 'confirm'} onClick={closeModal}>Cancel</Button>
                <Button appearance="primary" isDisabled={pending === 'confirm'} onClick={submit}>Save confirmation</Button>
              </ModalFooter>
            </Form>
          </Modal>
        ) : null}
      </ModalTransition>
    </Stack>
  );
};

function IssueLink({ issueKey }) {
  if (!issueKey) return <Text>Not opened yet</Text>;
  if (issueKey === 'restricted') return <Text>Restricted</Text>;
  return <Link href={`/browse/${issueKey}`}>{`Open ${issueKey}`}</Link>;
}

function SharedPart({ shared }) {
  if (!shared || !shared.sentence) return null;
  return (
    <Card title="Shared part batch">
      <Text>{shared.sentence}</Text>
      {shared.holdLine ? <Text weight="medium">{shared.holdLine}</Text> : null}
      {(shared.links || []).map((link) => (
        <Link key={link.key} href={`/browse/${link.key}`}>{`Investigation ${link.key}`}</Link>
      ))}
    </Card>
  );
}

function PartialView({ view, units, noteToken, busy }) {
  return (
    <Stack space="space.300">
      <SectionMessage appearance="warning" title="Partial view">
        <Text>{`${formatCount(view.visibleCount)} of ${formatCount(view.totalCount)} tickets are visible. Approval stays off until you can see every ticket in the lot.`}</Text>
      </SectionMessage>
      {typeof view.escapeReports === 'number' ? <Text>{escapeReportsLine(view.escapeReports)}</Text> : null}
      {view.sharedPart ? <SharedPart shared={view.sharedPart} /> : null}
      <Card title="Units">
        {units.length > 0 ? (
          <UnitList units={units} busy={busy} />
        ) : (
          <Text>No visible units yet. Units appear here when you can open their requests.</Text>
        )}
      </Card>
      {view.containment ? (
        <ContainmentSection
          containment={view.containment}
          canEdit={false}
          partial
          noteKey={`${view.containment.setAt || 'none'}-${noteToken}`}
          busy={busy}
        />
      ) : null}
      <Card title="Supplier and policy">
        {view.supplier ? <Fact label="Supplier">{view.supplier}</Fact> : null}
        {view.componentLot ? <Fact label="Component lot">{view.componentLot}</Fact> : null}
        {!view.supplier && !view.componentLot ? <Text>Supplier and component lot stay hidden in a partial view.</Text> : null}
      </Card>
    </Stack>
  );
}

function NoSignal({ view, busy, onDraft, draftNotes }) {
  const signal = view.signal;
  return (
    <Stack space="space.300">
      <Card title="Signal">
        <Text>No suspected lot signal yet. BatchShield checks again when a request is added or on the hourly run.</Text>
        {signal ? <Fact label="Lot">{signal.lotId}</Fact> : null}
        {signal ? (
          <Inline space="space.100" alignBlock="center" shouldWrap>
            <Lozenge appearance={signalAppearance(signal.status)}>{signalLabel(signal.status)}</Lozenge>
            <Text>{signalLine(signal)}</Text>
          </Inline>
        ) : (
          <Text>No lot is matched to this request yet. Add a serial and refresh.</Text>
        )}
        {signal ? (
          <Text>{`The threshold is ${formatCount(signal.thresholdUnits)} units and ${formatTimes(signal.thresholdMultiplier) || '3.0×'} the expected count.`}</Text>
        ) : null}
      </Card>
      {view.sharedPart ? <SharedPart shared={view.sharedPart} /> : null}
      <Card title="Units">
        {view.unit ? (
          <UnitList units={[view.unit]} busy={busy} onDraft={onDraft} draftNotes={draftNotes} />
        ) : (
          <Text>No identified units yet. Add a serial on the request and refresh. BatchShield matches it to a lot on the next check.</Text>
        )}
      </Card>
    </Stack>
  );
}

function Investigation({
  view,
  units,
  busy,
  noteToken,
  showDetails,
  holdError,
  holdGaps,
  holdPlain,
  safetyError,
  safetyPlain,
  draftNotes,
  onToggleDetails,
  onNote,
  onContainment,
  onCutIn,
  onSafety,
  onApprove,
  onContinue,
  onConfirm,
  onDraft,
  onOutcome,
}) {
  const review = day(view.reviewDueAt);
  return (
    <Stack space="space.300">
      {view.nextStep ? (
        <SectionMessage appearance="information" title="Next step">
          <Text>{view.nextStep}</Text>
        </SectionMessage>
      ) : null}
      {view.thisRequest ? <Text weight="medium">{view.thisRequest}</Text> : null}
      <Card title="Signal">
        <Inline space="space.100" alignBlock="center" shouldWrap>
          <Lozenge appearance={signalAppearance(view.signal.status)}>{signalLabel(view.signal.status)}</Lozenge>
          <Text>{signalLine(view.signal)}</Text>
        </Inline>
        {baselineLine(view.signal) ? <Text>{baselineLine(view.signal)}</Text> : null}
        {when(view.signal.firstReportAt) ? <Fact label="First report">{when(view.signal.firstReportAt)}</Fact> : null}
        {when(view.signal.thresholdCrossedAt) ? <Fact label="Threshold crossed">{when(view.signal.thresholdCrossedAt)}</Fact> : null}
        <Text>{`All ${formatCount(view.signal.n)} units remain in the safety scope.`}</Text>
        {(view.siblings || []).map((item) => (
          <Text key={item.lotId}>
            {`Lot ${item.lotId}: ${formatCount(item.n)} of ${formatCount(item.shipped)} · ${formatTimes(item.multiplier) || 'No rate yet'} · ${signalLabel(item.status)}`}
          </Text>
        ))}
        <Text>Suspected signal, not a confirmed defect.</Text>
      </Card>

      {view.sharedPart ? <SharedPart shared={view.sharedPart} /> : null}

      <PlanSection
        view={view}
        busy={busy}
        showDetails={showDetails}
        onToggleDetails={onToggleDetails}
        onApprove={onApprove}
        onContinue={onContinue}
      />

      <Card title="Units">
        <Text>{unitSummary(view.counts)}</Text>
        {units.length > 0 ? (
          <UnitList
            units={units}
            busy={busy}
            onConfirm={onConfirm}
            onDraft={onDraft}
            onOutcome={onOutcome}
            draftNotes={draftNotes}
          />
        ) : (
          <Text>No identified units yet. Requests without a serial stay out of the count until the serial is added.</Text>
        )}
        {view.unresolvedCount > 0 ? (
          <Text>
            {`${formatCount(view.unresolvedCount)} ${view.unresolvedCount === 1 ? 'request needs' : 'requests need'} a serial before ${view.unresolvedCount === 1 ? 'it counts' : 'they count'}: ${(view.unresolvedKeys || []).filter(Boolean).join(', ')}.`}
          </Text>
        ) : null}
      </Card>

      <ContainmentSection
        key={`hold-${noteToken}-${view.containment ? view.containment.status : 'none'}-${view.containment && view.containment.setAt ? view.containment.setAt : 'none'}-${view.containment && view.containment.cutIn ? view.containment.cutIn.setAt : 'none'}`}
        containment={view.containment}
        canEdit={view.containment && view.containment.canSet === true}
        noteKey={`${view.containment && view.containment.setAt ? view.containment.setAt : 'none'}-${view.containment && view.containment.cutIn ? view.containment.cutIn.setAt : 'none'}-${noteToken}`}
        busy={busy}
        onNote={onNote}
        onSet={onContainment}
        onCutIn={onCutIn}
        error={holdError}
        gaps={holdGaps}
        plainError={holdPlain}
      />

      {view.safety ? (
        <SafetySection
          key={`safety-${noteToken}-${view.safety.status}`}
          safety={view.safety}
          safetyKey={view.safetyReviewKey}
          busy={busy}
          onSet={onSafety}
          error={safetyError}
          plainError={safetyPlain}
        />
      ) : null}

      <Card title="Supplier and policy">
        <Fact label="Investigation"><IssueLink issueKey={view.investigationKey} /></Fact>
        <Fact label="Policy">
          {view.policyTitle
            ? `${view.policyTitle}${view.policyRevision ? `, revision ${view.policyRevision}` : ''}`
            : 'No policy is loaded for this lot.'}
        </Fact>
        {review ? <Fact label="Review due">{review}</Fact> : null}
        {view.supplier ? <Fact label="Supplier">{view.supplier}</Fact> : null}
        {view.componentLot ? <Fact label="Component lot">{view.componentLot}</Fact> : null}
        {view.policyOverdue ? (
          <SectionMessage appearance="warning" title="Policy review overdue">
            <Text>Eligible units now need a policy review. Update the policy, then refresh.</Text>
          </SectionMessage>
        ) : null}
      </Card>
    </Stack>
  );
}

function fieldError(error, plainErrorFlag) {
  if (!error) return null;
  if (plainErrorFlag) {
    return (
      <SectionMessage appearance="warning" title="Not allowed">
        <Text>{error}</Text>
      </SectionMessage>
    );
  }
  return <ErrorMessage>{error}</ErrorMessage>;
}

function ContainmentSection({ containment, canEdit, partial, noteKey, busy, onNote, onSet, onCutIn, error, gaps, plainError: plain }) {
  const cut = containment && containment.cutIn ? containment.cutIn : null;
  const cert = containment && containment.certificate ? containment.certificate : null;
  const countsOnly = !!(cert && cert.countsOnly);
  const initialRows = rangeRows(containment);
  const [status, setStatus] = useState(containment ? containment.status : 'NONE');
  const [serial, setSerial] = useState(cut && cut.fromSerial ? cut.fromSerial : '');
  const [cutDate, setCutDate] = useState(cut && cut.effectiveAt ? String(cut.effectiveAt).slice(0, 10) : '');
  const [cutNote, setCutNote] = useState(cut && cut.note ? cut.note : '');
  const [rows, setRows] = useState(initialRows);
  const [rowToken, setRowToken] = useState(0);
  const nextRowId = useRef(initialRows.reduce((max, row) => Math.max(max, row.id), 0) + 1);
  const [gapReason, setGapReason] = useState('');
  const [gapDirty, setGapDirty] = useState(false);
  if (!containment) return null;
  const lotOptions = (containment.lotChoices || []).map((choice) => ({ label: choice.label, value: choice.lotId }));
  const shownGaps = Array.isArray(gaps) ? gaps : [];
  const storedReason = cert && cert.gapReason ? cert.gapReason : '';
  const saveHold = () => {
    const input = {
      status,
      gapReason: gapDirty ? gapReason : storedReason,
    };
    if (!countsOnly) input.ranges = rows.map(rowToRange).filter(Boolean);
    onSet(input);
  };
  const addRange = () => {
    if (rows.length >= 20) return;
    const id = nextRowId.current;
    nextRowId.current += 1;
    const first = lotOptions[0];
    setRows((current) => [...current, { id, lotId: first ? first.value : '', whole: true, from: '', to: '' }]);
  };
  const holdCertified = () => {
    const certified = cert && Array.isArray(cert.certifiedRanges) ? cert.certifiedRanges : [];
    if (certified.length === 0) return;
    const next = certified.map((range, index) => ({
      id: index + 1,
      lotId: range.lotId,
      whole: !range.fromSerial && !range.toSerial,
      from: range.fromSerial || '',
      to: range.toSerial || '',
    }));
    nextRowId.current = next.length + 1;
    setRows(next);
    setRowToken((token) => token + 1);
    onSet({
      status: status && status !== 'NONE' ? status : 'QUARANTINE',
      ranges: next.map(rowToRange).filter(Boolean),
      gapReason: '',
    });
  };
  return (
    <Card title="Containment">
      <Inline>
        <Lozenge appearance={containmentAppearance(containment.status)}>{containmentLabel(containment.status)}</Lozenge>
      </Inline>
      {containment.status === 'NONE' ? (
        <Text>No hold is set. Later requests from this lot stay on the normal route until someone sets a hold.</Text>
      ) : null}
      {containment.note ? <Text>{`Note: ${containment.note}`}</Text> : null}
      {containment.setAt ? <Text>{recordedLine(containment)}</Text> : null}
      {holdActive(containment) ? <Text>{newReportsLine(containment.newReports)}</Text> : null}
      {typeof containment.escapeReports === 'number' ? <Text>{escapeReportsLine(containment.escapeReports)}</Text> : null}
      {cut && cut.fromSerial && !canEdit ? <Text>{cutInLine(cut)}</Text> : null}
      {cert ? (
        <Stack space="space.100">
          <Text weight="bold">Hold check</Text>
          <Inline space="space.100" alignBlock="center">
            <Lozenge appearance={cert.complete && cert.minimal ? 'success' : 'moved'}>
              {cert.complete ? (cert.minimal ? 'Certified' : 'Over-held') : 'Gap'}
            </Lozenge>
            <Text>{cert.headline}</Text>
          </Inline>
          {cert.fixNote ? <Text>{cert.fixNote}</Text> : null}
          {(cert.gaps || []).length + (cert.overHolds || []).length > 0 ? (
            <SectionMessage appearance="warning" title={(cert.gaps || []).length > 0 ? 'Not held yet' : 'Held without a tie to the suspect batch'}>
              {(cert.gaps || []).map((line, index) => <Text key={`gap-${index}`}>{line}</Text>)}
              {(cert.overHolds || []).map((line, index) => <Text key={`over-${index}`}>{line}</Text>)}
            </SectionMessage>
          ) : null}
          {(cert.required || []).length > 0 ? <Text weight="medium">Must be held</Text> : null}
          {(cert.required || []).map((line, index) => <Text key={`need-${index}`}>{line}</Text>)}
          {(cert.held || []).length > 0 ? <Text weight="medium">Held now</Text> : null}
          {(cert.held || []).map((line, index) => <Text key={`held-${index}`}>{line}</Text>)}
          {cert.gapReason ? <Text>{`Reason given for the gap: ${cert.gapReason}`}</Text> : null}
        </Stack>
      ) : null}
      {canEdit ? (
        <Stack space="space.100">
          <Text weight="bold">Change the hold</Text>
          <Label labelFor="bs-hold-status">Hold</Label>
          <Select
            id="bs-hold-status"
            options={HOLD_OPTIONS}
            value={optionOf(HOLD_OPTIONS, status)}
            isDisabled={busy}
            onChange={(next) => setStatus(readValue(next))}
          />
          {countsOnly ? (
            <Text>Some lots in the required scope are hidden, so the ranges can't be edited here.</Text>
          ) : rows.map((row) => (
            <Stack key={`range-${row.id}-${rowToken}`} space="space.100">
              <Label labelFor={`bs-range-lot-${row.id}`}>Lot</Label>
              <Select
                id={`bs-range-lot-${row.id}`}
                options={lotOptions}
                value={optionOf(lotOptions, row.lotId)}
                isDisabled={busy}
                onChange={(next) => setRows((current) => current.map((item) => item.id === row.id ? { ...item, lotId: readValue(next) } : item))}
              />
              <Checkbox
                label="Whole lot"
                isChecked={row.whole}
                isDisabled={busy}
                onChange={(event) => setRows((current) => current.map((item) => item.id === row.id ? { ...item, whole: readChecked(event) } : item))}
              />
              {row.whole ? null : (
                <>
                  <Label labelFor={`bs-range-from-${row.id}`}>From serial</Label>
                  <Textfield
                    id={`bs-range-from-${row.id}`}
                    key={`from-${row.id}-${rowToken}`}
                    defaultValue={row.from}
                    isDisabled={busy}
                    onChange={(event) => setRows((current) => current.map((item) => item.id === row.id ? { ...item, from: readValue(event) } : item))}
                  />
                  <Label labelFor={`bs-range-to-${row.id}`}>To serial</Label>
                  <Textfield
                    id={`bs-range-to-${row.id}`}
                    key={`to-${row.id}-${rowToken}`}
                    defaultValue={row.to}
                    isDisabled={busy}
                    onChange={(event) => setRows((current) => current.map((item) => item.id === row.id ? { ...item, to: readValue(event) } : item))}
                  />
                </>
              )}
              {rows.length > 1 ? (
                <Button isDisabled={busy} onClick={() => setRows((current) => current.filter((item) => item.id !== row.id))}>Remove range</Button>
              ) : null}
            </Stack>
          ))}
          {countsOnly ? null : (
            <Inline space="space.100">
              <Button isDisabled={busy || rows.length >= 20} onClick={addRange}>Add range</Button>
              {cert && cert.certifiedRanges && cert.certifiedRanges.length > 0 ? (
                <Button isDisabled={busy} onClick={holdCertified}>Hold the certified scope</Button>
              ) : null}
            </Inline>
          )}
          <Label labelFor="bs-hold-note">Note</Label>
          <Textfield
            id="bs-hold-note"
            key={`note-${noteKey || 'none'}`}
            defaultValue={containment.note || ''}
            isDisabled={busy}
            onChange={(event) => onNote(readValue(event))}
          />
          {shownGaps.length > 0 ? (
            <SectionMessage appearance="error" title="The hold leaves a gap">
              {shownGaps.map((line, index) => <Text key={`save-gap-${index}`}>{line}</Text>)}
              <Text>To save it anyway, write a reason below. To close the gaps, use Hold the certified scope.</Text>
            </SectionMessage>
          ) : null}
          {shownGaps.length > 0 || storedReason ? (
            <>
              <Label labelFor="bs-gap-reason">Reason for leaving a gap</Label>
              <Textfield
                id="bs-gap-reason"
                key={`gap-${noteKey || 'none'}-${shownGaps.length}`}
                defaultValue={gapDirty ? gapReason : storedReason}
                isDisabled={busy}
                onChange={(event) => {
                  setGapDirty(true);
                  setGapReason(readValue(event));
                }}
              />
            </>
          ) : null}
          {fieldError(error, plain)}
          <Stack alignInline="start">
            <Button appearance="primary" isDisabled={busy || !status} onClick={saveHold}>Save hold</Button>
          </Stack>
        </Stack>
      ) : (
        <Text>
          {partial
            ? "You can't see every ticket in this lot, so the hold can't be changed here."
            : 'Only the approver, the investigation owner, or the safety reviewer can change the hold.'}
        </Text>
      )}
      {canEdit && onCutIn ? (
        <Stack space="space.100">
          <Text weight="bold">Fix cut-in</Text>
          <Text>Record the first serial built with the fix. Reports from units built after it show whether the fix held.</Text>
          <Label labelFor="bs-cut-in-serial">First fixed serial</Label>
          <Textfield
            id="bs-cut-in-serial"
            key={`cut-serial-${noteKey || 'none'}`}
            defaultValue={cut && cut.fromSerial ? cut.fromSerial : ''}
            isDisabled={busy}
            onChange={(event) => setSerial(readValue(event))}
          />
          <Label labelFor="bs-cut-in-date">Date</Label>
          <Textfield
            id="bs-cut-in-date"
            key={`cut-date-${noteKey || 'none'}`}
            defaultValue={cut && cut.effectiveAt ? String(cut.effectiveAt).slice(0, 10) : ''}
            isDisabled={busy}
            onChange={(event) => setCutDate(readValue(event))}
          />
          <Label labelFor="bs-cut-in-note">Note</Label>
          <Textfield
            id="bs-cut-in-note"
            key={`cut-note-${noteKey || 'none'}`}
            defaultValue={cut && cut.note ? cut.note : ''}
            isDisabled={busy}
            onChange={(event) => setCutNote(readValue(event))}
          />
          <Inline space="space.100">
            <Button
              appearance="primary"
              isDisabled={busy}
              onClick={() => onCutIn({
                fromSerial: serial,
                ...(cutDate.trim() ? { effectiveAt: cutDate.trim() } : {}),
                note: cutNote,
              })}
            >
              Save
            </Button>
            <Button isDisabled={busy} onClick={() => onCutIn({ clear: true })}>Clear</Button>
          </Inline>
        </Stack>
      ) : null}
    </Card>
  );
}

function SafetySection({ safety, safetyKey, busy, onSet, error, plainError: plain }) {
  const [status, setStatus] = useState(safety.status);
  return (
    <Card title="Safety assessment">
      {safetyKey ? <Fact label="Safety assessment"><IssueLink issueKey={safetyKey} /></Fact> : null}
      <Inline>
        <Lozenge appearance={safetyAppearance(safety.status)}>{safetyLabel(safety.status)}</Lozenge>
      </Inline>
      <Text>Suspected signal, not a confirmed defect. This is not a filing.</Text>
      {safety.status === 'NOT_ASSESSED' && !safety.setAt ? (
        <Text>Not assessed yet. The safety reviewer records a decision here.</Text>
      ) : null}
      {safety.setAt ? <Text>{recordedLine(safety, safety.daysAfterFirstReport)}</Text> : null}
      {safety.canSet ? (
        <Stack space="space.100">
          <Label labelFor="bs-safety-status">Decision</Label>
          <Select
            id="bs-safety-status"
            options={SAFETY_OPTIONS}
            value={optionOf(SAFETY_OPTIONS, status)}
            isDisabled={busy}
            onChange={(next) => setStatus(readValue(next))}
          />
          {fieldError(error, plain)}
          <Stack alignInline="start">
            <Button appearance="primary" isDisabled={busy || !status} onClick={() => onSet(status)}>Save decision</Button>
          </Stack>
        </Stack>
      ) : (
        <Text>Only the safety reviewer can record this decision.</Text>
      )}
      {!safety.canSet ? fieldError(error, plain) : null}
      {safety.precedent ? (
        <Stack space="space.100">
          <Heading as="h4" size="xsmall">Recall precedent</Heading>
          <Text>{safety.precedent.headline}</Text>
          <Text>{safety.precedent.position}</Text>
          {safety.precedent.closest.map((recall) => (
            <Link key={recall.url} href={recall.url} openNewTab>{`${recall.date} · ${recall.title}`}</Link>
          ))}
          <Text size="small" color="color.text.subtle">{safety.precedent.disclaimer}</Text>
          <Text size="small" color="color.text.subtle">{safety.precedent.source}</Text>
        </Stack>
      ) : null}
    </Card>
  );
}

function PlanSection({ view, busy, showDetails, onToggleDetails, onApprove, onContinue }) {
  const actions = view.plan && Array.isArray(view.plan.remedy) ? view.plan.remedy : [];
  const primaryIsApprove = view.canApprove === true;
  const added = view.changes && Array.isArray(view.changes.added) ? view.changes.added.map(cleanLine).filter(Boolean) : [];
  const removed = view.changes && Array.isArray(view.changes.removed) ? view.changes.removed.map(cleanLine).filter(Boolean) : [];
  return (
    <Card title="Repair-routing plan">
      {view.changes && (added.length > 0 || removed.length > 0 || Number(view.changes.estimateDeltaCents) !== 0) ? (
        <Stack space="space.100">
          <Heading as="h4" size="xsmall">Changed since the last plan</Heading>
          {added.map((line) => (
            <Text key={`added-${line}`}>{`Added: ${line}`}</Text>
          ))}
          {removed.map((line) => (
            <Text key={`removed-${line}`}>{`Removed: ${line}`}</Text>
          ))}
          <Fact label="Estimate change">{money(view.changes.estimateDeltaCents)}</Fact>
        </Stack>
      ) : null}
      {view.busy ? <Text>This investigation is busy. Refresh in a moment.</Text> : null}
      <Text>{view.headline}</Text>
      <Stack alignInline="start">
        <Button appearance="subtle" isDisabled={busy} onClick={onToggleDetails}>{showDetails ? 'Hide details' : 'Details'}</Button>
      </Stack>
      {showDetails ? (
        <Stack space="space.100">
          {otherEstimates(view).map((row) => (
            <Fact key={row.label} label={row.label}>{money(row.cents)}</Fact>
          ))}
          {assumption(view.pricing) ? <Text>{assumption(view.pricing)}</Text> : null}
        </Stack>
      ) : null}
      {view.reconcile > 0 ? (
        <Text>{`${formatCount(view.reconcile)} ${view.reconcile === 1 ? 'action needs' : 'actions need'} a check. Continue looks in Jira before writing anything.`}</Text>
      ) : null}
      {(view.underReview || []).map((unit) => (
        <SectionMessage key={unit.serial || unit.unitId} appearance="warning" title={`Guidance under review for ${unit.serial}`}>
          <Text>
            {Array.isArray(unit.reasonCodes) && unit.reasonCodes.length > 0
              ? unit.reasonCodes.map(reasonPhrase).filter(Boolean).join('. ')
              : 'The evidence no longer matches the approved route.'}
          </Text>
        </SectionMessage>
      ))}
      {actions.length > 0 ? actions.map((action) => (
        <Text key={action.actionId}>{action.sentence}</Text>
      )) : (
        <Text>
          {String(view.headline || '').includes('Nothing waiting for approval')
            ? 'Each newly eligible unit adds an action to approve here.'
            : 'Nothing waiting for approval. Each newly eligible unit adds an action to approve here.'}
        </Text>
      )}
      {view.canApprove ? (
        <Button appearance="primary" isDisabled={busy || view.busy} onClick={onApprove}>
          {`Approve ${formatCount(actions.length)} ${actions.length === 1 ? 'action' : 'actions'}`}
        </Button>
      ) : null}
      {view.canContinue ? (
        <Button appearance={primaryIsApprove ? 'default' : 'primary'} isDisabled={busy || view.busy} onClick={onContinue}>Continue</Button>
      ) : null}
      {!view.canApprove && !view.canContinue && actions.length > 0 ? (
        <Text>Only the policy approver can approve this plan.</Text>
      ) : null}
    </Card>
  );
}

function UnitList({ units, busy, onConfirm, onDraft, onOutcome, draftNotes }) {
  const [open, setOpen] = useState({});
  const notes = draftNotes || {};
  const groups = groupUnits(units);
  return (
    <Stack space="space.200">
      {groups.map((group) => {
        const expanded = open[group.id] === true;
        const shown = expanded ? group.units : group.units.slice(0, GROUP_LIMIT);
        return (
          <Stack key={group.id} space="space.100">
            <Heading as="h4" size="xsmall">{`${group.title} · ${formatCount(group.units.length)}`}</Heading>
            {shown.map((unit) => (
              <UnitCard
                key={`${unit.serial || unit.unitId}-${unit.outcome || ''}`}
                unit={unit}
                busy={busy}
                note={notes[unit.serial]}
                onConfirm={onConfirm}
                onDraft={onDraft}
                onOutcome={onOutcome}
              />
            ))}
            {group.units.length > GROUP_LIMIT ? (
              <Button
                appearance="subtle"
                isDisabled={busy}
                onClick={() => setOpen((current) => ({ ...current, [group.id]: !expanded }))}
              >
                {expanded ? 'Show the first 8' : `Show all ${formatCount(group.units.length)}`}
              </Button>
            ) : null}
          </Stack>
        );
      })}
    </Stack>
  );
}

function EvidenceLines({ evidence }) {
  const lines = evidence
    .map((row, index) => ({ key: `${row.key || 'evidence'}-${index}`, line: evidenceLine(row) }))
    .filter((row) => row.line);
  if (lines.length === 0) return null;
  return (
    <Stack space="space.050">
      {lines.map((row) => (
        <Text key={row.key}>{row.line}</Text>
      ))}
    </Stack>
  );
}

function UnitCard({ unit, busy, note, onConfirm, onDraft, onOutcome }) {
  const reason = why(unit);
  const evidence = Array.isArray(unit.evidence) ? unit.evidence : [];
  const showDraft = onDraft && unit.state === 'NEEDS_EVIDENCE';
  const requests = Array.isArray(unit.ticketKeys) ? unit.ticketKeys.filter(Boolean) : [];
  const showOutcome = onOutcome && (unit.canRecordOutcome || unit.outcome);
  const showActions = onConfirm || showDraft || showOutcome;
  return (
    <Box xcss={rowCard}>
      <Stack space="space.100">
        <Inline space="space.100" alignBlock="center" shouldWrap>
          <Text weight="medium">{unit.serial}</Text>
          <Lozenge appearance={unitAppearance(unit.state)}>{stateLabel(unit.state)}</Lozenge>
          {hasConflict(unit) ? <Lozenge appearance="removed">Conflict</Lozenge> : null}
          {guidanceText(unit.guidance) ? (
            <Lozenge appearance={guidanceAppearance(unit.guidance)}>{guidanceText(unit.guidance)}</Lozenge>
          ) : null}
          {reason ? <Text>{reason}</Text> : null}
        </Inline>
        {requests.length > 0 ? (
          <Text size="small" color="color.text.subtle">
            {'Requests '}
            {requests.map((issueKey, index) => (
              <React.Fragment key={`${issueKey}-${index}`}>
                {index > 0 ? ', ' : null}
                <Link href={requestBrowsePath(issueKey)}>{issueKey}</Link>
              </React.Fragment>
            ))}
          </Text>
        ) : null}
        <EvidenceLines evidence={evidence} />
        {showActions ? (
          <Inline space="space.100" alignBlock="end" shouldWrap>
            {onConfirm ? (
              <Button isDisabled={busy} onClick={() => onConfirm(unit)}>Confirm evidence</Button>
            ) : null}
            {showDraft ? (
              <Button appearance="subtle" isDisabled={busy} onClick={() => onDraft(unit)}>Draft evidence request</Button>
            ) : null}
            {showOutcome ? <OutcomeFields unit={unit} busy={busy} onOutcome={onOutcome} /> : null}
          </Inline>
        ) : null}
        {note && note.error ? <ErrorMessage>{note.text}</ErrorMessage> : null}
        {note && !note.error && note.text ? <Text>{note.text}</Text> : null}
      </Stack>
    </Box>
  );
}

function OutcomeFields({ unit, busy, onOutcome }) {
  const [outcome, setOutcome] = useState(unit.outcome || '');
  const recorded = unit.outcome && outcomeText(unit.outcome) ? `Outcome: ${outcomeText(unit.outcome)}` : '';
  const serial = unit.serial || 'this unit';
  const fieldId = `bs-outcome-${String(serial).replace(/[^A-Za-z0-9_-]/g, '')}`;
  if (!unit.canRecordOutcome) return recorded ? <Text>{recorded}</Text> : null;
  return (
    <>
      {recorded ? <Text>{recorded}</Text> : null}
      <Label labelFor={fieldId}>Record outcome</Label>
      <Select
        id={fieldId}
        options={OUTCOME_OPTIONS}
        placeholder="Choose an outcome"
        value={optionOf(OUTCOME_OPTIONS, outcome)}
        isDisabled={busy}
        onChange={(next) => setOutcome(readValue(next))}
      />
      <Button appearance="subtle" isDisabled={busy || !outcome} onClick={() => onOutcome(unit, outcome)}>
        {`Save outcome for ${serial}`}
      </Button>
    </>
  );
}

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
