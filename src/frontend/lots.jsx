import React, { useEffect, useState } from 'react';
import ForgeReconciler, {
  Button,
  DynamicTable,
  ErrorMessage,
  Heading,
  Link,
  Lozenge,
  Stack,
  Text,
} from '@forge/react';
import { invoke, router } from '@forge/bridge';

const HEAD = [
  { key: 'lot', content: 'Lot' },
  { key: 'product', content: 'Product' },
  { key: 'supplier', content: 'Supplier' },
  { key: 'component', content: 'Component lot' },
  { key: 'status', content: 'Status' },
  { key: 'units', content: 'Units' },
  { key: 'multiple', content: 'Multiple' },
  { key: 'investigation', content: 'Investigation' },
  { key: 'hold', content: 'Hold' },
  { key: 'safety', content: 'Safety' },
  { key: 'plan', content: 'Plan' },
  { key: 'money', content: 'Money' },
  { key: 'pack', content: 'Evidence pack' },
];

function statusText(status) {
  if (status === 'SUSPECTED') return 'Suspected';
  if (status === 'NORMAL') return 'Normal';
  if (status === 'INSUFFICIENT_DATA') return 'Insufficient data';
  return '—';
}

function statusAppearance(status) {
  if (status === 'SUSPECTED') return 'warning';
  if (status === 'NORMAL') return 'success';
  return 'default';
}

function times(value) {
  return typeof value === 'number' && Number.isFinite(value) ? `${value.toFixed(1)}×` : '—';
}

function textOrDash(value) {
  return value ? String(value) : '—';
}

function moneyLine(row) {
  const money = row.money || {};
  return `Proposed estimate ${money.proposed || '$0'} · Applied estimate ${money.applied || '$0'} · Realised estimate ${money.realisedEstimate || '$0'}`;
}

function SetupLink() {
  const [href, setHref] = useState('');
  useEffect(() => {
    let live = true;
    router.getUrl({ target: 'module', moduleKey: 'bs-setup' }).then((url) => {
      if (live && url) setHref(url.href);
    }).catch(() => {});
    return () => {
      live = false;
    };
  }, []);
  if (href) return <Link href={href}>BatchShield setup</Link>;
  return (
    <Button onClick={() => router.navigate({ target: 'module', moduleKey: 'bs-setup' })}>
      BatchShield setup
    </Button>
  );
}

function EmptyLots() {
  return (
    <Stack space="space.100">
      <Text>No lots yet. Load lots on the setup page.</Text>
      <SetupLink />
    </Stack>
  );
}

function investigationCell(row) {
  if (row.investigationKey) return <Link href={`/browse/${row.investigationKey}`}>{row.investigationKey}</Link>;
  if (row.investigationRestricted) return 'restricted';
  return '—';
}

const App = () => {
  const [lots, setLots] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const [packs, setPacks] = useState({});

  useEffect(() => {
    let live = true;
    invoke('bsLots').then((result) => {
      if (!live) return;
      setLots(result && Array.isArray(result.lots) ? result.lots : []);
    }).catch((err) => {
      if (!live) return;
      setError(err instanceof Error ? err.message : String(err));
    }).finally(() => {
      if (live) setLoading(false);
    });
    return () => {
      live = false;
    };
  }, []);

  const download = async (lotId) => {
    setBusy(lotId);
    setPacks((current) => ({ ...current, [lotId]: {} }));
    try {
      const result = await invoke('bsEvidencePack', { lotId });
      if (result && result.ok && result.href) {
        setPacks((current) => ({
          ...current,
          [lotId]: { href: result.href, filename: result.filename || 'Evidence pack' },
        }));
      } else {
        const message = result && result.error ? result.error : 'The pack was not created.';
        setPacks((current) => ({ ...current, [lotId]: { error: message } }));
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setPacks((current) => ({ ...current, [lotId]: { error: message } }));
    } finally {
      setBusy('');
    }
  };

  const rows = lots.map((row) => {
    if (row.partial) {
      return {
        key: row.lotId,
        cells: [
          { key: 'lot', content: row.lotId },
          { key: 'product', content: '—' },
          { key: 'supplier', content: '—' },
          { key: 'component', content: '—' },
          { key: 'status', content: '—' },
          { key: 'units', content: `Partial view: ${row.visible} of ${row.total}` },
          { key: 'multiple', content: '—' },
          { key: 'investigation', content: '—' },
          { key: 'hold', content: '—' },
          { key: 'safety', content: '—' },
          { key: 'plan', content: '—' },
          { key: 'money', content: '—' },
          { key: 'pack', content: '—' },
        ],
      };
    }
    const pack = packs[row.lotId] || {};
    return {
      key: row.lotId,
      cells: [
        { key: 'lot', content: row.lotId },
        { key: 'product', content: textOrDash(row.product) },
        { key: 'supplier', content: textOrDash(row.supplier) },
        { key: 'component', content: textOrDash(row.componentLot) },
        {
          key: 'status',
          content: <Lozenge appearance={statusAppearance(row.status)}>{statusText(row.status)}</Lozenge>,
        },
        { key: 'units', content: `${row.unitsCounted} of ${row.shippedUnits}` },
        { key: 'multiple', content: times(row.multiplier) },
        { key: 'investigation', content: investigationCell(row) },
        { key: 'hold', content: textOrDash(row.containment) },
        { key: 'safety', content: textOrDash(row.safety) },
        { key: 'plan', content: textOrDash(row.plan) },
        { key: 'money', content: moneyLine(row) },
        {
          key: 'pack',
          content: row.canPack ? (
            <Stack space="space.050">
              <Button isDisabled={busy === row.lotId} onClick={() => download(row.lotId)}>
                {`Download evidence pack for ${row.lotId}`}
              </Button>
              {pack.href ? <Link href={pack.href} openNewTab>{pack.filename}</Link> : null}
              {pack.error ? <ErrorMessage>{pack.error}</ErrorMessage> : null}
            </Stack>
          ) : '—',
        },
      ],
    };
  });

  const showEmpty = !loading && !error && lots.length === 0;

  return (
    <Stack space="space.200">
      <Heading as="h1">Lots</Heading>
      <Text>A suspected lot is not a confirmed defect.</Text>
      {error ? <ErrorMessage>{error}</ErrorMessage> : null}
      <DynamicTable
        label="Lots"
        isLoading={loading}
        head={{ cells: HEAD }}
        rows={rows}
        emptyView={showEmpty ? <EmptyLots /> : undefined}
      />
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
