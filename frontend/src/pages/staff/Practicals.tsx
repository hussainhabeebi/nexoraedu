import { useState } from 'react';
import { FlaskConical, Pencil, Plus, Trash2, Users } from 'lucide-react';
import { api, qs } from '@/lib/api';
import { useGet, useMut } from '@/lib/hooks';
import { useAuth } from '@/lib/auth';
import { Badge, Card, Empty, Input, Modal, PageHeader, PageLoader, Spinner, Textarea } from '@/components/ui';
import { AiSuggest, BatchFilter, BatchSubjectFields, dayLabel, useTeachingOptions } from '@/components/teaching';

const EMPTY = { batchId: '', subjectId: '', title: '', topic: '', aim: '', instructions: '', vivaQuestions: '', scheduledOn: '', durationMin: 120, maxMarks: '', aiDrafted: false };

/** Faculty module 6: practicals per batch, with AI-suggested exercises and viva questions, and results per student. */
export default function Practicals() {
  const { can } = useAuth();
  const canWrite = can('attendance:mark', 'academics:manage');
  const [batchId, setBatchId] = useState('');
  const opts = useTeachingOptions();
  const list = useGet<any>(`/classwork/practicals${qs({ batchId })}`);
  const [edit, setEdit] = useState<any>(null);
  const [results, setResults] = useState<any>(null);
  const del = useMut((id: string) => api(`/classwork/practicals/${id}`, { method: 'DELETE' }), { success: 'Practical deleted', invalidate: ['/classwork/practicals'] });
  if (opts.isLoading || list.isLoading || !list.data) return <PageLoader />;

  return (
    <div className="space-y-6">
      <PageHeader title="Practicals" subtitle="Practical exercises per batch, with viva questions and each student's result."
        actions={canWrite && opts.batches.length ? <button className="btn-primary" onClick={() => setEdit({ ...EMPTY, batchId: batchId || opts.batches[0].id })}><Plus className="h-4 w-4" /> New practical</button> : undefined} />
      <BatchFilter batches={opts.batches} value={batchId} onChange={setBatchId} />
      {list.data.items.length ? (
        <div className="grid gap-4 lg:grid-cols-2">
          {list.data.items.map((p: any) => (
            <Card key={p.id} title={<span className="flex flex-wrap items-center gap-2">{p.title}{p.aiDrafted && <Badge className="bg-violet-50 text-violet-700">AI suggestion, reviewed</Badge>}</span>}
              actions={<div className="flex gap-1">
                <button className="btn-ghost p-1.5" title="Results" onClick={() => setResults(p)}><Users className="h-4 w-4" /></button>
                {p.canEdit && <button className="btn-ghost p-1.5" title="Edit" onClick={() => setEdit({ ...EMPTY, ...p, subjectId: p.subjectId ?? '', aim: p.aim ?? '', vivaQuestions: p.vivaQuestions ?? '', scheduledOn: p.scheduledOn ?? '', maxMarks: p.maxMarks ?? '' })}><Pencil className="h-4 w-4" /></button>}
                {p.canEdit && !p.done && !p.absent && <button className="btn-ghost p-1.5 text-rose-600" title="Delete" onClick={() => confirm(`Delete the practical "${p.title}"?`) && del.mutate(p.id)}><Trash2 className="h-4 w-4" /></button>}
              </div>}>
              <div className="space-y-2 text-sm">
                <div className="text-xs text-slate-500">{p.batch?.code}{p.subject ? ` · ${p.subject.name}` : ''} · {dayLabel(p.scheduledOn)} · {p.durationMin} min{p.maxMarks ? ` · out of ${p.maxMarks}` : ''} · {p.teacher?.name}</div>
                {p.aim && <p><span className="font-medium">Aim:</span> {p.aim}</p>}
                <p className="whitespace-pre-line">{p.instructions}</p>
                {p.vivaQuestions && <details><summary className="cursor-pointer text-xs font-medium text-slate-600">Viva questions</summary><p className="mt-1 whitespace-pre-line">{p.vivaQuestions}</p></details>}
                <div className="flex gap-2 text-xs"><Badge status="COMPLETED">{p.done} done</Badge>{p.absent > 0 && <Badge status="FAILED">{p.absent} absent</Badge>}</div>
              </div>
            </Card>
          ))}
        </div>
      ) : <Empty icon={<FlaskConical className="h-6 w-6" />} title="No practicals yet" />}
      {edit && <PracticalForm initial={edit} opts={opts} onClose={() => setEdit(null)} />}
      {results && <Results practical={results} onClose={() => setResults(null)} />}
    </div>
  );
}

