import { strictIso, validateLots, type Lot } from '../core/index';

export type ImportResult = { ok: true; count: number } | { ok: false; errors: string[] };

const REQUIRED = [
  'lotId',
  'revision',
  'product',
  'componentFamily',
  'shippedUnits',
  'shipStart',
  'baselineRatePerWindow',
  'windowDays',
  'faultCodes',
  'unitReplacementCents',
  'fieldKitCents',
  'effectiveDate',
] as const;

function parseCsv(text: string): { ok: true; rows: string[][] } | { ok: false; error: string } {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quote = false;
  let line = 1;
  let quoteLine = 1;
  const src = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quote) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else {
          quote = false;
        }
      } else {
        if (ch === '\n') line += 1;
        else if (ch === '\r') {
          line += 1;
          if (src[i + 1] === '\n') {
            cell += '\r\n';
            i += 1;
            continue;
          }
        }
        cell += ch;
      }
      continue;
    }
    if (ch === '"') {
      quote = true;
      quoteLine = line;
      continue;
    }
    if (ch === ',') {
      row.push(cell);
      cell = '';
      continue;
    }
    if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i += 1;
      line += 1;
      row.push(cell);
      cell = '';
      if (row.some((value) => value.trim().length > 0)) rows.push(row);
      row = [];
      continue;
    }
    cell += ch;
  }
  if (quote) return { ok: false, error: `Line ${quoteLine} has an unclosed quote` };
  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    if (row.some((value) => value.trim().length > 0)) rows.push(row);
  }
  return { ok: true, rows };
}

function headerIndex(header: string[]): Map<string, number> {
  const index = new Map<string, number>();
  header.forEach((name, i) => {
    const key = name.trim();
    if (key && !index.has(key)) index.set(key, i);
  });
  return index;
}

function cell(cols: Map<string, number>, row: string[], name: string): string {
  const at = cols.get(name);
  if (at === undefined) return '';
  return (row[at] ?? '').trim();
}

function positive(value: string): number | undefined {
  if (!/^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(value)) return undefined;
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return undefined;
  return n;
}

function positiveInt(value: string): number | undefined {
  if (!/^[1-9]\d*$/.test(value)) return undefined;
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n <= 0) return undefined;
  return n;
}

function cents(value: string): number | undefined {
  if (!/^(?:0|[1-9]\d*)$/.test(value)) return undefined;
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < 0) return undefined;
  return n;
}

function countRule(value: string): Lot['countRule'] | undefined {
  if (!value) return undefined;
  if (value.toLowerCase() === 'all') return { all: true };
  const codes = value.split(/[|;]/).map((part) => part.trim()).filter((part) => part.length > 0);
  if (codes.length === 0) return undefined;
  return { faultCodes: codes };
}

