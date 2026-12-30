/** Broadcast report: live status bar, funnel, timeline, controls, recipient-level delivery details. */
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  AlertTriangle, ArrowLeft, Ban, CalendarClock, CheckCheck, CheckCircle2, Clock, Copy, Download, Eye, MessageCircle, MessageSquareReply, Pause, Pencil, Play, RotateCcw, Search, Send, SkipForward, Undo2, Users, XCircle,
} from 'lucide-react';
import { api, download } from '@/lib/api';
import { useGet, useMut } from '@/lib/hooks';
import { ago, dt, num, t as time } from '@/lib/format';
import { DataTable } from '@/components/DataTable';
import { Badge, cx, Modal, PageHeader, PageLoader, useDebounced } from '@/components/ui';
import { eta, fillPreview, PhonePreview, pct, progressOf, SAMPLE_VARS, StatusBar, useHourlyLimit } from '@/components/wa/WaKit';

const FILTERS = [
  { key: '', label: 'All' }, { key: 'PENDING', label: 'Pending' }, { key: 'SENT', label: 'Sent' }, { key: 'DELIVERED', label: 'Delivered' },
  { key: 'READ', label: 'Read' }, { key: 'REPLIED', label: 'Replied' }, { key: 'FAILED', label: 'Failed' }, { key: 'SKIPPED', label: 'Skipped' },
];

function describeAudience(a: any) {
  const out: string[] = [];
  const l = (s: string) => s.replace(/_/g, ' ').toLowerCase();
  if (a?.leads) out.push(`Leads${a.leads.statuses?.length ? ` in ${a.leads.statuses.map(l).join(', ')}` : ''}${a.leads.sources?.length ? ` · from ${a.leads.sources.join(', ')}` : ''}${a.leads.courseIds?.length ? ` · ${a.leads.courseIds.length} course(s)` : ''}${a.leads.ownerIds?.length ? ` · ${a.leads.ownerIds.length} counselor(s)` : ''}`);
  if (a?.students) out.push(`Students${a.students.statuses?.length ? ` (${a.students.statuses.map(l).join(', ')})` : ''}${a.students.batchIds?.length ? ` · ${a.students.batchIds.length} batch(es)` : a.students.courseIds?.length ? ` · ${a.students.courseIds.length} course(s)` : ''}${a.students.feeStatus && a.students.feeStatus !== 'ANY' ? ` · fee ${l(a.students.feeStatus)}` : ''}`);
  if (a?.manual?.length) out.push(`Uploaded list · ${num(a.manual.length)} rows`);
  return out.length ? out : ['—'];
}

