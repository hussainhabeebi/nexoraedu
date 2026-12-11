/** Spreadsheet helpers for imports: read Excel (.xlsx) / CSV / TSV / pasted cells, find the header row, auto-map columns. */

export type Sheet = { name: string; rows: string[][] };
export type Table = { columns: string[]; rows: { row: number; cells: string[] }[]; headerRow: number | null };

export const MAX_IMPORT_BYTES = 10 * 1024 * 1024;

function cellText(v: unknown): string {
  if (v == null) return '';
  if (v instanceof Date) return isNaN(v.getTime()) ? '' : v.toISOString().slice(0, 10);
  if (typeof v === 'number') {
    if (!isFinite(v)) return '';
    // Phone numbers stored as numbers: avoid 9.19847E+11 / trailing .0
    return Number.isInteger(v) ? BigInt(Math.round(v)).toString() : String(v);
  }
  if (typeof v === 'boolean') return v ? 'Yes' : 'No';
  return String(v).replace(/ /g, ' ').trim();
}

/** Delimited text (CSV/TSV/semicolon) → rows. Handles quotes, escaped quotes, CRLF and a BOM. */
export function parseDelimited(text: string, delim?: string): string[][] {
  text = text.replace(/^﻿/, '');
  if (!delim) {
    const first = text.split(/\r?\n/).find((l) => l.trim()) ?? '';
    const count = (d: string) => first.split(d).length - 1;
    delim = ['\t', ',', ';', '|'].sort((a, b) => count(b) - count(a))[0];
    if (!count(delim)) delim = ',';
  }
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') (cell += '"'), i++;
      else if (c === '"') q = false;
      else cell += c;
    } else if (c === '"' && cell.trim() === '') (q = true), (cell = '');
    else if (c === delim) row.push(cell.trim()), (cell = '');
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell.trim()), rows.push(row), (row = []), (cell = '');
    } else cell += c;
  }
  if (cell || row.length) row.push(cell.trim()), rows.push(row);
  return rows;
}

/** Read an uploaded file into sheets. Excel is parsed in the browser; nothing is uploaded until import. */
export async function readSpreadsheet(file: File): Promise<Sheet[]> {
  const ext = file.name.toLowerCase().split('.').pop() ?? '';
  if (file.size > MAX_IMPORT_BYTES) throw new Error('This file is larger than 10 MB. Split it into smaller files.');
  if (ext === 'xls') throw new Error('Old Excel (.xls) files are not supported. In Excel choose File → Save As → "Excel Workbook (.xlsx)" or "CSV", then upload again.');
  if (ext === 'xlsx' || ext === 'xlsm' || file.type.includes('spreadsheetml')) {
    const { default: readXlsx } = await import('read-excel-file/browser');
    let sheets: { sheet: string; data: unknown[][] }[];
    try {
      sheets = (await readXlsx(file)) as any;
    } catch {
      throw new Error('This Excel file could not be read. Check it opens in Excel, or save it as CSV and try again.');
    }
    return sheets.map((s) => ({ name: s.sheet, rows: s.data.map((r) => r.map(cellText)) })).filter((s) => s.rows.some((r) => r.some(Boolean)));
  }
  if (['csv', 'tsv', 'txt'].includes(ext) || file.type.startsWith('text/')) {
    return [{ name: file.name, rows: parseDelimited(await file.text(), ext === 'tsv' ? '\t' : undefined) }];
  }
  throw new Error('Upload an Excel (.xlsx) or CSV file.');
}

// ───────────── Field matching ─────────────

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '');

export type FieldDef = { key: string; label: string; required?: boolean; hint?: string; synonyms: string[] };

