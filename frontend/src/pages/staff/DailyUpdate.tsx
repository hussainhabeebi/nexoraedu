import { useEffect, useState } from 'react';
import { Download, Plus, Trash2 } from 'lucide-react';
import { api, download, qs } from '@/lib/api';
import { useGet, useMut } from '@/lib/hooks';
import { useAuth } from '@/lib/auth';
import { Badge, Card, Empty, PageHeader, PageLoader, Spinner, Stat, Tabs, Textarea } from '@/components/ui';

const TZ = 'Asia/Kolkata';
const dayLabel = (iso: string) => `${iso.slice(8, 10)}-${iso.slice(5, 7)}-${iso.slice(0, 4)}`;
const time = (v?: string | null) => (v ? new Intl.DateTimeFormat('en-IN', { timeZone: TZ, hour: 'numeric', minute: '2-digit', hour12: true }).format(new Date(v)) : '—');
const todayIso = () => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date());
const yesterdayIso = () => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date(Date.now() - 864e5));

/**
 * Faculty step 3: the teacher's daily work update, pre-filled from their classes that day (batch, subject,
 * attendance, the planned lesson). Academic and Admin staff see every teacher's update and who has not sent one.
 */
export default function DailyUpdate() {
  const { can } = useAuth();
  const mine = can('attendance:mark', 'academics:manage');
  const all = can('students:read', 'academics:manage', 'exams:manage') && can('academics:read');
  const [tab, setTab] = useState<'mine' | 'all'>(mine ? 'mine' : 'all');
  const tabs = [...(mine ? [{ key: 'mine' as const, label: 'My daily update' }] : []), ...(all ? [{ key: 'all' as const, label: 'All teachers' }] : [])];
  return (
    <div className="space-y-6">
      <PageHeader title="Daily update" subtitle="What was taught in each class today. You can change an update until the end of the next day." />
      {tabs.length > 1 && <Tabs tabs={tabs} value={tab} onChange={setTab} />}
      {tab === 'mine' ? <MyUpdate /> : <AllUpdates />}
    </div>
  );
}

type Item = { batchId: string; subjectId: string | null; sessionId: string | null; lessonPlanId: string | null; workDone: string; present: number | null; total: number | null; label?: string; lessonPlanTopic?: string | null };

function MyUpdate() {
  const [date, setDate] = useState(todayIso());
  const pre = useGet<any>(`/teaching/daily-updates/prefill${qs({ date })}`);
  const opts = useGet<any>('/teaching/options', { staleTime: 60_000 });
  const [items, setItems] = useState<Item[]>([]);
  const [summary, setSummary] = useState('');

  useEffect(() => {
    if (!pre.data) return;
    const ex = pre.data.existing;
    const label = (batchId: string, subjectId: string | null) => {
      const b = opts.data?.batches.find((x: any) => x.id === batchId);
      return `${b?.code ?? 'Batch'}${subjectId ? ` · ${b?.subjects.find((s: any) => s.id === subjectId)?.name ?? ''}` : ''}`;
    };
    if (ex) {
      setItems(ex.items.map((i: any) => ({ ...i, label: label(i.batchId, i.subjectId) })));
      setSummary(ex.summary ?? '');
    } else {
      setItems(pre.data.items.map((i: any) => ({ batchId: i.batchId, subjectId: i.subjectId, sessionId: i.sessionId, lessonPlanId: i.lessonPlanId, lessonPlanTopic: i.lessonPlanTopic, workDone: i.workDone, present: i.present, total: i.total, label: `${time(i.startsAt)} · ${i.batch.code}${i.subject ? ` · ${i.subject.name}` : ''}` })));
      setSummary('');
    }
  }, [pre.data, opts.data]);

  const save = useMut(() => api(`/teaching/daily-updates/${date}`, { method: 'PUT', body: { summary: summary || null, items: items.map(({ label, lessonPlanTopic, ...i }) => i) } }), { success: 'Daily update saved', invalidate: ['/teaching'] });
  const history = useGet<any>('/teaching/daily-updates/mine');

  if (pre.isLoading || !pre.data || !opts.data) return <PageLoader />;
  const editable = pre.data.editable;
  const upd = (k: number, patch: Partial<Item>) => setItems((xs) => xs.map((x, i) => (i === k ? { ...x, ...patch } : x)));
  const batches = opts.data.batches as any[];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-2">
        {[todayIso(), yesterdayIso()].map((d, i) => <button key={d} className={date === d ? 'btn-primary' : 'btn-secondary'} onClick={() => setDate(d)}>{i ? 'Yesterday' : 'Today'} · {dayLabel(d)}</button>)}
        {pre.data.existing ? <Badge status="COMPLETED">Sent {time(pre.data.existing.updatedAt)}</Badge> : <Badge status="PENDING">Not sent yet</Badge>}
      </div>

      <Card title={`Classes on ${dayLabel(date)}`}>
        {items.length ? (
          <div className="space-y-4">
            {items.map((it, k) => (
              <div key={k} className="rounded-lg border border-slate-200 p-3">
                <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-sm">
                  <span className="font-medium">{it.label}</span>
                  <span className="flex items-center gap-2 text-xs text-slate-500">
                    {it.total != null && <span>Attendance {it.present ?? 0}/{it.total}</span>}
                    {it.lessonPlanTopic && <Badge>Plan: {it.lessonPlanTopic}</Badge>}
                    {editable && <button className="btn-ghost p-1 text-rose-600" title="Remove" onClick={() => setItems((xs) => xs.filter((_, i) => i !== k))}><Trash2 className="h-4 w-4" /></button>}
                  </span>
                </div>
                <Textarea label="Work done" rows={3} value={it.workDone} disabled={!editable} onChange={(e) => upd(k, { workDone: e.target.value })} />
              </div>
            ))}
          </div>
        ) : <Empty title="No classes in your timetable for this day" hint="You can still add the work you did below." />}
        {editable && batches.length > 0 && (
          <button className="btn-secondary mt-3" onClick={() => setItems((xs) => [...xs, { batchId: batches[0].id, subjectId: null, sessionId: null, lessonPlanId: null, workDone: '', present: null, total: null, label: batches[0].code }])}>
            <Plus className="h-4 w-4" /> Add other work
          </button>
        )}
        {items.some((i) => !i.sessionId) && editable && (
          <div className="mt-3 space-y-2">
            {items.map((it, k) => !it.sessionId && (
              <label key={k} className="block text-sm"><span className="label">Batch for “{it.workDone.slice(0, 30) || 'other work'}”</span>
                <select className="input w-auto" value={it.batchId} onChange={(e) => upd(k, { batchId: e.target.value, label: batches.find((b) => b.id === e.target.value)?.code })}>
                  {batches.map((b) => <option key={b.id} value={b.id}>{b.code} · {b.name}</option>)}
                </select>
              </label>
            ))}
          </div>
        )}
      </Card>

      <Card title="Notes for the day (optional)">
        <Textarea rows={3} value={summary} disabled={!editable} onChange={(e) => setSummary(e.target.value)} placeholder="Anything the Academic Manager should know" />
        {editable ? (
          <button className="btn-primary mt-3" disabled={save.isPending || !items.length || items.some((i) => i.workDone.trim().length < 2)} onClick={() => save.mutate(undefined)}>
            {save.isPending ? <Spinner /> : pre.data.existing ? 'Update' : 'Send daily update'}
          </button>
        ) : <p className="mt-2 text-xs text-slate-500">This day can no longer be changed.</p>}
      </Card>

      <Card title="This month" bodyClass="p-0">
        {history.data?.items.length ? (
          <table className="min-w-full divide-y divide-slate-100 text-sm">
            <thead className="bg-slate-50"><tr><th className="th">Date</th><th className="th">Classes</th><th className="th">Sent</th></tr></thead>
            <tbody className="divide-y divide-slate-100">
              {history.data.items.map((u: any) => <tr key={u.id}><td className="td">{dayLabel(u.date)}</td><td className="td">{u.items.length}</td><td className="td">{time(u.submittedAt)}</td></tr>)}
            </tbody>
          </table>
        ) : <Empty title="No updates this month yet" />}
      </Card>
    </div>
  );
}

