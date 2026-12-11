/** Lead import wizard: Excel/CSV/paste → map columns → check (dry run) → import with progress → report. */
import { useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, ArrowLeft, ArrowRight, Check, CheckCircle2, ClipboardPaste, Copy, Download, FileSpreadsheet, RefreshCw, Sparkles, Upload, X, XCircle } from 'lucide-react';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { useCourses, useMasters, useStaff } from '@/lib/hooks';
import { autoMap, guessByContent, parseDelimited, phoneKey, readSpreadsheet, saveBlob, toCsvFile, toTable, type FieldDef, type Sheet, type Table } from '@/lib/sheet';
import { cx, Modal, Spinner } from '@/components/ui';

const FIELDS: FieldDef[] = [
  { key: 'name', label: 'Name', required: true, hint: 'Full name, or first name if you also map Last name', synonyms: ['full name', 'fullname', 'student name', 'lead name', 'candidate name', 'candidate', 'contact name', 'customer name', 'first name', 'firstname', 'applicant', 'applicant name', 'enquirer', 'student'] },
  { key: 'last_name', label: 'Last name', hint: 'Joined to the name', synonyms: ['surname', 'last name', 'lastname', 'family name'] },
  { key: 'phone', label: 'Phone / WhatsApp', required: true, hint: '10-digit Indian numbers get +91', synonyms: ['phone', 'mobile', 'mobile no', 'mobile number', 'phone number', 'phone no', 'contact', 'contact no', 'contact number', 'whatsapp', 'whatsapp number', 'whatsapp no', 'cell', 'tel', 'telephone', 'number', 'ph'] },
  { key: 'email', label: 'Email', synonyms: ['email', 'e-mail', 'email id', 'email address', 'mail', 'mail id'] },
  { key: 'course', label: 'Course', hint: 'Matched to a course by code or name', synonyms: ['course', 'course interested', 'interested course', 'course name', 'program', 'programme', 'interested in', 'course interest', 'stream'] },
  { key: 'source', label: 'Source', hint: 'Matched to your lead sources', synonyms: ['source', 'lead source', 'channel', 'medium', 'utm source', 'campaign', 'platform'] },
  { key: 'city', label: 'City', synonyms: ['city', 'location', 'place', 'town', 'district', 'area'] },
  { key: 'notes', label: 'Notes', synonyms: ['notes', 'note', 'remarks', 'remark', 'comments', 'comment', 'message', 'description', 'query', 'requirement'] },
  { key: 'owner', label: 'Counselor', hint: 'Counselor name or email', synonyms: ['owner', 'counselor', 'counsellor', 'assigned to', 'assignee', 'executive', 'agent', 'sales person', 'salesperson', 'lead owner'] },
];
const CHUNK_CHECK = 500;
const CHUNK_IMPORT = 100;

type Status = 'ready' | 'duplicate' | 'created' | 'skipped' | 'merged' | 'error' | 'infile';
type Result = { status: Status; message?: string; warnings?: string[]; leadId?: string; code?: string };
type Item = { row: number; data: Record<string, string>; result?: Result; excluded?: boolean; edited?: boolean };
type Step = 'upload' | 'map' | 'review' | 'import';

const TONE: Record<Status, string> = {
  ready: 'bg-emerald-50 text-emerald-700 ring-emerald-200', created: 'bg-emerald-50 text-emerald-700 ring-emerald-200', merged: 'bg-sky-50 text-sky-700 ring-sky-200',
  duplicate: 'bg-amber-50 text-amber-800 ring-amber-200', skipped: 'bg-slate-100 text-slate-600 ring-slate-200', infile: 'bg-slate-100 text-slate-600 ring-slate-200', error: 'bg-rose-50 text-rose-700 ring-rose-200',
};
const LABEL: Record<Status, string> = { ready: 'Ready', created: 'Created', merged: 'Merged', duplicate: 'Already in CRM', skipped: 'Skipped', infile: 'Repeated in file', error: 'Needs fixing' };

