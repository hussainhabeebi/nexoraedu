import { useState } from 'react';
import { Link } from 'react-router-dom';
import { MessageSquareText, Sparkles } from 'lucide-react';
import { api, qs } from '@/lib/api';
import { useGet, useMut } from '@/lib/hooks';
import { Badge, Card, Empty, PageHeader, PageLoader, Spinner, Textarea } from '@/components/ui';
import { BatchFilter, REMARK_CATEGORIES, dateLabel, useTeachingOptions } from '@/components/teaching';

/** Faculty module 9: teachers write remarks about students in their batches. Remarks are kept as written. */
export default function Remarks() {
  const opts = useTeachingOptions();
  const [batchId, setBatchId] = useState('');
  const bid = batchId || opts.batches[0]?.id || '';
  const list = useGet<any>(bid ? `/classwork/remarks${qs({ batchId: bid })}` : null);
  if (opts.isLoading) return <PageLoader />;
  return (
    <div className="space-y-6">
      <PageHeader title="Student remarks" subtitle="Notes about a student's progress or conduct. Counsellors can read them; nobody can edit or delete them." />
      {opts.batches.length ? <BatchFilter batches={opts.batches} value={bid} onChange={setBatchId} all={false} /> : <Empty title="You have no batches" />}
      {bid && <AddRemark batchId={bid} />}
      {bid && (
        <Card title="Recent remarks in this batch" bodyClass="p-0">
          {!list.data ? <div className="p-5"><Spinner /></div> : list.data.items.length ? (
            <ul className="divide-y divide-slate-100">
              {list.data.items.map((x: any) => (
                <li key={x.id} className="px-5 py-3 text-sm">
                  <div className="flex flex-wrap items-center gap-2"><Link className="link font-medium" to={`/staff/students/${x.studentId}?tab=remarks`}>{x.student?.fullName}</Link><Badge>{REMARK_CATEGORIES[x.category]}</Badge><span className="text-xs text-slate-500">{dateLabel(x.createdAt)} · {x.author?.name}</span></div>
                  <p className="mt-1 whitespace-pre-line">{x.text}</p>
                </li>
              ))}
            </ul>
          ) : <Empty icon={<MessageSquareText className="h-6 w-6" />} title="No remarks yet" />}
        </Card>
      )}
    </div>
  );
}

function AddRemark({ batchId }: { batchId: string }) {
  const roster = useGet<any>(`/classwork/roster${qs({ batchId })}`);
  const [v, setV] = useState({ studentId: '', category: 'ACADEMIC', text: '' });
  const save = useMut(() => api('/classwork/remarks', { body: v }), { success: 'Remark saved', invalidate: ['/classwork/remarks'], onSuccess: () => setV({ ...v, text: '' }) });
  return (
    <Card title="Add a remark">
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="text-sm"><span className="label">Student</span>
          <select className="input" value={v.studentId} onChange={(e) => setV({ ...v, studentId: e.target.value })}>
            <option value="">Choose a student</option>
            {roster.data?.items.map((s: any) => <option key={s.id} value={s.id}>{s.fullName} · {s.studentCode}</option>)}
          </select>
        </label>
        <label className="text-sm"><span className="label">Category</span>
          <select className="input" value={v.category} onChange={(e) => setV({ ...v, category: e.target.value })}>{Object.entries(REMARK_CATEGORIES).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
        </label>
      </div>
      <div className="mt-3"><Textarea label="Remark" rows={3} value={v.text} onChange={(e) => setV({ ...v, text: e.target.value })} hint="Stick to facts you observed. Remarks cannot be edited or deleted once saved." /></div>
      <button className="btn-primary mt-3" disabled={save.isPending || !v.studentId || v.text.trim().length < 3} onClick={() => save.mutate(undefined)}>{save.isPending ? <Spinner /> : 'Save remark'}</button>
    </Card>
  );
}

/** Remark history on the student profile: teachers add, counsellors read, AI summary only after the privacy review. */
export function StudentRemarks({ studentId }: { studentId: string }) {
  const { data, isLoading } = useGet<any>(`/classwork/remarks${qs({ studentId })}`);
  const [v, setV] = useState({ category: 'ACADEMIC', text: '' });
  const [summary, setSummary] = useState<any>(null);
  const save = useMut(() => api('/classwork/remarks', { body: { studentId, ...v } }), { success: 'Remark saved', invalidate: ['/classwork/remarks'], onSuccess: () => setV({ ...v, text: '' }) });
  const sum = useMut(() => api('/classwork/remarks/summary', { body: { studentId } }), { onSuccess: setSummary });
  if (isLoading || !data) return <Spinner />;
  return (
    <div className="space-y-4">
      {data.aiSummary && data.items.length >= 2 && (
        <Card title={<span className="flex items-center gap-2"><Sparkles className="h-4 w-4 text-violet-600" /> AI summary</span>} actions={<button className="btn-secondary btn-sm" disabled={sum.isPending} onClick={() => sum.mutate(undefined)}>{sum.isPending ? <Spinner /> : summary ? 'Refresh' : 'Summarise'}</button>}>
          {summary ? (
            <div className="space-y-2 text-sm">
              <p>{summary.summary}</p>
              {summary.strengths && <p><span className="font-medium">Strengths:</span> <span className="whitespace-pre-line">{summary.strengths}</span></p>}
              {summary.concerns && <p><span className="font-medium">To follow up:</span> <span className="whitespace-pre-line">{summary.concerns}</span></p>}
              <p className="text-xs text-slate-500">AI-generated from {summary.remarks} remarks (the remark text only, without the student's name). Check it against the remarks below.</p>
            </div>
          ) : <p className="text-sm text-slate-500">Summarise this student's remark history.</p>}
        </Card>
      )}
      {data.canWrite && (
        <Card title="Add a remark">
          <div className="flex flex-wrap gap-3">
            <select className="input w-auto" value={v.category} onChange={(e) => setV({ ...v, category: e.target.value })}>{Object.entries(REMARK_CATEGORIES).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
          </div>
          <div className="mt-3"><Textarea rows={3} value={v.text} onChange={(e) => setV({ ...v, text: e.target.value })} placeholder="Remarks cannot be edited or deleted once saved." /></div>
          <button className="btn-primary mt-3" disabled={save.isPending || v.text.trim().length < 3} onClick={() => save.mutate(undefined)}>Save remark</button>
        </Card>
      )}
      <Card title="Remarks" bodyClass="p-0">
        {data.items.length ? (
          <ul className="divide-y divide-slate-100">
            {data.items.map((x: any) => (
              <li key={x.id} className="px-5 py-3 text-sm">
                <div className="flex flex-wrap items-center gap-2"><Badge>{REMARK_CATEGORIES[x.category]}</Badge><span className="text-xs text-slate-500">{dateLabel(x.createdAt)} · {x.author?.name}{x.batch ? ` · ${x.batch.code}` : ''}</span></div>
                <p className="mt-1 whitespace-pre-line">{x.text}</p>
              </li>
            ))}
          </ul>
        ) : <Empty title="No remarks yet" />}
      </Card>
    </div>
  );
}