function AllUpdates() {
  const [date, setDate] = useState(todayIso());
  const { data, isLoading } = useGet<any>(`/teaching/daily-updates${qs({ date })}`);
  const { can } = useAuth();
  const remind = useMut((ids: string[]) => api('/administration/reminders', { body: { kind: 'DAILY_UPDATE', userIds: ids, date } }), { success: (r: any) => `Reminder sent to ${r.sent}` });
  if (isLoading || !data) return <PageLoader />;
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end gap-3">
        <label className="text-sm"><span className="label">Date</span><input className="input w-auto" type="date" value={date} max={todayIso()} onChange={(e) => e.target.value && setDate(e.target.value)} /></label>
        <button className="btn-secondary" onClick={() => download(`/teaching/daily-updates${qs({ date, format: 'csv' })}`, `daily-updates-${dayLabel(date)}.csv`)}><Download className="h-4 w-4" /> Export</button>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <Stat label="Updates sent" value={data.updates.length} tone="green" />
        <Stat label="Had classes, no update" value={data.missing.length} tone={data.missing.length ? 'rose' : 'brand'} />
      </div>
      {data.missing.length > 0 && (
        <Card title="No update yet" actions={can('academics:manage', 'users:manage') && <button className="btn-secondary btn-sm" disabled={remind.isPending} onClick={() => remind.mutate(data.missing.map((m: any) => m.id))}>Remind them</button>}>
          <div className="flex flex-wrap gap-2">{data.missing.map((m: any) => <Badge key={m.id} status="FAILED">{m.name}</Badge>)}</div>
        </Card>
      )}
      {data.updates.length ? data.updates.map((u: any) => (
        <Card key={u.id} title={<span className="flex items-center gap-2">{u.teacher.name} <span className="text-xs font-normal text-slate-500">sent {time(u.submittedAt)}{u.updatedAt !== u.submittedAt ? `, changed ${time(u.updatedAt)}` : ''}</span></span>}>
          <div className="space-y-3 text-sm">
            {u.items.map((i: any) => (
              <div key={i.id}>
                <div className="text-xs text-slate-500">{i.batch?.code}{i.subject ? ` · ${i.subject.name}` : ''}{i.total != null ? ` · attendance ${i.present ?? 0}/${i.total}` : ''}{i.lessonPlan ? ` · plan: ${i.lessonPlan.topic}` : ''}</div>
                <div className="whitespace-pre-line">{i.workDone}</div>
              </div>
            ))}
            {u.summary && <div className="rounded bg-slate-50 p-2 text-slate-700">{u.summary}</div>}
          </div>
        </Card>
      )) : <Empty title={`No updates for ${dayLabel(date)}`} />}
    </div>
  );
}