export default function LeadImport({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { can, user } = useAuth();
  const nav = useNavigate();
  const qc = useQueryClient();
  const courses = useCourses();
  const sources = useMasters('lead_source');
  const staff = useStaff('counselor');
  const fileRef = useRef<HTMLInputElement>(null);
  const cancelRef = useRef(false);

  const [step, setStep] = useState<Step>('upload');
  const [reading, setReading] = useState(false);
  const [drag, setDrag] = useState(false);
  const [pasting, setPasting] = useState(false);
  const [paste, setPaste] = useState('');
  const [fileName, setFileName] = useState('');
  const [sheets, setSheets] = useState<Sheet[]>([]);
  const [sheetIdx, setSheetIdx] = useState(0);
  const [header, setHeader] = useState<'auto' | 'yes' | 'no'>('auto');
  const [map, setMap] = useState<Record<string, number | null>>({});
  const [autoMapped, setAutoMapped] = useState<Set<string>>(new Set());
  const [opts, setOpts] = useState({ source: 'import', courseId: '', assign: 'auto' as 'auto' | 'me' | 'user' | 'column', ownerId: '', duplicates: 'skip' as 'skip' | 'merge' });
  const [items, setItems] = useState<Item[]>([]);
  const [busy, setBusy] = useState<{ label: string; done: number; total: number } | null>(null);
  const [filter, setFilter] = useState<'all' | Status | 'warn'>('all');
  const [startedAt, setStartedAt] = useState<string>('');
  const [finished, setFinished] = useState(false);

  const table: Table | null = useMemo(() => (sheets[sheetIdx] ? toTable(sheets[sheetIdx].rows, FIELDS, header) : null), [sheets, sheetIdx, header]);

  const reset = () => {
    setStep('upload'); setSheets([]); setItems([]); setFileName(''); setPaste(''); setPasting(false); setHeader('auto'); setFilter('all'); setFinished(false); setBusy(null);
  };
  const close = () => {
    if (busy && step === 'import' && !finished && !confirm('Stop the import? Rows already imported stay in the CRM.')) return;
    cancelRef.current = true;
    reset();
    onClose();
  };

  // ───────── Step 1: read ─────────
  const loadSheets = (name: string, s: Sheet[]) => {
    const withData = s.filter((x) => x.rows.some((r) => r.some(Boolean)));
    if (!withData.length) return toast.error('No rows found in this file.');
    setFileName(name);
    setSheets(withData);
    // Prefer the sheet whose header looks most like a lead list
    const best = withData.map((x, i) => ({ i, n: Object.values(autoMap(toTable(x.rows, FIELDS).columns, FIELDS)).filter((v) => v != null).length })).sort((a, b) => b.n - a.n)[0];
    pickSheet(withData, best?.i ?? 0, 'auto');
  };
  const pickSheet = (s: Sheet[], i: number, h: 'auto' | 'yes' | 'no') => {
    setSheetIdx(i);
    setHeader(h);
    const t = toTable(s[i].rows, FIELDS, h);
    if (t.rows.length > 5000) toast.warning(`This sheet has ${t.rows.length.toLocaleString()} rows — only the first 5,000 will be imported. Split larger lists into several files.`);
    const m = guessByContent(t, autoMap(t.columns, FIELDS));
    setMap(m);
    setAutoMapped(new Set(Object.entries(m).filter(([, v]) => v != null).map(([k]) => k)));
    if (m.owner != null && can('leads:assign')) setOpts((o) => ({ ...o, assign: 'column' }));
    setStep('map');
  };
  const onFile = async (file?: File | null) => {
    if (!file) return;
    setReading(true);
    try {
      loadSheets(file.name, await readSpreadsheet(file));
    } catch (e: any) {
      toast.error(e.message);
    } finally {
      setReading(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  };
  const onPaste = () => {
    const rows = parseDelimited(paste);
    if (!rows.some((r) => r.filter(Boolean).length >= 1)) return toast.error('Paste at least one row.');
    loadSheets('Pasted rows', [{ name: 'Pasted rows', rows }]);
  };
  const template = () => saveBlob(toCsvFile(['Name', 'Phone', 'Email', 'Course', 'Source', 'City', 'Notes', 'Counselor'], [
    ['Asha Menon', '9876543210', 'asha@example.com', courses.data?.items?.[0]?.name ?? 'Full Stack Development', 'Website', 'Kochi', 'Prefers weekend batch', ''],
    ['Rahul K', '+91 98470 12345', '', '', 'Education fair / event', 'Thrissur', '', ''],
  ]), 'lead-import-template.csv');

  // ───────── Step 2 → 3: build rows and dry-run ─────────
  const buildItems = (): Item[] => {
    if (!table) return [];
    return table.rows.slice(0, 5000).map((r) => ({
      row: r.row,
      data: Object.fromEntries(FIELDS.map((f) => [f.key, map[f.key] != null ? (r.cells[map[f.key]!] ?? '').trim() : ''])),
    }));
  };
  const payloadDefaults = () => ({
    source: opts.source || null,
    courseId: opts.courseId || null,
    assign: can('leads:assign') ? opts.assign : 'me',
    ownerId: opts.assign === 'user' ? opts.ownerId : null,
  });
  /** Mark rows repeated within the file (same last-10 phone digits or email) before talking to the server. */
  const markInFile = (list: Item[]) => {
    const seen = new Map<string, number>();
    return list.map((it) => {
      if (it.excluded) return it;
      const keys = [phoneKey(it.data.phone ?? ''), (it.data.email ?? '').toLowerCase()].filter((k) => k.length >= 5);
      const first = keys.map((k) => seen.get(k)).find((x) => x != null);
      if (first != null) return { ...it, result: { status: 'infile' as const, message: `Same phone/email as row ${first}` } };
      keys.forEach((k) => seen.set(k, it.row));
      return it.result?.status === 'infile' ? { ...it, result: undefined } : it;
    });
  };
  const runCheck = async (base: Item[]) => {
    let list = markInFile(base);
    const todo = list.filter((x) => !x.excluded && x.result?.status !== 'infile');
    setItems(list);
    setStep('review');
    setBusy({ label: 'Checking rows', done: 0, total: todo.length });
    try {
      const results = new Map<number, Result>();
      for (let i = 0; i < todo.length; i += CHUNK_CHECK) {
        const chunk = todo.slice(i, i + CHUNK_CHECK);
        const r = await api<{ report: (Result & { row: number })[] }>('/crm/leads/import', { body: { dryRun: true, duplicates: opts.duplicates, fileName, defaults: payloadDefaults(), rows: chunk.map((x) => ({ _row: x.row, ...x.data })) } });
        r.report.forEach((x) => results.set(x.row, x));
        setBusy({ label: 'Checking rows', done: Math.min(todo.length, i + CHUNK_CHECK), total: todo.length });
      }
      list = list.map((it) => (results.has(it.row) ? { ...it, result: results.get(it.row), edited: false } : it));
      setItems(list);
      const errs = list.filter((x) => !x.excluded && x.result?.status === 'error').length;
      setFilter(errs ? 'error' : 'all');
    } catch (e: any) {
      toast.error(e.message);
    } finally {
      setBusy(null);
    }
  };

  // ───────── Step 4: import ─────────
  const importable = (it: Item) => !it.excluded && (it.result?.status === 'ready' || (it.result?.status === 'duplicate' && opts.duplicates === 'merge'));
  const runImport = async () => {
    const todo = items.filter(importable);
    if (!todo.length) return;
    cancelRef.current = false;
    setStartedAt(new Date(Date.now() - 1000).toISOString());
    setStep('import');
    setFinished(false);
    setBusy({ label: 'Importing', done: 0, total: todo.length });
    const results = new Map<number, Result>();
    try {
      for (let i = 0; i < todo.length; i += CHUNK_IMPORT) {
        if (cancelRef.current) break;
        const chunk = todo.slice(i, i + CHUNK_IMPORT);
        const r = await api<{ report: (Result & { row: number })[] }>('/crm/leads/import', { body: { duplicates: opts.duplicates, fileName, defaults: payloadDefaults(), rows: chunk.map((x) => ({ _row: x.row, ...x.data })) } });
        r.report.forEach((x) => results.set(x.row, x));
        setItems((prev) => prev.map((it) => (results.has(it.row) ? { ...it, result: results.get(it.row) } : it)));
        setBusy({ label: 'Importing', done: Math.min(todo.length, i + CHUNK_IMPORT), total: todo.length });
      }
    } catch (e: any) {
      toast.error(`Import stopped: ${e.message}`);
    } finally {
      setBusy(null);
      setFinished(true);
      qc.invalidateQueries({ predicate: (q) => /^\/(crm|dashboard)/.test(String(q.queryKey[0] ?? '')) });
      const created = [...results.values()].filter((x) => x.status === 'created').length;
      if (created) toast.success(`${created.toLocaleString()} lead${created === 1 ? '' : 's'} imported`);
    }
  };

  // ───────── derived ─────────
  const counts = useMemo(() => {
    const c: Record<string, number> = { all: 0, warn: 0 };
    items.forEach((it) => {
      if (it.excluded) return;
      c.all++;
      const s = it.result?.status ?? 'ready';
      c[s] = (c[s] ?? 0) + 1;
      if (it.result?.warnings?.length) c.warn++;
    });
    return c;
  }, [items]);
  const toImport = items.filter(importable).length;
  const visible = useMemo(() => items.filter((it) => !it.excluded && (filter === 'all' || (filter === 'warn' ? !!it.result?.warnings?.length : it.result?.status === filter))), [items, filter]);
  const edit = (row: number, k: string, v: string) => setItems((p) => p.map((it) => (it.row === row ? { ...it, data: { ...it.data, [k]: v }, edited: true } : it)));
  const exclude = (row: number) => setItems((p) => p.map((it) => (it.row === row ? { ...it, excluded: true } : it)));
  const anyEdited = items.some((it) => it.edited && !it.excluded);

  const downloadReport = (only?: Status[]) => {
    const rows = items.filter((it) => !it.excluded && (!only || only.includes(it.result?.status ?? 'ready')));
    const cols = FIELDS.filter((f) => map[f.key] != null);
    saveBlob(toCsvFile(['Row', ...cols.map((c) => c.label), 'Result', 'Lead', 'Message'], rows.map((it) => [it.row, ...cols.map((c) => it.data[c.key]), LABEL[it.result?.status ?? 'ready'], it.result?.code ?? '', [it.result?.message, ...(it.result?.warnings ?? [])].filter(Boolean).join(' · ')])), `${fileName.replace(/\.[^.]+$/, '') || 'leads'}-${only ? 'to-fix' : 'import-report'}.csv`);
  };

  const sampleOf = (col: number | null) => (col == null || !table ? [] : table.rows.map((r) => r.cells[col]).filter(Boolean).slice(0, 3));
  const mappedCols = new Set(Object.values(map).filter((v) => v != null));
  const ignored = table?.columns.filter((_, i) => !mappedCols.has(i) && table.rows.some((r) => r.cells[i])) ?? [];
  const canCheck = map.name != null && map.phone != null && (opts.assign !== 'user' || !!opts.ownerId);
  const stepNo = { upload: 0, map: 1, review: 2, import: 3 }[step];

  // ───────── footer ─────────
  const footer = (() => {
    if (step === 'map') return (<>
      <button className="btn-secondary mr-auto" onClick={reset}><ArrowLeft className="h-4 w-4" /> Choose another file</button>
      <button className="btn-primary" disabled={!canCheck} onClick={() => runCheck(buildItems())}>Check {Math.min(5000, table?.rows.length ?? 0).toLocaleString()} rows <ArrowRight className="h-4 w-4" /></button>
    </>);
    if (step === 'review') return (<>
      <button className="btn-secondary mr-auto" disabled={!!busy} onClick={() => setStep('map')}><ArrowLeft className="h-4 w-4" /> Mapping</button>
      {anyEdited && <button className="btn-secondary" disabled={!!busy} onClick={() => runCheck(items)}><RefreshCw className="h-4 w-4" /> Re-check edited rows</button>}
      <button className="btn-primary" disabled={!!busy || !toImport || anyEdited} onClick={runImport} title={anyEdited ? 'Re-check your edits first' : undefined}>
        <Upload className="h-4 w-4" /> Import {toImport.toLocaleString()} lead{toImport === 1 ? '' : 's'}
      </button>
    </>);
    if (step === 'import') return finished ? (<>
      <button className="btn-secondary mr-auto" onClick={() => downloadReport()}><Download className="h-4 w-4" /> Download report</button>
      <button className="btn-secondary" onClick={reset}>Import another file</button>
      <button className="btn-primary" onClick={() => { close(); nav(`/staff/leads?from=${encodeURIComponent(startedAt)}`); }}>View imported leads</button>
    </>) : <button className="btn-secondary" onClick={() => (cancelRef.current = true)}>Stop after this batch</button>;
    return undefined;
  })();

  return (
    <Modal open={open} onClose={close} size="xl" footer={footer} title={
      <span className="flex items-center gap-3">
        <FileSpreadsheet className="h-5 w-5 text-emerald-600" /> Import leads
        <span className="hidden items-center gap-1 text-xs font-normal text-slate-500 sm:flex">
          {['Upload', 'Map columns', 'Review', 'Import'].map((s, i) => (
            <span key={s} className="flex items-center gap-1">
              {i > 0 && <span className="text-slate-300">›</span>}
              <span className={cx('flex items-center gap-1 rounded-full px-2 py-0.5', i === stepNo ? 'bg-brand-50 font-medium text-brand-700' : i < stepNo ? 'text-emerald-700' : '')}>
                {i < stepNo ? <Check className="h-3 w-3" /> : <span>{i + 1}</span>} {s}
              </span>
            </span>
          ))}
        </span>
      </span>
    }>
      {/* ───────── Upload ───────── */}
      {step === 'upload' && (
        <div className="space-y-4">
          <div
            role="button" tabIndex={0}
            onClick={() => fileRef.current?.click()} onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && fileRef.current?.click()}
            onDragOver={(e) => { e.preventDefault(); setDrag(true); }} onDragLeave={() => setDrag(false)}
            onDrop={(e) => { e.preventDefault(); setDrag(false); onFile(e.dataTransfer.files?.[0]); }}
            className={cx('flex cursor-pointer flex-col items-center justify-center rounded-2xl border-2 border-dashed px-6 py-10 text-center transition', drag ? 'border-brand-500 bg-brand-50' : 'border-slate-300 bg-slate-50/60 hover:border-brand-400 hover:bg-brand-50/40')}
          >
            {reading ? <Spinner className="h-8 w-8" /> : <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-emerald-100 text-emerald-700"><FileSpreadsheet className="h-7 w-7" /></div>}
            <p className="mt-3 text-base font-semibold text-slate-800">{reading ? 'Reading your file…' : 'Drop your Excel or CSV file here'}</p>
            <p className="mt-1 text-sm text-slate-500">or <span className="link">browse your computer</span> · .xlsx, .csv, .tsv · up to 5,000 rows</p>
            <input ref={fileRef} type="file" className="hidden" accept=".xlsx,.xlsm,.xls,.csv,.tsv,.txt,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" onChange={(e) => onFile(e.target.files?.[0])} />
          </div>

          {!pasting ? (
            <button className="btn-secondary w-full" onClick={() => setPasting(true)}><ClipboardPaste className="h-4 w-4" /> Paste rows copied from Excel or Google Sheets</button>
          ) : (
            <div className="rounded-xl border border-slate-200 p-3">
              <p className="mb-2 text-sm font-medium">Paste rows (include the header row if you have one)</p>
              <textarea autoFocus className="input h-36 font-mono text-xs" placeholder={'Name\tPhone\tEmail\nAsha Menon\t9876543210\tasha@example.com'} value={paste} onChange={(e) => setPaste(e.target.value)} />
              <div className="mt-2 flex justify-end gap-2"><button className="btn-ghost btn-sm" onClick={() => setPasting(false)}>Cancel</button><button className="btn-primary btn-sm" disabled={!paste.trim()} onClick={onPaste}>Continue</button></div>
            </div>
          )}

          <div className="grid gap-3 rounded-xl bg-slate-50 p-4 text-sm text-slate-600 sm:grid-cols-2">
            <div>
              <p className="mb-1 font-medium text-slate-800">Any layout works</p>
              <p>Columns are matched automatically (e.g. "Mobile No", "Student Name", "Course Interested"). Only <b>name</b> and <b>phone</b> are required — you can adjust the matching in the next step.</p>
            </div>
            <div>
              <p className="mb-1 font-medium text-slate-800">Nothing is saved until you confirm</p>
              <p>We check every row first, flag duplicates already in the CRM and repeated numbers, and let you fix errors before importing. <button className="link" onClick={template}>Download a sample file</button></p>
            </div>
          </div>
        </div>
      )}

      {/* ───────── Map ───────── */}
      {step === 'map' && table && (
        <div className="space-y-5">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl bg-slate-50 px-4 py-3 text-sm">
            <span className="flex min-w-0 items-center gap-2 font-medium text-slate-800"><FileSpreadsheet className="h-4 w-4 shrink-0 text-emerald-600" /><span className="truncate">{fileName}</span></span>
            <span className="text-slate-500">{table.rows.length.toLocaleString()} rows{table.headerRow != null ? ` · headers in row ${table.headerRow + 1}` : ' · no header row'}</span>
            <label className="ml-auto flex items-center gap-2 text-slate-600">
              <input type="checkbox" className="rounded text-brand-600" checked={table.headerRow != null} onChange={(e) => pickSheet(sheets, sheetIdx, e.target.checked ? 'yes' : 'no')} /> First row has column names
            </label>
          </div>
          {sheets.length > 1 && (
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <span className="text-slate-500">Sheet:</span>
              {sheets.map((s, i) => (
                <button key={s.name + i} onClick={() => pickSheet(sheets, i, 'auto')} className={cx('chip px-3 py-1 ring-1 ring-inset', i === sheetIdx ? 'bg-brand-600 text-white ring-brand-600' : 'bg-white text-slate-600 ring-slate-200 hover:bg-slate-50')}>{s.name}</button>
              ))}
            </div>
          )}

          <div className="overflow-hidden rounded-xl border border-slate-200">
            <table className="min-w-full table-fixed text-sm">
              <colgroup><col className="w-[34%]" /><col className="w-[34%]" /><col className="hidden md:table-column" /></colgroup>
              <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500"><tr><th className="px-4 py-2.5">Nexora field</th><th className="px-4 py-2.5">Column in your file</th><th className="hidden px-4 py-2.5 md:table-cell">Sample values</th></tr></thead>
              <tbody className="divide-y divide-slate-100">
                {FIELDS.map((f) => {
                  const col = map[f.key];
                  const sample = sampleOf(col);
                  return (
                    <tr key={f.key} className={cx(f.required && col == null && 'bg-rose-50/50')}>
                      <td className="px-4 py-2.5 align-top">
                        <p className="font-medium text-slate-800">{f.label}{f.required && <span className="text-rose-500"> *</span>}</p>
                        {f.hint && <p className="text-xs text-slate-500">{f.hint}</p>}
                      </td>
                      <td className="px-4 py-2.5 align-top">
                        <div className="flex items-center gap-2">
                          <select className={cx('input min-w-0 flex-1 py-1.5', f.required && col == null && 'border-rose-300')} value={col ?? ''} aria-label={`Column for ${f.label}`}
                            onChange={(e) => { const v = e.target.value === '' ? null : Number(e.target.value); setMap((m) => ({ ...Object.fromEntries(Object.entries(m).map(([k, c]) => [k, c === v && v != null ? null : c])), [f.key]: v })); setAutoMapped((s) => { const n = new Set(s); n.delete(f.key); return n; }); }}>
                            <option value="">— don't import —</option>
                            {table.columns.map((c, i) => <option key={i} value={i}>{c}</option>)}
                          </select>
                          {col != null && autoMapped.has(f.key) && <span className="chip shrink-0 bg-violet-50 text-violet-700" title="Matched automatically"><Sparkles className="h-3 w-3" /> Auto</span>}
                        </div>
                      </td>
                      <td className="hidden px-4 py-2.5 align-top text-xs text-slate-500 md:table-cell">
                        {sample.length ? <div className="flex flex-wrap gap-1">{sample.map((s, i) => <span key={i} className="max-w-[180px] truncate rounded bg-slate-100 px-1.5 py-0.5 text-slate-700">{s}</span>)}</div> : col != null ? <span className="italic">empty</span> : null}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {ignored.length > 0 && <p className="text-xs text-slate-500">Not imported: {ignored.join(', ')}</p>}

          <div className="grid gap-4 md:grid-cols-2">
            <div className="space-y-3 rounded-xl border border-slate-200 p-4">
              <p className="text-sm font-semibold">Defaults for empty cells</p>
              <label className="block text-sm"><span className="mb-1 block text-slate-600">Source</span>
                <select className="input" value={opts.source} onChange={(e) => setOpts({ ...opts, source: e.target.value })}>{(sources.data?.items ?? []).map((s) => <option key={s.code} value={s.code}>{s.label}</option>)}{!sources.data?.items.some((s) => s.code === 'import') && <option value="import">Imported list</option>}</select>
              </label>
              <label className="block text-sm"><span className="mb-1 block text-slate-600">Course</span>
                <select className="input" value={opts.courseId} onChange={(e) => setOpts({ ...opts, courseId: e.target.value })}><option value="">No course</option>{(courses.data?.items ?? []).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
              </label>
            </div>
            <div className="space-y-3 rounded-xl border border-slate-200 p-4">
              <p className="text-sm font-semibold">Assign to</p>
              {can('leads:assign') ? (
                <div className="space-y-2 text-sm">
                  {([['auto', 'Share among counselors (round-robin)'], ['me', `Me (${user?.name ?? 'you'})`], ['user', 'One counselor'], ...(map.owner != null ? [['column', 'Counselor column in the file']] : [])] as [typeof opts.assign, string][]).map(([v, l]) => (
                    <label key={v} className="flex items-center gap-2"><input type="radio" name="assign" className="text-brand-600" checked={opts.assign === v} onChange={() => setOpts({ ...opts, assign: v })} /> {l}</label>
                  ))}
                  {opts.assign === 'user' && <select className="input" value={opts.ownerId} onChange={(e) => setOpts({ ...opts, ownerId: e.target.value })}><option value="">Choose counselor</option>{(staff.data?.items ?? []).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select>}
                </div>
              ) : <p className="text-sm text-slate-600">Imported leads will be assigned to you.</p>}
              <p className="pt-1 text-sm font-semibold">If the lead already exists</p>
              <div className="flex rounded-lg border border-slate-200 p-0.5 text-sm">
                {([['skip', 'Skip it'], ['merge', 'Merge new details']] as const).map(([v, l]) => (
                  <button key={v} className={cx('flex-1 rounded-md px-3 py-1.5', opts.duplicates === v ? 'bg-brand-600 font-medium text-white' : 'text-slate-600 hover:bg-slate-50')} onClick={() => setOpts({ ...opts, duplicates: v })}>{l}</button>
                ))}
              </div>
              <p className="text-xs text-slate-500">Matched by phone or email. Merging only fills empty fields and appends notes — it never overwrites.</p>
            </div>
          </div>
        </div>
      )}

      {/* ───────── Review / Import ───────── */}
      {(step === 'review' || step === 'import') && (
        <div className="space-y-4">
          {busy && (
            <div className="rounded-xl border border-brand-100 bg-brand-50/60 p-4">
              <div className="mb-2 flex items-center justify-between text-sm"><span className="flex items-center gap-2 font-medium text-brand-800"><Spinner className="h-4 w-4" /> {busy.label}…</span><span className="tabular-nums text-brand-700">{busy.done.toLocaleString()} / {busy.total.toLocaleString()}</span></div>
              <div className="h-2 overflow-hidden rounded-full bg-white"><div className="h-full rounded-full bg-brand-600 transition-all duration-500" style={{ width: `${busy.total ? Math.max(3, (busy.done / busy.total) * 100) : 3}%` }} /></div>
            </div>
          )}
          {step === 'import' && finished && (
            <div className="flex items-center gap-4 rounded-xl border border-emerald-200 bg-emerald-50 p-4">
              <CheckCircle2 className="h-10 w-10 shrink-0 text-emerald-600" />
              <div>
                <p className="text-base font-semibold text-emerald-900">Import finished</p>
                <p className="text-sm text-emerald-800">{(counts.created ?? 0).toLocaleString()} created · {(counts.merged ?? 0).toLocaleString()} merged · {((counts.skipped ?? 0) + (counts.infile ?? 0) + (counts.duplicate ?? 0)).toLocaleString()} skipped · {(counts.error ?? 0).toLocaleString()} failed{counts.ready ? ` · ${counts.ready.toLocaleString()} not imported (stopped)` : ''}</p>
              </div>
            </div>
          )}

          {!busy || step === 'import' ? (
            <>
              <div className="flex flex-wrap gap-2">
                {(['all', ...(step === 'review' ? ['ready', 'duplicate'] : ['created', 'merged', 'skipped', 'duplicate']), 'infile', 'error', 'warn'] as const).map((k) => (counts[k] || k === 'all') ? (
                  <button key={k} onClick={() => setFilter(k as any)} className={cx('chip px-3 py-1 text-sm ring-1 ring-inset transition', filter === k ? 'bg-slate-900 text-white ring-slate-900' : k === 'all' || k === 'warn' ? 'bg-white text-slate-600 ring-slate-200' : TONE[k as Status])}>
                    {k === 'all' ? 'All rows' : k === 'warn' ? 'With warnings' : LABEL[k as Status]} <span className="font-semibold">{(counts[k] ?? 0).toLocaleString()}</span>
                  </button>
                ) : null)}
                {step === 'review' && (counts.error ?? 0) > 0 && <button className="btn-ghost btn-sm ml-auto" onClick={() => downloadReport(['error'])}><Download className="h-4 w-4" /> Rows to fix (CSV)</button>}
              </div>

              {step === 'review' && (counts.error ?? 0) > 0 && filter === 'error' && (
                <p className="flex items-start gap-2 rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-800"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" /><span>Fix the highlighted cells right here and click <b>Re-check</b>, remove the row with ×, or leave it — rows that need fixing are simply not imported.</span></p>
              )}

              <div className="max-h-[46vh] overflow-auto rounded-xl border border-slate-200">
                <table className="min-w-full text-sm">
                  <thead className="sticky top-0 z-10 bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500"><tr>
                    <th className="px-3 py-2">Row</th><th className="px-3 py-2">Name</th><th className="px-3 py-2">Phone</th><th className="px-3 py-2">Email</th><th className="w-[280px] min-w-[240px] px-3 py-2">Result</th><th className="w-8" />
                  </tr></thead>
                  <tbody className="divide-y divide-slate-100">
                    {visible.slice(0, 300).map((it) => {
                      const st = it.result?.status ?? 'ready';
                      const fixable = step === 'review' && (st === 'error' || it.edited);
                      const name = [it.data.name, it.data.last_name].filter(Boolean).join(' ');
                      return (
                        <tr key={it.row} className={cx(st === 'error' && 'bg-rose-50/40')}>
                          <td className="px-3 py-2 tabular-nums text-slate-500">{it.row}</td>
                          {(['name', 'phone', 'email'] as const).map((k) => (
                            <td key={k} className="px-3 py-1.5">
                              {fixable ? (
                                <input className={cx('input min-w-[120px] py-1 text-sm', it.result?.message?.toLowerCase().includes(k) && !it.edited && 'border-rose-400 bg-white')} value={k === 'name' ? it.data.name : it.data[k]} onChange={(e) => edit(it.row, k, e.target.value)} aria-label={`${k} for row ${it.row}`} />
                              ) : <span className={cx('block truncate', k === 'email' ? 'max-w-[170px]' : 'max-w-[150px]', k === 'phone' && 'whitespace-nowrap font-mono text-xs')}>{(k === 'name' ? name : it.data[k]) || <span className="text-slate-300">—</span>}</span>}
                            </td>
                          ))}
                          
                          <td className="px-3 py-2">
                            <span className={cx('chip ring-1 ring-inset', it.edited ? 'bg-violet-50 text-violet-700 ring-violet-200' : TONE[st])}>{it.edited ? 'Edited — re-check' : LABEL[st]}</span>
                            {it.result?.code && it.result.leadId && <a className="link ml-2 whitespace-nowrap text-xs" href={`/staff/leads/${it.result.leadId}`} target="_blank" rel="noreferrer">{it.result.code}</a>}
                            {!it.edited && it.result?.message && <p className="mt-0.5 max-w-[280px] whitespace-normal text-xs text-slate-600">{it.result.message}</p>}
                            {!it.edited && it.result?.warnings?.map((w, i) => <p key={i} className="mt-0.5 flex max-w-[280px] whitespace-normal items-start gap-1 text-xs text-amber-700"><AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" />{w}</p>)}
                          </td>
                          <td className="px-1">{step === 'review' && <button className="btn-ghost p-1.5 text-slate-400 hover:text-rose-600" onClick={() => exclude(it.row)} aria-label={`Remove row ${it.row}`} title="Don't import this row"><X className="h-4 w-4" /></button>}</td>
                        </tr>
                      );
                    })}
                    {!visible.length && <tr><td colSpan={6} className="px-3 py-10 text-center text-sm text-slate-500">{busy ? 'Working…' : 'No rows here.'}</td></tr>}
                  </tbody>
                </table>
              </div>
              {visible.length > 300 && <p className="text-xs text-slate-500">Showing the first 300 of {visible.length.toLocaleString()} rows. The full list is in the downloadable report.</p>}
              {step === 'review' && !busy && (
                <div className="flex flex-wrap items-center gap-x-6 gap-y-1 text-sm text-slate-600">
                  <span className="flex items-center gap-1.5"><CheckCircle2 className="h-4 w-4 text-emerald-600" /> <b>{toImport.toLocaleString()}</b> will be {opts.duplicates === 'merge' && counts.duplicate ? 'imported or merged' : 'imported'}</span>
                  {(counts.duplicate ?? 0) > 0 && opts.duplicates === 'skip' && <span className="flex items-center gap-1.5"><Copy className="h-4 w-4 text-amber-600" /> {counts.duplicate.toLocaleString()} already in the CRM will be skipped <button className="link" onClick={() => { setOpts({ ...opts, duplicates: 'merge' }); }}>merge instead</button></span>}
                  {(counts.error ?? 0) > 0 && <span className="flex items-center gap-1.5"><XCircle className="h-4 w-4 text-rose-600" /> {counts.error.toLocaleString()} need fixing</span>}
                </div>
              )}
            </>
          ) : null}
        </div>
      )}
    </Modal>
  );
}
