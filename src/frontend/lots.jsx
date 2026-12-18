import React, { useEffect, useRef, useState } from 'react';
import ForgeReconciler, {
  Box,
  Button,
  DynamicTable,
  EmptyState,
  ErrorMessage,
  Heading,
  Inline,
  Link,
  LinkButton,
  Lozenge,
  SectionMessage,
  Spinner,
  Stack,
  Text,
  xcss,
} from '@forge/react';
import { invoke, router } from '@forge/bridge';

const card = xcss({
  backgroundColor: 'elevation.surface.raised',
  padding: 'space.200',
  borderColor: 'color.border',
  borderWidth: 'border.width',
  borderStyle: 'solid',
  borderRadius: 'radius.medium',
});

const HEAD = {
  cells: [
    { key: 'lot', content: 'Lot', width: 18 },
    { key: 'status', content: 'Status', width: 12 },
    { key: 'units', content: 'Units', width: 14 },
    { key: 'estimates', content: 'Estimates', width: 20 },
    { key: 'source', content: 'Supplier', width: 20 },
    { key: 'hold', content: 'Hold', width: 16 },
  ],
};

export function signalAppearance(status) {
  if (status === 'SUSPECTED') return 'moved';
  if (status === 'NORMAL') return 'success';
  return 'default';
}

function signalLabel(status) {
  if (status === 'SUSPECTED') return 'Suspected';
  if (status === 'NORMAL') return 'Normal';
  if (status === 'INSUFFICIENT_DATA') return 'Insufficient data';
  return 'Unknown';
}

function formatCount(value) {
  const amount = Number(value);
  if (!Number.isFinite(amount)) return '0';
  return amount.toLocaleString('en-US');
}

function formatTimes(value) {
  return typeof value === 'number' && Number.isFinite(value) ? `${value.toFixed(1)}×` : '';
}

function formatExpected(value) {
  const amount = Number(value);
  if (!Number.isFinite(amount)) return '0';
  const nearest = Math.round(amount);
  if (Math.abs(amount - nearest) <= 1e-9 * Math.max(1, Math.abs(nearest))) return String(nearest);
  return amount.toFixed(4).replace(/0+$/, '').replace(/\.$/, '');
}

function sharedBatchLine(batch) {
  const reports = Number(batch.n) === 1 ? '1 report' : `${formatCount(batch.n)} reports`;
  const times = formatTimes(batch.multiplier);
  const rate = `${reports} against ${formatExpected(batch.expectedCount)} expected${times ? `, ${times}` : ''}`;
  const name = `${shown(batch.componentLot, 'Part batch')} from ${shown(batch.supplier, 'the supplier')}`;
  if (batch.countsOnly) return `${name}. Counts only. ${rate}.`;
  const lotIds = (batch.lotIds || []).join(', ');
  const alone = (batch.atRiskLotIds || []).length
    ? ` ${(batch.atRiskLotIds || []).join(', ')} not suspicious alone.`
    : '';
  return `${name}. Lots ${lotIds}. ${rate}.${alone}`;
}

function shown(value, fallback) {
  if (value === undefined || value === null) return fallback;
  const text = String(value).trim();
  if (!text || text === 'undefined' || text === 'null') return fallback;
  return text;
}

function moneyText(value) {
  return shown(value, '$0');
}

function plainError(error) {
  const text = error instanceof Error ? error.message : String(error ?? '');
  if (!text || text === 'undefined' || text === 'null') return 'Something went wrong. Try again.';
  return text;
}