export default function BroadcastDetail() {
  const { id } = useParams();
  const nav = useNavigate();
  const b = useGet<any>(`/whatsapp/broadcasts/${id}`, { refetchInterval: (q: any) => (['SENDING', 'SCHEDULED'].includes(q.state.data?.status) ? 4000 : false) });
  const tpl = useGet<{ items: any[]; previous: any[] }>('/whatsapp/templates?all=1');
  const [filter, setFilter] = useState('');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const hourly = useHourlyLimit();
  const [cancelOpen, setCancelOpen] = useState(false);
  const dq = useDebounced(q, 300);
  const live = ['SENDING', 'SCHEDULED'].includes(b.data?.status);
  const rec = useGet<any>(`/whatsapp/broadcasts/${id}/recipients?page=${page}&pageSize=25${filter ? `&status=${filter}` : ''}${dq ? `&q=${encodeURIComponent(dq)}` : ''}`, { refetchInterval: live ? 4000 : false });
  const act = (path: string, success: string) => useMut(() => api(`/whatsapp/broadcasts/${id}/${path}`, { body: {} }), { success, invalidate: ['/whatsapp/broadcasts'] });
  const pause = act('pause', 'Broadcast paused');
  const resume = act('resume', 'Broadcast resumed');
  const cancel = useMut(() => api(`/whatsapp/broadcasts/${id}/cancel`, { body: {} }), { success: 'Broadcast cancelled', invalidate: ['/whatsapp/broadcasts'], onSuccess: () => setCancelOpen(false) });
  const retry = useMut(() => api(`/whatsapp/broadcasts/${id}/retry-failed`, { body: {} }), { success: (r: any) => `${num(r.requeued)} failed message(s) queued again`, invalidate: ['/whatsapp/broadcasts'] });
  const unschedule = useMut(() => api(`/whatsapp/broadcasts/${id}/unschedule`, { body: {} }), { success: 'Moved back to draft', invalidate: ['/whatsapp/broadcasts'], onSuccess: () => nav(`/staff/whatsapp/broadcasts/${id}/edit`) });
  const dup = useMut(() => api(`/whatsapp/broadcasts/${id}/duplicate`, { body: {} }), { success: 'Copied as a new draft', invalidate: ['/whatsapp/broadcasts'], onSuccess: (r: any) => nav(`/staff/whatsapp/broadcasts/${r.id}/edit`) });

  if (b.isLoading) return <PageLoader />;
  if (!b.data) return null;
  const x = b.data;
  const s = x.stats;
  const template = [...(tpl.data?.items ?? []), ...(tpl.data?.previous ?? [])].find((t) => t.name === x.templateName && t.language === (x.templateLanguage || 'en'));
  const body = x.preview ?? (x.messageType === 'TEMPLATE' ? fillPreview(x.content, x.templateParams ?? [], SAMPLE_VARS) : fillPreview(x.content, [], SAMPLE_VARS));
  const prog = progressOf(s);
  const retryable = s.failed - (x.failures ?? []).reduce((n: number, f: any) => n + (f.permanent ? f.count : 0), 0);

  const funnel = [
    { k: 'Audience', n: s.total, of: null, icon: Users, c: 'bg-slate-500', tone: 'text-slate-700' },
    { k: 'Sent', n: s.sent, of: s.total, icon: Send, c: 'bg-emerald-300', tone: 'text-emerald-700' },
    { k: 'Delivered', n: s.delivered, of: s.sent, icon: CheckCheck, c: 'bg-emerald-500', tone: 'text-emerald-700' },
    { k: 'Read', n: s.read, of: s.delivered, icon: Eye, c: 'bg-sky-500', tone: 'text-sky-700' },
    { k: 'Replied', n: s.replied, of: s.sent, icon: MessageSquareReply, c: 'bg-violet-500', tone: 'text-violet-700' },
  ];
  const timeline = [
    { k: 'Created', at: x.createdAt, icon: Pencil, note: `by ${x.createdByName}` },
    x.scheduledAt && { k: 'Scheduled for', at: x.scheduledAt, icon: CalendarClock },
    x.startedAt && { k: 'Sending started', at: x.startedAt, icon: Play },
    x.status === 'PAUSED' && { k: 'Paused', at: x.updatedAt, icon: Pause, note: x.pausedReason },
    x.completedAt && { k: x.status === 'CANCELLED' ? 'Cancelled' : 'Completed', at: x.completedAt, icon: x.status === 'CANCELLED' ? Ban : CheckCircle2 },
  ].filter(Boolean) as { k: string; at: string; icon: any; note?: string }[];

  return (
    <div>
      <PageHeader
        back={<Link to="/staff/whatsapp/broadcasts" className="mb-2 inline-flex items-center gap-1 text-sm text-slate-500 hover:text-slate-800"><ArrowLeft className="h-4 w-4" /> Broadcasts</Link>}
        title={<span className="flex flex-wrap items-center gap-3">{x.name}<Badge status={x.status} /></span>}
        subtitle={<>{x.code} · {x.messageType === 'TEMPLATE' ? <>template <span className="font-mono">{x.templateName}</span></> : 'free-text message'}{x.description && <> · {x.description}</>}</>}
        actions={<>
          {x.status === 'DRAFT' && <Link to={`/staff/whatsapp/broadcasts/${id}/edit`} className="btn-primary"><Pencil className="h-4 w-4" /> Edit draft</Link>}
          {['SENDING', 'SCHEDULED'].includes(x.status) && <button className="btn-secondary" onClick={() => pause.mutate(undefined)} disabled={pause.isPending}><Pause className="h-4 w-4" /> Pause</button>}
          {x.status === 'PAUSED' && <button className="btn-success" onClick={() => resume.mutate(undefined)} disabled={resume.isPending}><Play className="h-4 w-4" /> Resume</button>}
          {x.status === 'SCHEDULED' && <button className="btn-secondary" onClick={() => unschedule.mutate(undefined)}><Undo2 className="h-4 w-4" /> Unschedule & edit</button>}
          {retryable > 0 && !['DRAFT', 'CANCELLED'].includes(x.status) && <button className="btn-secondary" onClick={() => retry.mutate(undefined)} disabled={retry.isPending}><RotateCcw className="h-4 w-4" /> Retry {num(retryable)} failed</button>}
          {['SCHEDULED', 'SENDING', 'PAUSED'].includes(x.status) && <button className="btn-ghost text-rose-600" onClick={() => setCancelOpen(true)}><XCircle className="h-4 w-4" /> Cancel</button>}
          <button className="btn-ghost" onClick={() => dup.mutate(undefined)} title="Duplicate"><Copy className="h-4 w-4" /></button>
          {s.total > 0 && <button className="btn-ghost" onClick={() => download(`/whatsapp/broadcasts/${id}/export${filter ? `?status=${filter}` : ''}`, `${x.code}-report.csv`)} title="Export CSV"><Download className="h-4 w-4" /></button>}
        </>}
      />

      {x.status === 'SENDING' && x.quota && x.quota.remaining === 0 && s?.pending > 0 && (
        <div className="mb-4 flex items-start gap-2 rounded-lg border border-sky-200 bg-sky-50 px-4 py-3 text-sm text-sky-900">
          <Clock className="mt-0.5 h-4 w-4 shrink-0" />
          <span><b>Hourly limit reached:</b> {x.quota.limit} WhatsApp broadcast messages were sent in the last hour. The remaining {s.pending.toLocaleString('en-IN')} are queued and go out automatically{x.quota.nextSlotAt ? <> from <b>{new Date(x.quota.nextSlotAt).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}</b></> : ''}. Nothing to do.</span>
        </div>
      )}
      {x.status === 'PAUSED' && x.pausedReason && (
        <div className="mb-4 flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" /><span><b>Paused:</b> {x.pausedReason}. Fix the issue (e.g. WhatsApp settings), then resume.</span></div>
      )}

      {/* Status bar */}
      <section className="card mb-5 p-5">
        <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Broadcast status</p>
            <p className="mt-1 flex items-baseline gap-2">
              <span className="text-3xl font-bold">{x.status === 'DRAFT' ? '—' : `${prog}%`}</span>
              <span className="text-sm text-slate-500">
                {x.status === 'SCHEDULED' ? `starts ${ago(x.scheduledAt)}` : x.status === 'SENDING' ? <>processed · {eta(s, x.ratePerMinute, hourly) ?? 'finishing…'}</> : x.status === 'COMPLETED' ? `finished ${ago(x.completedAt)}` : x.status === 'DRAFT' ? 'not launched yet' : x.status.toLowerCase()}
              </span>
            </p>
          </div>
          <div className="text-right text-sm text-slate-600">
            <p><b className="text-slate-900">{num(s.total - s.pending)}</b> of <b className="text-slate-900">{num(s.total)}</b> recipients processed</p>
            <p className="text-xs text-slate-500">Speed {x.ratePerMinute}/min · max {num(x.quota?.limit ?? hourly)}/hour{x.status === 'SENDING' && <span className="ml-2 inline-flex items-center gap-1 text-emerald-700"><span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-500" />live</span>}</p>
          </div>
        </div>
        <StatusBar s={s} height="h-4" legend />
      </section>

      {/* Funnel */}
      <section className="mb-5 grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-7">
        {funnel.map((f) => (
          <div key={f.k} className="card p-4">
            <div className="flex items-center justify-between"><p className="text-xs font-medium uppercase tracking-wide text-slate-500">{f.k}</p><f.icon className={cx('h-4 w-4', f.tone)} /></div>
            <p className="mt-1 text-2xl font-bold">{num(f.n)}</p>
            {f.of != null && <><div className="mt-2 h-1.5 rounded-full bg-slate-100"><div className={cx('h-full rounded-full', f.c)} style={{ width: `${pct(f.n, f.of)}%` }} /></div><p className={cx('mt-1 text-xs font-medium', f.tone)}>{pct(f.n, f.of)}% <span className="font-normal text-slate-400">of {f.k === 'Read' ? 'delivered' : f.k === 'Delivered' || f.k === 'Replied' ? 'sent' : 'audience'}</span></p></>}
          </div>
        ))}
        <div className="card p-4"><div className="flex items-center justify-between"><p className="text-xs font-medium uppercase tracking-wide text-slate-500">Failed</p><XCircle className="h-4 w-4 text-rose-600" /></div><p className="mt-1 text-2xl font-bold text-rose-700">{num(s.failed)}</p><p className="mt-1 text-xs text-slate-500">{pct(s.failed, s.total)}% of audience</p></div>
        <div className="card p-4"><div className="flex items-center justify-between"><p className="text-xs font-medium uppercase tracking-wide text-slate-500">Skipped</p><SkipForward className="h-4 w-4 text-slate-500" /></div><p className="mt-1 text-2xl font-bold">{num(s.skipped)}</p><p className="mt-1 text-xs text-slate-500">opted out / cancelled</p></div>
      </section>

      {x.failures?.length > 0 && (
        <section className="card mb-5 p-5">
          <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">Why messages failed</p>
          <ul className="divide-y divide-slate-100 text-sm">
            {x.failures.map((f: any, i: number) => (
              <li key={i} className="flex items-start gap-3 py-2"><b className="w-12 shrink-0 text-right text-rose-700">{num(f.count)}</b><span className="min-w-0 break-words">{f.reason ?? 'Unknown reason'}{f.permanent && <span className="ml-2 text-xs text-slate-500">not retried</span>}</span></li>
            ))}
          </ul>
        </section>
      )}

      <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_340px]">
        {/* Recipients */}
        <div className="min-w-0">
          <DataTable
            rows={rec.data?.items ?? []}
            loading={rec.isLoading}
            total={rec.data?.total}
            page={page}
            pageSize={25}
            onPage={setPage}
            onRowClick={(r: any) => r.conversationId && nav(`/staff/whatsapp?c=${r.conversationId}`)}
            toolbar={
              <div className="flex flex-wrap items-center gap-2">
                <div className="flex flex-wrap gap-1">
                  {FILTERS.map((f) => {
                    const n = f.key === '' ? s.total : f.key === 'PENDING' ? s.pending : f.key === 'REPLIED' ? s.replied : f.key === 'FAILED' ? s.failed : f.key === 'SKIPPED' ? s.skipped : s[f.key];
                    return <button key={f.key} className={cx('chip ring-1 ring-inset', filter === f.key ? 'bg-brand-600 text-white ring-brand-600' : 'bg-white text-slate-600 ring-slate-200 hover:bg-slate-50')} onClick={() => { setFilter(f.key); setPage(1); }}>{f.label} <span className="opacity-70">{num(n ?? 0)}</span></button>;
                  })}
                </div>
                <div className="relative ml-auto w-56"><Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" /><input className="input pl-9" placeholder="Name or number" value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} /></div>
              </div>
            }
            columns={[
              { key: 'who', header: 'Recipient', cell: (r: any) => <div><p className="font-medium">{r.name}</p><p className="font-mono text-xs text-slate-500">{r.phone}</p></div> },
              {
                key: 'link', header: 'Linked to', cell: (r: any) => (
                  <div className="flex gap-1" onClick={(e) => e.stopPropagation()}>
                    {r.studentId && <Link className="chip bg-emerald-50 text-emerald-700 hover:underline" to={`/staff/students/${r.studentId}`}>Student</Link>}
                    {r.leadId && <Link className="chip bg-indigo-50 text-indigo-700 hover:underline" to={`/staff/leads/${r.leadId}`}>Lead</Link>}
                    {!r.studentId && !r.leadId && <span className="text-xs text-slate-400">Uploaded</span>}
                  </div>
                ),
              },
              { key: 'status', header: 'Status', cell: (r: any) => <div className="flex flex-wrap gap-1"><Badge status={r.status} />{r.repliedAt && <Badge status="REPLIED">Replied</Badge>}</div> },
              {
                key: 'when', header: 'Sent → delivered → read → replied', cell: (r: any) => r.sentAt ? (
                  <span className="whitespace-nowrap text-xs text-slate-600">
                    {dt(r.sentAt)}
                    {[r.deliveredAt, r.readAt, r.repliedAt].map((v, i) => <span key={i} className={v ? '' : 'text-slate-300'}> → {v ? time(v) : '—'}</span>)}
                  </span>
                ) : <span className="text-xs text-slate-400">—</span>,
              },
              { key: 'error', header: 'Details', cell: (r: any) => r.error ? <span className="block max-w-[180px] truncate text-xs text-rose-700" title={r.error}>{r.error}</span> : r.conversationId ? <span className="inline-flex items-center gap-1 text-xs text-brand-700"><MessageCircle className="h-3 w-3" /> Chat</span> : <span className="text-xs text-slate-400">—</span> },
            ]}
            empty={<p className="p-8 text-center text-sm text-slate-500">{x.status === 'DRAFT' ? 'Recipients are captured when the broadcast is launched.' : 'No recipients match this filter.'}</p>}
          />
        </div>

        {/* Message + details */}
        <aside className="space-y-4">
          <PhonePreview m={{ headerType: x.mediaUrl ? x.mediaType : template?.headerType ?? 'NONE', header: template?.header, mediaUrl: x.mediaUrl || template?.headerMediaUrl, body, footer: template?.footer, buttons: template?.buttons }} />
          <div className="card divide-y divide-slate-100 text-sm">
            {[
              ['Message', x.messageType === 'TEMPLATE' ? 'Approved template' : 'Free text (24h window)'],
              x.templateName && ['Template', <span key="t" className="font-mono text-xs">{x.templateName} · {x.templateLanguage} · {x.templateCategory?.toLowerCase()}</span>],
              x.mediaUrl && ['Media', <a key="m" className="link text-xs" href={x.mediaUrl} target="_blank" rel="noreferrer">{x.mediaType?.toLowerCase()} ↗</a>],
              ['Audience', <ul key="a" className="space-y-0.5 text-xs">{describeAudience(x.audience).map((l) => <li key={l}>{l}</li>)}</ul>],
              x.status !== 'DRAFT' && ['Sent via', x.provider === 'META' ? 'Meta (direct)' : 'Chatwoot'],
              ['Speed', `${x.ratePerMinute} messages / minute`],
              ['Created by', x.createdByName],
            ].filter(Boolean).map(([k, v]: any) => <div key={k} className="grid grid-cols-[96px_1fr] gap-2 px-4 py-2.5"><span className="text-xs text-slate-500">{k}</span><span className="min-w-0">{v}</span></div>)}
          </div>
          <div className="card p-4">
            <p className="mb-3 text-xs font-semibold uppercase tracking-wide text-slate-500">Timeline</p>
            <ol className="relative space-y-4 border-l border-slate-200 pl-5">
              {timeline.map((e) => (
                <li key={e.k} className="relative">
                  <span className="absolute -left-[27px] flex h-5 w-5 items-center justify-center rounded-full bg-white ring-2 ring-slate-200"><e.icon className="h-3 w-3 text-slate-600" /></span>
                  <p className="text-sm font-medium">{e.k}</p>
                  <p className="text-xs text-slate-500"><Clock className="mr-1 inline h-3 w-3" />{dt(e.at)}{e.note && <> · {e.note}</>}</p>
                </li>
              ))}
            </ol>
          </div>
        </aside>
      </div>

      <Modal open={cancelOpen} onClose={() => setCancelOpen(false)} title="Cancel this broadcast?" size="sm" footer={<><button className="btn-secondary" onClick={() => setCancelOpen(false)}>Keep it</button><button className="btn-danger" disabled={cancel.isPending} onClick={() => cancel.mutate(undefined)}>Cancel broadcast</button></>}>
        <p className="text-sm text-slate-600">{num(s.pending)} message(s) not yet sent will be skipped. Messages already sent cannot be recalled. This cannot be undone, but you can duplicate the broadcast later.</p>
      </Modal>
    </div>
  );
}