export function parseLotsCsv(
  text: string,
  meta: { importedBy: string; importedAt: string },
): { ok: true; lots: Lot[] } | { ok: false; errors: string[] } {
  const parsed = parseCsv(text);
  if (!parsed.ok) return { ok: false, errors: [parsed.error] };
  const table = parsed.rows;
  if (table.length === 0) return { ok: false, errors: ['CSV has no header row'] };
  const header = table[0] ?? [];
  const cols = headerIndex(header);
  const missing = REQUIRED.filter((name) => !cols.has(name));
  if (missing.length > 0) return { ok: false, errors: [`Missing column ${missing.join(', ')}`] };

  const errors: string[] = [];
  const lots: Lot[] = [];
  for (let i = 1; i < table.length; i++) {
    const row = table[i] ?? [];
    const line = i + 1;
    const lotId = cell(cols, row, 'lotId');
    const revision = cell(cols, row, 'revision');
    const product = cell(cols, row, 'product');
    const componentFamily = cell(cols, row, 'componentFamily');
    const shippedUnits = positiveInt(cell(cols, row, 'shippedUnits'));
    const shipStart = strictIso(cell(cols, row, 'shipStart'));
    const baseline = positive(cell(cols, row, 'baselineRatePerWindow'));
    const windowDays = positiveInt(cell(cols, row, 'windowDays'));
    const rule = countRule(cell(cols, row, 'faultCodes'));
    const unitReplacementCents = cents(cell(cols, row, 'unitReplacementCents'));
    const fieldKitCents = cents(cell(cols, row, 'fieldKitCents'));
    const effectiveDate = strictIso(cell(cols, row, 'effectiveDate'));
    const rowErrors: string[] = [];
    if (!lotId) rowErrors.push('lotId is required');
    if (!revision) rowErrors.push('revision is required');
    if (!product) rowErrors.push('product is required');
    if (!componentFamily) rowErrors.push('componentFamily is required');
    if (shippedUnits === undefined) rowErrors.push('shippedUnits must be > 0');
    if (!shipStart) rowErrors.push('shipStart is not a date');
    if (baseline === undefined) rowErrors.push('baselineRatePerWindow must be > 0');
    if (windowDays === undefined) rowErrors.push('windowDays must be > 0');
    if (!rule) rowErrors.push('faultCodes is required');
    if (unitReplacementCents === undefined) rowErrors.push('unitReplacementCents must be a number >= 0');
    if (fieldKitCents === undefined) rowErrors.push('fieldKitCents must be a number >= 0');
    if (!effectiveDate) rowErrors.push('effectiveDate is not a date');
    if (rowErrors.length > 0) {
      for (const message of rowErrors) errors.push(`Row ${line}: ${message}`);
      continue;
    }
    const shipEnd = cell(cols, row, 'shipEnd');
    const serialPrefix = cell(cols, row, 'serialPrefix');
    const serialFrom = cell(cols, row, 'serialFrom');
    const serialTo = cell(cols, row, 'serialTo');
    const source = cell(cols, row, 'source') || 'csv';
    const lot: Lot = {
      lotId,
      revision,
      product,
      componentFamily,
      shippedUnits: shippedUnits!,
      shipStart: shipStart!,
      baselineRatePerWindow: baseline!,
      windowDays: windowDays!,
      countRule: rule!,
      unitReplacementCents: unitReplacementCents!,
      fieldKitCents: fieldKitCents!,
      source,
      effectiveDate: effectiveDate!,
      importedBy: meta.importedBy,
      importedAt: meta.importedAt,
    };
    if (serialPrefix) lot.serialPrefix = serialPrefix;
    if (serialFrom) lot.serialFrom = serialFrom;
    if (serialTo) lot.serialTo = serialTo;
    const supplier = cell(cols, row, 'supplier');
    const componentLot = cell(cols, row, 'componentLot');
    if (supplier) lot.supplier = supplier;
    if (componentLot) lot.componentLot = componentLot;
    if (shipEnd) {
      const end = strictIso(shipEnd);
      if (!end) errors.push(`Row ${line}: shipEnd is not a date`);
      else lot.shipEnd = end;
    }
    lots.push(lot);
  }
  if (lots.length === 0 && errors.length === 0) errors.push('CSV has no lot rows');
  if (errors.length > 0) return { ok: false, errors };
  const check = validateLots(lots);
  if (!check.ok) return { ok: false, errors: check.errors };
  return { ok: true, lots };
}

export async function importLots(
  text: string,
  accountId: string,
  nowIso: string,
  deps: {
    putLot(lot: Lot): Promise<void>;
    listCurrentLots?: () => Promise<Lot[]>;
  },
): Promise<ImportResult> {
  const parsed = parseLotsCsv(text, { importedBy: accountId, importedAt: nowIso });
  if (!parsed.ok) return parsed;
  if (deps.listCurrentLots) {
    const existing = await deps.listCurrentLots();
    const replaced = new Set(parsed.lots.map((lot) => lot.lotId));
    const merged = [...existing.filter((lot) => !replaced.has(lot.lotId)), ...parsed.lots];
    const check = validateLots(merged);
    if (!check.ok) return { ok: false, errors: check.errors };
  }
  for (const lot of parsed.lots) await deps.putLot(lot);
  return { ok: true, count: parsed.lots.length };
}