/** Choose the header row: the row among the first 10 that matches the most known column names. */
export function toTable(rows: string[][], fields: FieldDef[], header: 'auto' | 'yes' | 'no' = 'auto'): Table {
  const syn = new Set(fields.flatMap((f) => [f.key, f.label, ...f.synonyms].map(norm)));
  const score = (r: string[]) => r.filter((c) => c && syn.has(norm(c))).length;
  let headerRow: number | null = null;
  if (header !== 'no') {
    let best = -1, bestScore = 0;
    rows.slice(0, 10).forEach((r, i) => { const s = score(r); if (s > bestScore) (best = i), (bestScore = s); });
    if (best >= 0) headerRow = best;
    else if (header === 'yes') headerRow = rows.findIndex((r) => r.some(Boolean));
    else {
      // No recognised names: treat the first row as a header only if it has no phone-like or email-like values.
      const first = rows.findIndex((r) => r.some(Boolean));
      if (first >= 0 && !rows[first].some((c) => /\d{7,}/.test(c.replace(/\D/g, '')) || c.includes('@'))) headerRow = first;
    }
  }
  const width = Math.max(0, ...rows.map((r) => r.length));
  const letters = (i: number): string => (i >= 26 ? letters(Math.floor(i / 26) - 1) : '') + String.fromCharCode(65 + (i % 26));
  const used = new Map<string, number>();
  const columns = Array.from({ length: width }, (_, i) => {
    let name = (headerRow != null && rows[headerRow][i]) || `Column ${letters(i)}`;
    const n = used.get(name) ?? 0;
    used.set(name, n + 1);
    if (n) name = `${name} (${n + 1})`;
    return name;
  });
  const body = rows
    .map((cells, i) => ({ row: i + 1, cells }))
    .filter((r, i) => (headerRow == null || i > headerRow) && r.cells.some((c) => c));
  return { columns, rows: body, headerRow };
}

/** Best column for each field: exact synonym match first, then "contains". Each column is used once. */
export function autoMap(columns: string[], fields: FieldDef[]): Record<string, number | null> {
  const cands: { field: string; col: number; score: number }[] = [];
  fields.forEach((f) => {
    const keys = [f.key, f.label, ...f.synonyms].map(norm);
    columns.forEach((c, col) => {
      const n = norm(c);
      if (!n) return;
      if (keys.includes(n)) cands.push({ field: f.key, col, score: 3 });
      else if (keys.some((k) => k.length >= 4 && (n.includes(k) || (n.length >= 4 && k.includes(n))))) cands.push({ field: f.key, col, score: 1 });
    });
  });
  cands.sort((a, b) => b.score - a.score);
  const out: Record<string, number | null> = Object.fromEntries(fields.map((f) => [f.key, null]));
  const taken = new Set<number>();
  for (const c of cands) if (out[c.field] == null && !taken.has(c.col)) (out[c.field] = c.col), taken.add(c.col);
  return out;
}

/** Quote a value for CSV (Excel opens UTF-8 CSV with a BOM correctly). */
export function toCsvFile(header: string[], rows: (string | number | null | undefined)[][]): Blob {
  const q = (v: unknown) => { const s = v == null ? '' : String(v); return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  return new Blob(['﻿' + [header, ...rows].map((r) => r.map(q).join(',')).join('\r\n')], { type: 'text/csv;charset=utf-8' });
}

export function saveBlob(blob: Blob, name: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

/** Last 10 digits — used to spot the same number repeated within a file. */
export const phoneKey = (p: string) => p.replace(/\D/g, '').slice(-10);

/** For files without recognisable headers: guess phone / email / name columns from their values. */
export function guessByContent(table: Table, map: Record<string, number | null>): Record<string, number | null> {
  const out = { ...map };
  const taken = new Set(Object.values(out).filter((v) => v != null) as number[]);
  const sample = table.rows.slice(0, 50);
  const share = (col: number, test: (v: string) => boolean) => {
    const vals = sample.map((r) => r.cells[col] ?? '').filter(Boolean);
    return vals.length ? vals.filter(test).length / vals.length : 0;
  };
  const pick = (key: string, test: (v: string) => boolean) => {
    if (!(key in out) || out[key] != null) return;
    const best = table.columns.map((_, i) => i).filter((i) => !taken.has(i)).map((i) => ({ i, s: share(i, test) })).sort((a, b) => b.s - a.s)[0];
    if (best && best.s >= 0.6) (out[key] = best.i), taken.add(best.i);
  };
  pick('phone', (v) => { const d = v.replace(/\D/g, ''); return d.length >= 10 && d.length <= 15 && !/[a-z]/i.test(v); });
  pick('email', (v) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v));
  pick('name', (v) => /[a-z]{2}/i.test(v) && !v.includes('@') && v.replace(/\D/g, '').length < 4);
  return out;
}
