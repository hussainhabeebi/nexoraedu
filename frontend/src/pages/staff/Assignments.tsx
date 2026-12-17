import { useState } from 'react';
import { AlertTriangle, ClipboardList, Plus } from 'lucide-react';
import { api, qs } from '@/lib/api';
import { useGet, useMut } from '@/lib/hooks';
import { useAuth } from '@/lib/auth';
import { Badge, Card, Empty, Input, Modal, PageHeader, PageLoader, Spinner, Tabs, Textarea } from '@/components/ui';
import { AiSuggest, BatchFilter, BatchSubjectFields, dateTimeLabel, useTeachingOptions } from '@/components/teaching';

const STATE: Record<string, [string, string]> = { ON_TIME: ['On time', 'COMPLETED'], LATE: ['Late', 'PENDING'], MISSING: ['Missing', 'FAILED'], NOT_DUE: ['Not submitted yet', ''] };

/** Faculty module 7: assignments and projects per batch, AI-drafted briefs and rubrics, late and missing submissions. */
export default function Assignments() {
  const { can } = useAuth();
  const canWrite = can('materials:manage');
  const [batchId, setBatchId] = useState('');
  const [tab, setTab] = useState<'all' | 'flags'>('all');
  const opts = useTeachingOptions();
  const list = useGet<any>(`/academics/assignments${qs({ batchId })}`);
  const flags = useGet<any>(`/classwork/assignments/flags${qs({ batchId })}`);
  const [create, setCreate] = useState(false);
  const [open, setOpen] = useState<any>(null);
  if (opts.isLoading || list.isLoading || !list.data) return <PageLoader />;
  const code = (id: string) => opts.batches.find((b) => b.id === id)?.code ?? '';

  return (
    <div className="space-y-6">
      <PageHeader title="Assignments & projects" subtitle="Set work for a batch, track who submitted late or not at all, and grade submissions."
        actions={canWrite && opts.batches.length ? <button className="btn-primary" onClick={() => setCreate(true)}><Plus className="h-4 w-4" /> New</button> : undefined} />
      <BatchFilter batches={opts.batches} value={batchId} onChange={setBatchId} />
      <Tabs value={tab} onChange={setTab} tabs={[{ key: 'all', label: 'All' }, { key: 'flags', label: 'Late or missing', count: flags.data?.items.length }]} />
      {tab === 'all' ? (
        list.data.items.length ? (
          <Card bodyClass="p-0">
            <table className="min-w-full divide-y divide-slate-100 text-sm">
              <thead className="bg-slate-50"><tr><th className="th">Title</th><th className="th">Batch</th><th className="th">Due</th><th className="th">Submissions</th></tr></thead>
              <tbody className="divide-y divide-slate-100">
                {list.data.items.map((a: any) => (
                  <tr key={a.id} className="cursor-pointer hover:bg-slate-50" onClick={() => setOpen(a)}>
                    <td className="td"><span className="font-medium">{a.title}</span> {a.kind === 'PROJECT' && <Badge className="bg-sky-50 text-sky-700">Project</Badge>} {a.aiDrafted && <Badge className="bg-violet-50 text-violet-700">AI draft</Badge>}</td>
                    <td className="td">{code(a.batchId)}</td>
                    <td className="td">{dateTimeLabel(a.dueAt)}{new Date(a.dueAt) < new Date() && <span className="ml-1 text-xs text-slate-400">(closed)</span>}</td>
                    <td className="td">{a._count?.submissions ?? 0}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
        ) : <Empty icon={<ClipboardList className="h-6 w-6" />} title="No assignments yet" />
      ) : flags.data?.items.length ? (
        <div className="space-y-3">
          {flags.data.items.map((f: any) => (
            <Card key={f.id} title={<span className="flex items-center gap-2"><AlertTriangle className="h-4 w-4 text-amber-600" /> {f.title} · {f.batch?.code}</span>} actions={<button className="btn-secondary btn-sm" onClick={() => setOpen(f)}>Open</button>}>
              <p className="text-sm">Due {dateTimeLabel(f.dueAt)} · <span className="text-rose-700">{f.missing} missing</span> · <span className="text-amber-700">{f.late} late</span></p>
              {f.missingStudents.length > 0 && <p className="mt-1 text-xs text-slate-600">Missing: {f.missingStudents.map((s: any) => s.fullName).join(', ')}</p>}
            </Card>
          ))}
        </div>
      ) : <Empty title="No late or missing submissions in the last 30 days" />}
      {create && <AssignmentForm opts={opts} defaultBatch={batchId || opts.batches[0]?.id} onClose={() => setCreate(false)} />}
      {open && <Tracker id={open.id} canGrade={canWrite} onClose={() => setOpen(null)} />}
    </div>
  );
}

function AssignmentForm({ opts, defaultBatch, onClose }: { opts: ReturnType<typeof useTeachingOptions>; defaultBatch: string; onClose: () => void }) {
  const [v, setV] = useState<any>({ batchId: defaultBatch, subjectId: '', kind: 'ASSIGNMENT', title: '', topic: '', description: '', rubric: '', dueAt: '', maxMarks: 100, aiDrafted: false });
  const set = (k: string, val: any) => setV((x: any) => ({ ...x, [k]: val }));
  const save = useMut(() => api('/academics/assignments', { body: { batchId: v.batchId, subjectId: v.subjectId || null, title: v.title, description: v.description || undefined, rubric: v.rubric || null, kind: v.kind, aiDrafted: v.aiDrafted, dueAt: new Date(v.dueAt).toISOString(), maxMarks: Number(v.maxMarks) || 100 } }), { success: 'Saved and shared with the batch', invalidate: ['/academics/assignments', '/classwork'], onSuccess: onClose });
  const draft = useMut(() => api('/classwork/assignments/draft', { body: { batchId: v.batchId, subjectId: v.subjectId || null, topic: v.topic || v.title, kind: v.kind, maxMarks: Number(v.maxMarks) || 100 } }), {
    success: 'Draft ready. Please review and edit it.', onSuccess: (d: any) => setV((x: any) => ({ ...x, description: d.brief, rubric: d.rubric, aiDrafted: true })),
  });
  return (
    <Modal open onClose={onClose} size="lg" title="New assignment or project"
      footer={<><button className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={save.isPending || v.title.trim().length < 2 || !v.dueAt} onClick={() => save.mutate(undefined)}>{save.isPending ? <Spinner /> : 'Save'}</button></>}>
      <div className="grid gap-3 sm:grid-cols-2">
        <BatchSubjectFields batches={opts.batches} batchId={v.batchId} subjectId={v.subjectId} onBatch={(b) => setV({ ...v, batchId: b, subjectId: '' })} onSubject={(s) => set('subjectId', s)} />
        <label className="text-sm"><span className="label">Type</span><select className="input" value={v.kind} onChange={(e) => set('kind', e.target.value)}><option value="ASSIGNMENT">Assignment</option><option value="PROJECT">Project</option></select></label>
        <Input label="Title" required value={v.title} onChange={(e) => set('title', e.target.value)} />
        <Input label="Due" type="datetime-local" required value={v.dueAt} onChange={(e) => set('dueAt', e.target.value)} />
        <Input label="Maximum marks" type="number" value={v.maxMarks} onChange={(e) => set('maxMarks', e.target.value)} />
      </div>
      {opts.aiDraft && (
        <div className="mt-3 space-y-2">
          <Input label="Syllabus topic for the AI draft" value={v.topic} onChange={(e) => set('topic', e.target.value)} placeholder={v.title || 'e.g. Responsive portfolio site'} />
          <AiSuggest label="Draft brief and rubric" busy={draft.isPending} disabled={(v.topic || v.title).trim().length < 2} onClick={() => draft.mutate(undefined)} />
        </div>
      )}
      <div className="mt-3 space-y-3">
        <Textarea label="Brief (shown to students)" rows={6} value={v.description} onChange={(e) => set('description', e.target.value)} />
        <Textarea label="Marking rubric" rows={4} value={v.rubric} onChange={(e) => set('rubric', e.target.value)} />
      </div>
    </Modal>
  );
}

function Tracker({ id, canGrade, onClose }: { id: string; canGrade: boolean; onClose: () => void }) {
  const { data } = useGet<any>(`/classwork/assignments/${id}/tracker`);
  const [grade, setGrade] = useState<Record<string, { marks: string; feedback: string }>>({});
  const save = useMut(({ sid, marks, feedback }: any) => api(`/academics/submissions/${sid}`, { method: 'PATCH', body: { marks: Number(marks), feedback: feedback || undefined } }), { success: 'Grade saved', invalidate: ['/classwork/assignments', '/academics/assignments'] });
  return (
    <Modal open onClose={onClose} size="xl" title={data ? data.assignment.title : 'Assignment'} footer={<button className="btn-secondary" onClick={onClose}>Close</button>}>
      {!data ? <Spinner /> : (
        <div className="space-y-4">
          <div className="flex flex-wrap gap-2 text-xs">
            <Badge status="COMPLETED">{data.summary.onTime} on time</Badge><Badge status="PENDING">{data.summary.late} late</Badge><Badge status="FAILED">{data.summary.missing} missing</Badge>
            {data.summary.notDue > 0 && <Badge>{data.summary.notDue} not submitted yet</Badge>}<Badge>{data.summary.ungraded} to grade</Badge>
          </div>
          {data.assignment.description && <p className="whitespace-pre-line text-sm">{data.assignment.description}</p>}
          {data.assignment.rubric && <details className="text-sm"><summary className="cursor-pointer font-medium">Rubric</summary><p className="mt-1 whitespace-pre-line">{data.assignment.rubric}</p></details>}
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-100 text-sm">
              <thead className="bg-slate-50"><tr><th className="th">Student</th><th className="th">Status</th><th className="th">Submitted</th><th className="th">Marks / {data.assignment.maxMarks}</th></tr></thead>
              <tbody className="divide-y divide-slate-100">
                {data.rows.map((x: any) => {
                  const g = grade[x.submission?.id] ?? { marks: x.submission?.marks ?? '', feedback: x.submission?.feedback ?? '' };
                  return (
                    <tr key={x.student.id}>
                      <td className="td"><div className="font-medium">{x.student.fullName}</div><div className="text-xs text-slate-500">{x.student.studentCode}</div></td>
                      <td className="td"><Badge status={STATE[x.state][1]}>{STATE[x.state][0]}</Badge></td>
                      <td className="td">{x.submission ? <>{dateTimeLabel(x.submission.submittedAt)}{x.submission.fileUrl && <a className="link ml-2" href={x.submission.fileUrl} target="_blank" rel="noreferrer">File</a>}</> : '—'}</td>
                      <td className="td">{x.submission && canGrade ? (
                        <div className="flex flex-wrap items-center gap-2">
                          <input className="input w-20" type="number" min={0} max={data.assignment.maxMarks} value={g.marks} onChange={(e) => setGrade({ ...grade, [x.submission.id]: { ...g, marks: e.target.value } })} />
                          <input className="input w-40" placeholder="Feedback" value={g.feedback} onChange={(e) => setGrade({ ...grade, [x.submission.id]: { ...g, feedback: e.target.value } })} />
                          <button className="btn-secondary btn-sm" disabled={g.marks === '' || save.isPending} onClick={() => save.mutate({ sid: x.submission.id, ...g })}>Save</button>
                        </div>
                      ) : x.submission?.marks ?? '—'}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </Modal>
  );
}