function PracticalForm({ initial, opts, onClose }: { initial: any; opts: ReturnType<typeof useTeachingOptions>; onClose: () => void }) {
  const [v, setV] = useState<any>(initial);
  const set = (k: string, val: any) => setV((x: any) => ({ ...x, [k]: val }));
  const body = { batchId: v.batchId, subjectId: v.subjectId || null, title: v.title, aim: v.aim || null, instructions: v.instructions, vivaQuestions: v.vivaQuestions || null, scheduledOn: v.scheduledOn || null, durationMin: Number(v.durationMin) || 120, maxMarks: v.maxMarks === '' ? null : Number(v.maxMarks), aiDrafted: v.aiDrafted };
  const save = useMut(() => (v.id ? api(`/classwork/practicals/${v.id}`, { method: 'PATCH', body: { ...body, batchId: undefined } }) : api('/classwork/practicals', { body })), { success: 'Practical saved', invalidate: ['/classwork/practicals'], onSuccess: onClose });
  const suggest = useMut(() => api('/classwork/practicals/suggest', { body: { batchId: v.batchId, subjectId: v.subjectId || null, topic: v.topic || v.title, durationMin: Number(v.durationMin) || 120 } }), {
    success: 'Suggestion ready. Please review and edit it.', onSuccess: (d: any) => setV((x: any) => ({ ...x, aim: d.aim, instructions: d.instructions, vivaQuestions: d.vivaQuestions, aiDrafted: true })),
  });
  return (
    <Modal open onClose={onClose} size="lg" title={v.id ? 'Edit practical' : 'New practical'}
      footer={<><button className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={save.isPending || v.title.trim().length < 2 || v.instructions.trim().length < 5} onClick={() => save.mutate(undefined)}>{save.isPending ? <Spinner /> : 'Save'}</button></>}>
      <div className="grid gap-3 sm:grid-cols-2">
        <BatchSubjectFields batches={opts.batches} batchId={v.batchId} subjectId={v.subjectId} disabled={!!v.id} onBatch={(b) => setV({ ...v, batchId: b, subjectId: '' })} onSubject={(s) => set('subjectId', s)} />
        <Input label="Title" required value={v.title} onChange={(e) => set('title', e.target.value)} />
        <Input label="Date" type="date" value={v.scheduledOn} onChange={(e) => set('scheduledOn', e.target.value)} />
        <Input label="Duration (minutes)" type="number" value={v.durationMin} onChange={(e) => set('durationMin', e.target.value)} />
        <Input label="Maximum marks (optional)" type="number" value={v.maxMarks} onChange={(e) => set('maxMarks', e.target.value)} />
      </div>
      {opts.aiDraft && !v.id && (
        <div className="mt-3 space-y-2">
          <Input label="Syllabus topic for the AI suggestion" value={v.topic} onChange={(e) => set('topic', e.target.value)} placeholder={v.title || 'e.g. Express routing'} />
          <AiSuggest label="Suggest exercise and viva questions" busy={suggest.isPending} disabled={(v.topic || v.title).trim().length < 2} onClick={() => suggest.mutate(undefined)} />
        </div>
      )}
      <div className="mt-3 space-y-3">
        <Textarea label="Aim" rows={2} value={v.aim} onChange={(e) => set('aim', e.target.value)} />
        <Textarea label="Exercise / instructions" required rows={6} value={v.instructions} onChange={(e) => set('instructions', e.target.value)} />
        <Textarea label="Viva questions" rows={4} value={v.vivaQuestions} onChange={(e) => set('vivaQuestions', e.target.value)} />
      </div>
    </Modal>
  );
}

function Results({ practical, onClose }: { practical: any; onClose: () => void }) {
  const { data } = useGet<any>(`/classwork/practicals/${practical.id}/records`);
  const [rows, setRows] = useState<Record<string, { status: string; marks: string; remarks: string }>>({});
  const save = useMut(() => api(`/classwork/practicals/${practical.id}/records`, { method: 'PUT', body: { records: Object.entries(rows).map(([studentId, r]) => ({ studentId, status: r.status, marks: r.marks === '' ? null : Number(r.marks), remarks: r.remarks || null })) } }), { success: 'Results saved', invalidate: ['/classwork/practicals'], onSuccess: onClose });
  const val = (x: any) => rows[x.student.id] ?? { status: x.record?.status ?? 'PENDING', marks: x.record?.marks ?? '', remarks: x.record?.remarks ?? '' };
  const set = (x: any, patch: any) => setRows((r) => ({ ...r, [x.student.id]: { ...val(x), ...patch } }));
  return (
    <Modal open onClose={onClose} size="xl" title={`Results · ${practical.title}`}
      footer={<><button className="btn-secondary" onClick={onClose}>Close</button>{data?.canEdit && <button className="btn-primary" disabled={save.isPending || !Object.keys(rows).length} onClick={() => save.mutate(undefined)}>{save.isPending ? <Spinner /> : 'Save results'}</button>}</>}>
      {!data ? <Spinner /> : data.rows.length ? (
        <div className="overflow-x-auto">
          <table className="min-w-full divide-y divide-slate-100 text-sm">
            <thead className="bg-slate-50"><tr><th className="th">Student</th><th className="th">Status</th>{practical.maxMarks && <th className="th">Marks / {practical.maxMarks}</th>}<th className="th">Remarks</th></tr></thead>
            <tbody className="divide-y divide-slate-100">
              {data.rows.map((x: any) => {
                const v = val(x);
                return (
                  <tr key={x.student.id}>
                    <td className="td"><div className="font-medium">{x.student.fullName}</div><div className="text-xs text-slate-500">{x.student.studentCode}</div></td>
                    <td className="td"><select className="input w-auto" disabled={!data.canEdit} value={v.status} onChange={(e) => set(x, { status: e.target.value, ...(e.target.value === 'ABSENT' && { marks: '' }) })}><option value="PENDING">Pending</option><option value="DONE">Done</option><option value="ABSENT">Absent</option></select></td>
                    {practical.maxMarks && <td className="td"><input className="input w-24" type="number" min={0} max={practical.maxMarks} disabled={!data.canEdit || v.status === 'ABSENT'} value={v.marks} onChange={(e) => set(x, { marks: e.target.value })} /></td>}
                    <td className="td"><input className="input" disabled={!data.canEdit} value={v.remarks} onChange={(e) => set(x, { remarks: e.target.value })} /></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : <Empty title="No students in this batch" />}
    </Modal>
  );
}
