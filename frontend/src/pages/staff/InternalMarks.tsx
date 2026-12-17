import { useRef, useState } from 'react';
import { AlertTriangle, Download, FileSpreadsheet, Plus, Send, Trash2, Upload } from 'lucide-react';
import { toast } from 'sonner';
import { ApiError, api, download, qs } from '@/lib/api';
import { useGet, useMut } from '@/lib/hooks';
import { useAuth } from '@/lib/auth';
import { readSpreadsheet } from '@/lib/sheet';
import { Badge, Card, Empty, Input, Modal, PageHeader, PageLoader, Spinner, Stat } from '@/components/ui';
import { BatchFilter, BatchSubjectFields, dateTimeLabel, useTeachingOptions } from '@/components/teaching';

const STATUS: Record<string, [string, string]> = { DRAFT: ['Draft', 'PENDING'], SUBMITTED: ['Submitted to Admin', 'IN_PROGRESS'], APPROVED: ['Approved', 'COMPLETED'] };

/**
 * Faculty module 10: internal marks. The teacher downloads the Excel template, fills it and uploads it (or types the
 * marks), checks the flags, and submits. Admin approves in the approval queue; approved marks are final.
 */
export default function InternalMarks() {
  const { can } = useAuth();
  const canWrite = can('attendance:mark', 'academics:manage');
  const opts = useTeachingOptions();
  const [batchId, setBatchId] = useState('');
  const [status, setStatus] = useState('');
  const list = useGet<any>(`/classwork/marks/sheets${qs({ batchId, status })}`);
  const [create, setCreate] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  if (opts.isLoading || list.isLoading || !list.data) return <PageLoader />;

  return (
    <div className="space-y-6">
      <PageHeader title="Internal marks" subtitle="Draft → Submitted → Approved. Only Admin approves; approved marks cannot be changed."
        actions={canWrite && opts.batches.length ? <button className="btn-primary" onClick={() => setCreate(true)}><Plus className="h-4 w-4" /> New mark sheet</button> : undefined} />
      <div className="flex flex-wrap items-end gap-3">
        <BatchFilter batches={opts.batches} value={batchId} onChange={setBatchId} />
        <label className="text-sm"><span className="label">Status</span>
          <select className="input w-auto" value={status} onChange={(e) => setStatus(e.target.value)}><option value="">All</option>{Object.entries(STATUS).map(([k, [l]]) => <option key={k} value={k}>{l}</option>)}</select>
        </label>
      </div>
      {list.data.items.length ? (
        <Card bodyClass="p-0">
          <table className="min-w-full divide-y divide-slate-100 text-sm">
            <thead className="bg-slate-50"><tr><th className="th">Sheet</th><th className="th">Batch · subject</th><th className="th">Status</th><th className="th">Updated</th></tr></thead>
            <tbody className="divide-y divide-slate-100">
              {list.data.items.map((x: any) => (
                <tr key={x.id} className="cursor-pointer hover:bg-slate-50" onClick={() => setOpen(x.id)}>
                  <td className="td"><div className="font-medium">{x.title}</div><div className="text-xs text-slate-500">out of {x.maxMarks} · {x.teacher?.name}</div></td>
                  <td className="td">{x.batch?.code} · {x.subject?.name}</td>
                  <td className="td"><Badge status={STATUS[x.status]?.[1]}>{STATUS[x.status]?.[0] ?? x.status}</Badge>{x.status === 'DRAFT' && x.returnedNote && <Badge status="FAILED" className="ml-1">Returned</Badge>}</td>
                  <td className="td">{dateTimeLabel(x.updatedAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      ) : <Empty icon={<FileSpreadsheet className="h-6 w-6" />} title="No mark sheets yet" />}
      {create && <NewSheet opts={opts} defaultBatch={batchId || opts.batches[0].id} onClose={() => setCreate(false)} onCreated={(id) => { setCreate(false); setOpen(id); }} />}
      {open && <Sheet id={open} onClose={() => setOpen(null)} />}
    </div>
  );
}

function NewSheet({ opts, defaultBatch, onClose, onCreated }: { opts: ReturnType<typeof useTeachingOptions>; defaultBatch: string; onClose: () => void; onCreated: (id: string) => void }) {
  const [v, setV] = useState({ batchId: defaultBatch, subjectId: '', title: '', maxMarks: '50' });
  const save = useMut(() => api('/classwork/marks/sheets', { body: { ...v, maxMarks: Number(v.maxMarks) } }), { success: 'Mark sheet created', invalidate: ['/classwork/marks'], onSuccess: (s: any) => onCreated(s.id) });
  return (
    <Modal open onClose={onClose} title="New mark sheet"
      footer={<><button className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={save.isPending || !v.subjectId || v.title.trim().length < 2 || !(Number(v.maxMarks) > 0)} onClick={() => save.mutate(undefined)}>{save.isPending ? <Spinner /> : 'Create'}</button></>}>
      <div className="grid gap-3 sm:grid-cols-2">
        <BatchSubjectFields batches={opts.batches} batchId={v.batchId} subjectId={v.subjectId} subjectRequired onBatch={(b) => setV({ ...v, batchId: b, subjectId: '' })} onSubject={(s) => setV({ ...v, subjectId: s })} />
        <Input label="Title" required value={v.title} onChange={(e) => setV({ ...v, title: e.target.value })} placeholder="e.g. Internal assessment 1" />
        <Input label="Maximum marks" type="number" required value={v.maxMarks} onChange={(e) => setV({ ...v, maxMarks: e.target.value })} />
      </div>
    </Modal>
  );
}

type Row = { studentId: string; code: string; name: string; marks: number | null; absent: boolean; remarks: string | null };

/** Reads the filled template: finds the "Student ID" header, then Student ID, Marks, Absent (Y/N), Remarks. */
function parseTemplate(rows: string[][]) {
  const h = rows.findIndex((r) => (r[0] ?? '').trim().toLowerCase() === 'student id');
  if (h < 0) throw new Error('This is not the Nexora marks template: the "Student ID" column was not found. Download the template and fill that.');
  const out: { studentCode: string; marks: number | null; absent: boolean; remarks: string | null }[] = [];
  for (const r of rows.slice(h + 1)) {
    const code = (r[0] ?? '').trim();
    if (!code) continue;
    const m = (r[2] ?? '').trim();
    const absent = /^(y|yes|ab|absent|a)$/i.test((r[3] ?? '').trim()) || /^(ab|absent)$/i.test(m);
    if (!absent && m === '') continue;
    const marks = absent ? null : Number(m);
    if (!absent && !Number.isFinite(marks)) throw new Error(`Marks for ${code} must be a number ("${m}").`);
    out.push({ studentCode: code, marks, absent, remarks: (r[4] ?? '').trim() || null });
  }
  if (!out.length) throw new Error('No marks were found in the file.');
  return out;
}

function Sheet({ id, onClose }: { id: string; onClose: () => void }) {
  const { data } = useGet<any>(`/classwork/marks/sheets/${id}`);
  const [edits, setEdits] = useState<Record<string, Partial<Row>>>({});
  const [errors, setErrors] = useState<{ row: number; message: string }[]>([]);
  const file = useRef<HTMLInputElement>(null);
  const inv = ['/classwork/marks'];
  const onErr = (e: any) => setErrors(e instanceof ApiError ? e.details?.errors ?? [] : []);
  const saveRows = useMut((p: { rows: any[]; source: string }) => api(`/classwork/marks/sheets/${id}/marks`, { method: 'PUT', body: p }), { success: (r: any) => `${r.saved} row(s) saved`, invalidate: inv, onSuccess: () => { setEdits({}); setErrors([]); } });
  const submit = useMut((confirmFlags: boolean) => api(`/classwork/marks/sheets/${id}/submit`, { body: { confirmFlags } }), { success: 'Submitted to Admin for approval', invalidate: inv });
  const del = useMut(() => api(`/classwork/marks/sheets/${id}`, { method: 'DELETE' }), { success: 'Mark sheet deleted', invalidate: inv, onSuccess: onClose });
  if (!data) return <Modal open onClose={onClose} title="Mark sheet"><Spinner /></Modal>;
  const { sheet, rows, check, canEdit } = data;
  const val = (r: Row) => ({ ...r, ...edits[r.studentId] });
  const flagged = new Set([...check.outliers.map((o: any) => o.studentId)]);
  const missing = new Set(check.missing.map((m: any) => m.studentId));
  const upload = async (f: File) => {
    try {
      const sheets = await readSpreadsheet(f);
      saveRows.mutate({ rows: parseTemplate(sheets[0].rows), source: 'UPLOAD' }, { onError: onErr });
    } catch (e: any) { toast.error(e.message); }
  };
  const doSubmit = () => {
    if (check.outliers.length && !confirm(`${check.outliers.length} mark(s) are flagged:\n\n${check.outliers.map((o: any) => `• ${o.name}: ${o.marks} — ${o.reason}`).join('\n')}\n\nSubmit anyway?`)) return;
    submit.mutate(!!check.outliers.length);
  };
  const name = `${sheet.batch?.code}-${sheet.title}`.replace(/[^\w-]+/g, '-');

  return (
    <Modal open onClose={onClose} size="xl" title={`${sheet.title} · ${sheet.batch?.code} · ${sheet.subject?.name}`}
      footer={<>
        {canEdit && <button className="btn-ghost mr-auto text-rose-600" onClick={() => confirm('Delete this draft mark sheet?') && del.mutate(undefined)}><Trash2 className="h-4 w-4" /> Delete</button>}
        <button className="btn-secondary" onClick={() => download(`/classwork/marks/sheets/${id}/export.xlsx`, `${name}.xlsx`)}><Download className="h-4 w-4" /> Export</button>
        {canEdit && <button className="btn-primary" disabled={submit.isPending || Object.keys(edits).length > 0 || check.missing.length > 0} onClick={doSubmit}>{submit.isPending ? <Spinner /> : <><Send className="h-4 w-4" /> Submit to Admin</>}</button>}
      </>}>
      <div className="space-y-4">
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <Badge status={STATUS[sheet.status][1]}>{STATUS[sheet.status][0]}</Badge>
          <span className="text-slate-500">Out of {sheet.maxMarks} · {sheet.teacher?.name}</span>
          {sheet.submittedAt && <span className="text-slate-500">· submitted {dateTimeLabel(sheet.submittedAt)}</span>}
          {sheet.approvedAt && <span className="text-slate-500">· approved by {sheet.approvedBy} on {dateTimeLabel(sheet.approvedAt)}</span>}
        </div>
        {sheet.returnedNote && sheet.status === 'DRAFT' && <p className="rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-800">Returned by Admin: {sheet.returnedNote}</p>}
        {canEdit && (
          <div className="flex flex-wrap gap-2">
            <button className="btn-secondary" onClick={() => download(`/classwork/marks/sheets/${id}/template.xlsx`, `${name}-template.xlsx`)}><Download className="h-4 w-4" /> Download Excel template</button>
            <button className="btn-secondary" disabled={saveRows.isPending} onClick={() => file.current?.click()}>{saveRows.isPending ? <Spinner /> : <Upload className="h-4 w-4" />} Upload filled template</button>
            <input ref={file} type="file" accept=".xlsx,.csv" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) upload(f); }} />
          </div>
        )}
        {errors.length > 0 && <ul className="list-disc rounded-lg bg-rose-50 px-8 py-2 text-sm text-rose-800">{errors.map((e, i) => <li key={i}>Row {e.row}: {e.message}</li>)}</ul>}
        <div className="grid gap-3 sm:grid-cols-4">
          <Stat label="Entered" value={`${check.entered + check.absent} / ${rows.length}`} />
          <Stat label="Average" value={check.average ?? '—'} tone="sky" />
          <Stat label="Missing" value={check.missing.length} tone={check.missing.length ? 'rose' : 'green'} />
          <Stat label="Flagged" value={check.outliers.length} tone={check.outliers.length ? 'amber' : 'green'} />
        </div>
        {check.outliers.length > 0 && (
          <div className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">
            <div className="flex items-center gap-2 font-medium"><AlertTriangle className="h-4 w-4" /> Automatic check: please confirm these marks</div>
            <ul className="mt-1 list-disc pl-6">{check.outliers.map((o: any) => <li key={o.studentId}>{o.name}: {o.marks} — {o.reason}</li>)}</ul>
          </div>
        )}
        <div className="overflow-x-auto">
          <table className="min-w-full divide-y divide-slate-100 text-sm">
            <thead className="bg-slate-50"><tr><th className="th">Student</th><th className="th">Marks / {sheet.maxMarks}</th><th className="th">Absent</th><th className="th">Remarks</th></tr></thead>
            <tbody className="divide-y divide-slate-100">
              {rows.map((r0: Row) => {
                const r = val(r0);
                const set = (p: Partial<Row>) => setEdits((e) => ({ ...e, [r0.studentId]: { ...e[r0.studentId], ...p } }));
                return (
                  <tr key={r0.studentId} className={missing.has(r0.studentId) ? 'bg-rose-50/40' : flagged.has(r0.studentId) ? 'bg-amber-50/60' : ''}>
                    <td className="td"><div className="font-medium">{r.name}</div><div className="text-xs text-slate-500">{r.code}</div></td>
                    <td className="td"><input className="input w-24" type="number" min={0} max={sheet.maxMarks} disabled={!canEdit || r.absent} value={r.marks ?? ''} onChange={(e) => set({ marks: e.target.value === '' ? null : Number(e.target.value) })} /></td>
                    <td className="td"><input type="checkbox" className="rounded" disabled={!canEdit} checked={r.absent} onChange={(e) => set({ absent: e.target.checked, ...(e.target.checked && { marks: null }) })} /></td>
                    <td className="td"><input className="input" disabled={!canEdit} value={r.remarks ?? ''} onChange={(e) => set({ remarks: e.target.value })} /></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {canEdit && Object.keys(edits).length > 0 && (
          <button className="btn-primary" disabled={saveRows.isPending} onClick={() => saveRows.mutate({ rows: Object.keys(edits).map((sid) => { const r = val(rows.find((x: Row) => x.studentId === sid)); return { studentId: sid, marks: r.marks, absent: r.absent, remarks: r.remarks }; }), source: 'SCREEN' }, { onError: onErr })}>
            {saveRows.isPending ? <Spinner /> : `Save ${Object.keys(edits).length} change(s)`}
          </button>
        )}
      </div>
    </Modal>
  );
}
