import { useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { Check, CornerUpLeft, X } from 'lucide-react';
import { api } from '@/lib/api';
import { useGet, useMut } from '@/lib/hooks';
import { ago, dt, inr, label } from '@/lib/format';
import { Badge, Card, cx, Empty, Modal, PageHeader, PageLoader, Spinner, Tabs, Textarea } from '@/components/ui';

const URG: Record<string, string> = { HIGH: 'bg-rose-50 text-rose-700 ring-rose-200', MEDIUM: 'bg-amber-50 text-amber-700 ring-amber-200', LOW: 'bg-slate-50 text-slate-600 ring-slate-200' };
/** Urgency is a plain rule (time waiting, whether a student or teacher is held up, amount); the reasons are shown. */
function Urgency({ u }: { u?: { level: string; reasons: string[] } }) {
  if (!u || u.level === 'NONE') return null;
  return <span className={cx('chip ring-1 ring-inset', URG[u.level])} title={u.reasons.join(' · ') || 'Recently raised'}>{label(u.level)} urgency</span>;
}
/** What happened to the previous request for the same record, so the approver sees what was asked to change. */
function Previous({ p }: { p?: { status: string; decidedAt?: string | null; comment?: string | null } | null }) {
  if (!p) return null;
  return <div className="rounded-lg bg-sky-50 p-3 text-sm text-sky-900"><p className="font-medium">Sent again after an earlier request was {label(p.status).toLowerCase()}{p.decidedAt ? ` on ${dt(p.decidedAt)}` : ''}</p>{p.comment && <p className="mt-0.5">Approver's comment then: “{p.comment}”</p>}</div>;
}

function Detail({ id, onClose }: { id: string; onClose: () => void }) {
  const { data: r, isLoading } = useGet<any>(`/approvals/${id}`);
  const [comment, setComment] = useState('');
  const m = useMut((action: string) => api(`/approvals/${id}/act`, { body: { action, comment: comment || undefined } }), { success: (x: any) => `Request ${x.status === 'PENDING' ? 'moved to next level' : x.status.toLowerCase()}`, invalidate: ['/approvals', '/dashboard', '/crm', '/students', '/finance', '/exams'], onSuccess: onClose });
  return (
    <Modal open onClose={onClose} title="Approval request" size="lg" footer={r?.canAct && <>
      <button className="btn-secondary" disabled={m.isPending || !comment} onClick={() => m.mutate('RETURN')} title="Comment required"><CornerUpLeft className="h-4 w-4" /> Return</button>
      <button className="btn-danger" disabled={m.isPending || !comment} onClick={() => m.mutate('REJECT')} title="Comment required"><X className="h-4 w-4" /> Reject</button>
      <button className="btn-success" disabled={m.isPending} onClick={() => m.mutate('APPROVE')}>{m.isPending ? <Spinner className="h-4 w-4 text-white" /> : <Check className="h-4 w-4" />} Approve</button>
    </>}>
      {isLoading || !r ? <Spinner /> : (
        <div className="space-y-5">
          <div><p className="text-xs font-semibold uppercase text-slate-500">{r.typeLabel}</p><p className="mt-1 text-lg font-semibold">{r.title}</p><p className="text-sm text-slate-500">Requested by {r.requestedBy} · {dt(r.createdAt)}{r.amount && ` · ${inr(r.amount)}`}</p>
            {r.urgency?.level !== 'NONE' && <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-slate-600"><Urgency u={r.urgency} />{r.urgency?.reasons.join(' · ')}</div>}</div>
          <Previous p={r.previous} />
          {r.payload?.changedSinceLastSubmission && <ChangedMarks c={r.payload.changedSinceLastSubmission} />}
          {r.payload && Object.keys(r.payload).length > 0 && <dl className="grid gap-2 rounded-lg bg-slate-50 p-4 text-sm sm:grid-cols-2">{Object.entries(r.payload).filter(([k, v]) => !/id$/i.test(k) && (v == null || typeof v !== 'object' || (Array.isArray(v) && v.every((x) => typeof x !== 'object')))).map(([k, v]) => <div key={k}><dt className="text-xs uppercase text-slate-500">{label(k)}</dt><dd>{Array.isArray(v) ? (v.length ? v.join('; ') : 'None') : String(v)}</dd></div>)}</dl>}
          <ol className="space-y-2">
            {(r.levels as any[]).map((l, i) => {
              const act = r.actions.find((a: any) => a.level === l.level);
              const state = act ? act.action : r.status === 'PENDING' && r.currentLevel === i + 1 ? 'WAITING' : r.currentLevel > i + 1 ? 'APPROVE' : '';
              return <li key={i} className="flex items-start gap-3 text-sm"><span className={cx('mt-0.5 flex h-6 w-6 items-center justify-center rounded-full text-xs font-bold', state === 'APPROVE' ? 'bg-emerald-500 text-white' : state === 'REJECT' ? 'bg-rose-500 text-white' : state === 'WAITING' ? 'bg-amber-400 text-white' : 'bg-slate-200 text-slate-500')}>{i + 1}</span><div><p className="font-medium">{label(l.role)}{l.minAmount ? ` (≥ ${inr(l.minAmount)})` : ''}</p>{act ? <p className="text-slate-500">{label(act.action)} by {act.userName} · {ago(act.createdAt)}{act.comment && ` — “${act.comment}”`}</p> : state === 'WAITING' && <p className="text-amber-700">Awaiting decision</p>}</div></li>;
            })}
          </ol>
          {r.canAct && <Textarea label="Comment" value={comment} onChange={(e) => setComment(e.target.value)} hint="Required to reject or return." />}
          {!r.canAct && r.status === 'PENDING' && <p className="text-sm text-slate-500">This request is waiting for another approver.</p>}
        </div>
      )}
    </Modal>
  );
}

function ChangedMarks({ c }: { c: any }) {
  const items: any[] = Array.isArray(c) ? c : c?.changes ?? c?.items ?? [];
  if (!items.length) return <p className="text-sm text-slate-500">No marks changed since the last submission.</p>;
  return <div className="rounded-lg border border-slate-100 p-3 text-sm"><p className="font-medium">Changed since the last submission ({items.length})</p><ul className="mt-1 space-y-0.5 text-slate-600">{items.slice(0, 50).map((x, i) => <li key={i}>{x.student ?? x.name ?? x.studentCode ?? 'Student'}: {String(x.from ?? x.before ?? '—')} → {String(x.to ?? x.after ?? '—')}</li>)}</ul></div>;
}

export default function Approvals() {
  const { id } = useParams();
  const nav = useNavigate();
  const [sp, setSp] = useSearchParams();
  const box = (sp.get('box') as 'mine' | 'requested' | 'all') || 'mine';
  const sort = sp.get('sort') || (box === 'mine' ? 'urgency' : 'newest');
  const { data, isLoading } = useGet<any>(`/approvals?box=${box}&sort=${sort}`);
  return (
    <div>
      <PageHeader title="Approvals" subtitle="One queue for admissions, fees, internal marks, attendance edits, results and certificates. Most urgent first; only the named approver decides, and the decision and time are recorded." />
      <div className="flex flex-wrap items-end justify-between gap-3">
        <Tabs value={box} onChange={(k) => setSp({ box: k })} tabs={[{ key: 'mine', label: 'Awaiting me' }, { key: 'requested', label: 'Raised by me' }, { key: 'all', label: 'All' }]} />
        {box !== 'requested' && <label className="mb-4 text-sm"><span className="mr-2 text-slate-500">Sort</span><select className="input w-auto" value={sort} onChange={(e) => setSp({ box, sort: e.target.value })}><option value="urgency">Most urgent first</option><option value="newest">Newest first</option></select></label>}
      </div>
      {isLoading ? <PageLoader /> : (
        <Card bodyClass="p-0">
          {data.items.length ? <ul className="divide-y divide-slate-100">{data.items.map((r: any) => (
            <li key={r.id}><button className="flex w-full flex-col gap-1 px-5 py-4 text-left hover:bg-slate-50 sm:flex-row sm:items-center sm:justify-between" onClick={() => nav(`/staff/approvals/${r.id}?box=${box}&sort=${sort}`)}>
              <div><p className="text-xs font-semibold uppercase text-slate-500">{r.typeLabel}</p><p className="font-medium">{r.title}</p><p className="text-xs text-slate-500">by {r.requestedBy} · {ago(r.createdAt)} · level {r.currentLevel}/{(r.levels as any[]).length || 1}{r.previous ? ` · resubmitted (was ${label(r.previous.status).toLowerCase()})` : ''}</p>{r.urgency?.reasons.length > 0 && <p className="text-xs text-slate-500">{r.urgency.reasons.join(' · ')}</p>}</div>
              <div className="flex items-center gap-2">{r.amount && <span className="text-sm font-medium">{inr(r.amount)}</span>}<Urgency u={r.urgency} /><Badge status={r.status} />{r.canAct && <Badge status="PENDING">Your action</Badge>}</div>
            </button></li>
          ))}</ul> : <Empty title={box === 'mine' ? 'Nothing awaiting your approval' : 'No requests'} />}
        </Card>
      )}
      {id && <Detail id={id} onClose={() => nav(`/staff/approvals?box=${box}&sort=${sort}`)} />}
    </div>
  );
}