function LoadingLine() {
  return (
    <Inline space="space.100" alignBlock="center">
      <Spinner size="small" label="Loading…" />
      <Text>Loading…</Text>
    </Inline>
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

function OpenSetup() {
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
  if (href) return <LinkButton href={href} appearance="primary">Open setup</LinkButton>;
  return (
    <Button appearance="primary" onClick={() => router.navigate({ target: 'module', moduleKey: 'bs-setup' })}>
      Open setup
    </Button>
  );
}

function investigationNode(row) {
  if (row.investigationKey) return <Link href={`/browse/${row.investigationKey}`}>{`Open ${row.investigationKey}`}</Link>;
  if (row.investigationRestricted) return <Text>Restricted</Text>;
  return <Text>Not opened</Text>;
}

export function moneyIsZero(value) {
  const text = shown(value, '$0').replace(/,/g, '');
  const match = /-?\d+(?:\.\d+)?/.exec(text);
  if (!match) return true;
  const amount = Number(match[0]);
  return !Number.isFinite(amount) || amount === 0;
}

export function estimateLinesText(money) {
  const figures = money || {};
  const lines = [
    `Proposed ${moneyText(figures.proposed)}`,
    `Applied ${moneyText(figures.applied)}`,
    `Realised ${moneyText(figures.realisedEstimate)}`,
  ];
  if (!moneyIsZero(figures.underReview)) {
    lines.push(`Under review estimate ${moneyText(figures.underReview)}`);
  }
  return lines;
}

function estimateLines(money) {
  return (
    <Stack space="space.050">
      {estimateLinesText(money).map((line) => (
        <Text key={line}>{line}</Text>
      ))}
    </Stack>
  );
}

export function needsEvidenceText(items) {
  const serials = (Array.isArray(items) ? items : [])
    .map((item) => (item && typeof item.serial === 'string' ? item.serial.trim() : ''))
    .filter((serial) => serial && serial !== 'undefined' && serial !== 'null');
  const count = serials.length;
  if (count === 0) return '';
  const noun = count === 1 ? 'unit needs' : 'units need';
  const head = `${formatCount(count)} ${noun} evidence`;
  const first = serials.slice(0, 5);
  const rest = count - first.length;
  const tail = rest > 0 ? `${first.join(', ')}, and ${formatCount(rest)} more` : first.join(', ');
  return `${head}: ${tail}.`;
}

export function holdLine(value) {
  const text = shown(value, 'No hold');
  return `Hold: ${text.charAt(0).toLowerCase()}${text.slice(1)}`;
}

export function safetyLine(value) {
  return `Safety: ${shown(value, 'Not assessed').toLowerCase()}`;
}

function pairLines(primary, secondary) {
  return (
    <Stack space="space.050">
      <Text>{primary}</Text>
      <Text size="small" color="color.text.subtle">{secondary}</Text>
    </Stack>
  );
}

function LotDetail({ row, pack, busy, onDownload }) {
  if (row.partial) {
    return (
      <Text>
        {`You can see ${formatCount(row.visible)} of ${formatCount(row.total)} requests. The hold, the plan, and the evidence pack stay hidden until you can open every request in the lot.`}
      </Text>
    );
  }
  const needsEvidence = needsEvidenceText(row.needsEvidence);
  return (
    <Stack space="space.100">
      <Fact label="Investigation">{investigationNode(row)}</Fact>
      {needsEvidence ? <Text>{needsEvidence}</Text> : null}
      {row.canPack ? (
        <Stack space="space.100">
          <Inline space="space.100" alignBlock="center" shouldWrap>
            <Button isDisabled={!!busy} onClick={() => onDownload(row.lotId)}>
              {`Download evidence pack for ${row.lotId}`}
            </Button>
            {busy === row.lotId ? <LoadingLine /> : null}
          </Inline>
          {pack.href ? <Link href={pack.href} openNewTab>{shown(pack.filename, 'Open evidence pack')}</Link> : null}
          {pack.error ? <ErrorMessage>{pack.error}</ErrorMessage> : null}
        </Stack>
      ) : null}
      {!row.canPack && row.status === 'SUSPECTED' && row.investigationRestricted ? (
        <Text>The evidence pack stays hidden until you can open the investigation.</Text>
      ) : null}
    </Stack>
  );
}

const App = () => {
  const [lots, setLots] = useState([]);
  const [batches, setBatches] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const [packs, setPacks] = useState({});
  const busyRef = useRef('');

  useEffect(() => {
    let live = true;
    invoke('bsLots').then((result) => {
      if (!live) return;
      setLots(result && Array.isArray(result.lots) ? result.lots : []);
      setBatches(result && Array.isArray(result.sharedBatches) ? result.sharedBatches : []);
    }).catch((err) => {
      if (!live) return;
      setError(plainError(err));
    }).finally(() => {
      if (live) setLoading(false);
    });
    return () => {
      live = false;
    };
  }, []);

  const download = async (lotId) => {
    if (busyRef.current) return;
    busyRef.current = lotId;
    setBusy(lotId);
    setPacks((current) => ({ ...current, [lotId]: {} }));
    try {
      const result = await invoke('bsEvidencePack', { lotId });
      if (result && result.ok && result.href) {
        setPacks((current) => ({
          ...current,
          [lotId]: { href: result.href, filename: result.filename || 'Open evidence pack' },
        }));
      } else {
        const message = result && result.error ? shown(result.error, 'The pack was not created.') : 'The pack was not created.';
        setPacks((current) => ({ ...current, [lotId]: { error: message } }));
      }
    } catch (err) {
      setPacks((current) => ({ ...current, [lotId]: { error: plainError(err) } }));
    } finally {
      busyRef.current = '';
      setBusy('');
    }
  };

  const rows = lots.flatMap((row) => {
    const main = row.partial
      ? [
        { key: 'lot', content: <Text weight="medium">{shown(row.lotId, 'Lot')}</Text> },
        { key: 'status', content: <Lozenge appearance="default">Partial view</Lozenge> },
        { key: 'units', content: `${formatCount(row.visible)} of ${formatCount(row.total)}` },
        { key: 'estimates', content: '—' },
        { key: 'source', content: '—' },
        { key: 'hold', content: '—' },
      ]
      : [
        {
          key: 'lot',
          content: (
            <Stack space="space.050">
              <Text weight="medium">{shown(row.lotId, 'Lot')}</Text>
              <Text size="small" color="color.text.subtle">{shown(row.product, 'Product not recorded')}</Text>
              <Text size="small">{shown(row.plan, 'Nothing to approve')}</Text>
            </Stack>
          ),
        },
        {
          key: 'status',
          content: <Lozenge appearance={signalAppearance(row.status)}>{signalLabel(row.status)}</Lozenge>,
        },
        {
          key: 'units',
          content: (
            <Stack space="space.050">
              <Text>{`${formatCount(row.unitsCounted)} of ${formatCount(row.shippedUnits)}`}</Text>
              <Text size="small" color="color.text.subtle">
                {formatTimes(row.multiplier) ? `${formatTimes(row.multiplier)} expected` : 'No rate yet'}
              </Text>
            </Stack>
          ),
        },
        { key: 'estimates', content: estimateLines(row.money) },
        {
          key: 'source',
          content: pairLines(shown(row.supplier, 'No supplier'), `Component ${shown(row.componentLot, 'not recorded')}`),
        },
        {
          key: 'hold',
          content: pairLines(holdLine(row.containment), safetyLine(row.safety)),
        },
      ];
    return [
      {
        key: row.lotId,
        isHighlighted: !row.partial && row.status === 'SUSPECTED',
        cells: main,
      },
      {
        key: `${row.lotId}-detail`,
        cells: [{
          key: 'detail',
          colSpan: 6,
          content: (
            <LotDetail
              row={row}
              pack={packs[row.lotId] || {}}
              busy={busy}
              onDownload={download}
            />
          ),
        }],
      },
    ];
  });

  const showEmpty = !loading && !error && lots.length === 0;

  return (
    <Stack space="space.300">
      <Stack space="space.100">
        <Text>A suspected lot is not a confirmed defect.</Text>
        {loading ? <LoadingLine /> : null}
        {error ? (
          <SectionMessage appearance="error" title="Couldn't load lots">
            <Text>{error}</Text>
          </SectionMessage>
        ) : null}
      </Stack>
      {!loading && batches.length > 0 ? (
        <Box xcss={card}>
          <Stack space="space.100">
            <Heading as="h2" size="small">Shared part batches</Heading>
            <Text>Suspected signal, not a confirmed defect.</Text>
            {batches.map((batch) => (
              <Text key={`${batch.supplier || ''}\0${batch.componentLot || ''}`}>{sharedBatchLine(batch)}</Text>
            ))}
          </Stack>
        </Box>
      ) : null}
      <Box xcss={card}>
        <Stack space="space.100">
          <Heading as="h2" size="small">Current lots</Heading>
          <DynamicTable
            label="Lots"
            isLoading={loading}
            loadingSpinnerSize="small"
            isFixedSize
            head={HEAD}
            rows={rows}
            emptyView={showEmpty ? (
              <EmptyState
                header="No lots yet"
                headingLevel={3}
                width="narrow"
                description="Load lots from setup. Import a lot file, or start a demo run, and this table fills in."
                primaryAction={<OpenSetup />}
              />
            ) : undefined}
          />
        </Stack>
      </Box>
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
