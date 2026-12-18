import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Clock, Download, FileText, Mail, MessageSquare, Phone, PhoneCall, Plus, Sparkles } from 'lucide-react';
import { toast } from 'sonner';
import { api, download, qs } from '@/lib/api';
import { useCourses, useGet, useMut } from '@/lib/hooks';
import { useAuth } from '@/lib/auth';
import { ago, dt, label, toLocalInput } from '@/lib/format';
import { Badge, Card, cx, Empty, Input, Modal, PageHeader, PageLoader, Select, Spinner, Stat, Tabs, Textarea } from '@/components/ui';

type Tab = 'calls' | 'messages' | 'templates' | 'optouts' | 'report';
const TZ = 'Asia/Kolkata';
const todayIso = () => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date());
const MSG_TONE: Record<string, string> = { SENT: 'APPROVED', QUEUED: 'PENDING', SENDING: 'PENDING', FAILED: 'FAILED', SKIPPED: 'CANCELLED', OPTED_OUT: 'CANCELLED' };

/**
 * Sales workspace (client document §3): the caller's daily call list ordered by lead score and best time to call,
 * call outcomes and notes, email and text from templates with an opt-out list, and the team report.
 * Scores, best times and follow-up dates are rules that show their reasons; AI only drafts, and drafts are sent
 * only after the caller ticks that they reviewed the message.
 */
export default function Sales() {
  const { can } = useAuth();
  const manager = can('leads:read_all');
  const canManage = can('leads:assign');
  const [tab, setTab] = useState<Tab>('calls');
  const meta = useGet<any>('/sales/meta', { staleTime: 60_000 });
  const tabs = [
    { key: 'calls' as const, label: 'Call list' },
    { key: 'messages' as const, label: 'Email & SMS' },
    { key: 'templates' as const, label: 'Templates' },
    { key: 'optouts' as const, label: 'Opt-out list' },
    ...(manager ? [{ key: 'report' as const, label: 'Team report' }] : []),
  ];
  if (meta.isLoading || !meta.data) return <PageLoader />;
  return (
    <div className="space-y-6">
      <PageHeader title="Sales workspace" subtitle="Your call list for the day, call notes, email and SMS from templates, and the team report." />
      <Tabs tabs={tabs} value={tab} onChange={setTab} />
      {tab === 'calls' && <CallList meta={meta.data} manager={manager} />}
      {tab === 'messages' && <Messages meta={meta.data} />}
      {tab === 'templates' && <Templates canManage={canManage} meta={meta.data} />}
      {tab === 'optouts' && <OptOuts canManage={canManage} />}
      {tab === 'report' && <Report />}
    </div>
  );
}

// ───────────── Call list ─────────────

function CallList({ meta, manager }: { meta: any; manager: boolean }) {
  const [date, setDate] = useState(todayIso());
  const [userId, setUserId] = useState('');
  const { data, isLoading } = useGet<any>(`/sales/queue${qs({ date, userId })}`);
  const [logFor, setLogFor] = useState<any>(null);
  const [msgFor, setMsgFor] = useState<any>(null);
  const crm: any[] = meta.callers ?? [];
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end gap-3">
        <label className="text-sm"><span className="label">Day</span><input type="date" className="input w-auto" value={date} onChange={(e) => e.target.value && setDate(e.target.value)} /></label>
        {manager && crm.length > 0 && <label className="text-sm"><span className="label">Caller</span><select className="input w-auto" value={userId} onChange={(e) => setUserId(e.target.value)}><option value="">Me</option>{crm.map((u: any) => <option key={u.id} value={u.id}>{u.name}</option>)}</select></label>}
      </div>
      {isLoading || !data ? <PageLoader /> : <>
        <div className="grid gap-4 sm:grid-cols-4">
          <Stat label="On the list" value={data.stats.listed} icon={<PhoneCall className="h-5 w-5" />} />
          <Stat label="Calls today" value={data.stats.calledToday} tone="sky" />
          <Stat label="Connected" value={data.stats.connectedToday} tone="green" />
          <Stat label="Follow-ups due" value={data.stats.followUpsDue} tone={data.stats.followUpsDue ? 'amber' : 'brand'} />
        </div>
        <Card bodyClass="p-0" title={`Call list · ${data.dateLabel}`}>
          <p className="px-5 pt-3 text-xs text-slate-500">Ordered by: not yet called today, best time to call now, then lead score. Hover a score to see why.</p>
          {data.items.length ? <ul className="divide-y divide-slate-100">{data.items.map((l: any) => (
            <li key={l.id} className={cx('flex flex-col gap-2 px-5 py-4 sm:flex-row sm:items-center sm:justify-between', l.calledToday && 'opacity-60')}>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span title={l.reasons.join(' · ')} className={cx('chip ring-1 ring-inset', l.score >= 60 ? 'bg-emerald-50 text-emerald-700 ring-emerald-200' : l.score >= 35 ? 'bg-amber-50 text-amber-700 ring-amber-200' : 'bg-slate-50 text-slate-600 ring-slate-200')}>Score {l.score}</span>
                  <Link to={`/staff/leads/${l.id}`} className="font-medium text-slate-900 hover:text-brand-700">{l.name}</Link>
                  <Badge status={l.status} />
                  {l.followUpDue && <Badge status="PENDING">Follow-up due</Badge>}
                  {l.calledToday && <Badge status="APPROVED">Called today</Badge>}
                </div>
                <p className="mt-0.5 text-xs text-slate-500">{l.course?.name ?? 'No course yet'}{l.city ? ` · ${l.city}` : ''} · {l.reasons.slice(0, 3).join(' · ')}</p>
                {l.bestTime && <p className={cx('mt-0.5 flex items-center gap-1 text-xs', l.bestTimeNow ? 'font-medium text-emerald-700' : 'text-slate-500')}><Clock className="h-3 w-3" /> Best time {l.bestTime.label}{l.bestTimeNow ? ' (now)' : ''} — {l.bestTime.basis}</p>}
                {l.lastCall && <p className="mt-0.5 text-xs text-slate-500">Last call {ago(l.lastCall.at)}: {l.lastCall.outcomeLabel}{l.lastCall.objection ? ` · objection: ${meta.objections.find((o: any) => o.value === l.lastCall.objection)?.label}` : ''}{l.lastCall.note && l.lastCall.note !== l.lastCall.outcomeLabel ? ` — “${l.lastCall.note.slice(0, 90)}”` : ''}</p>}
              </div>
              <div className="flex shrink-0 gap-2">
                <a className="btn-secondary btn-sm" href={`tel:${l.phone}`}><Phone className="h-4 w-4" /> {l.phone}</a>
                <button className="btn-primary btn-sm" onClick={() => setLogFor(l)}>Log call</button>
                <button className="btn-secondary btn-sm" onClick={() => setMsgFor(l)} title="Email or SMS"><Mail className="h-4 w-4" /></button>
              </div>
            </li>
          ))}</ul> : <Empty title="No calls due" hint="New leads, follow-ups due and leads with no recent contact appear here." />}
        </Card>
      </>}
      {logFor && <LogCall lead={logFor} meta={meta} onClose={() => setLogFor(null)} />}
      {msgFor && <Modal open onClose={() => setMsgFor(null)} title={`Message to ${msgFor.name}`} size="lg"><Compose meta={meta} leadIds={[msgFor.id]} courseId={msgFor.course?.id} stage={msgFor.status} onSent={() => setMsgFor(null)} /></Modal>}
    </div>
  );
}

function LogCall({ lead, meta, onClose }: { lead: any; meta: any; onClose: () => void }) {
  const [outcome, setOutcome] = useState('');
  const [objection, setObjection] = useState('');
  const [note, setNote] = useState('');
  const [aiSummary, setAiSummary] = useState('');
  const [follow, setFollow] = useState<{ at: string; reason: string } | null>(null);
  const [noFollow, setNoFollow] = useState(false);
  useEffect(() => {
    if (!outcome) return;
    api(`/sales/follow-up-suggestion${qs({ outcome })}`).then((r: any) => { setFollow(r.suggestion ? { at: toLocalInput(new Date(r.suggestion.at)), reason: r.suggestion.reason } : null); setNoFollow(!r.suggestion); }).catch(() => undefined);
  }, [outcome]);
  const summarize = useMut(() => api('/sales/calls/summarize', { body: { note } }), { onSuccess: (r: any) => { setAiSummary(r.summary); if (r.objection !== 'NONE' && !objection) setObjection(r.objection); } });
  const save = useMut(() => api(`/sales/leads/${lead.id}/calls`, { body: { outcome, note, objection: objection || null, aiSummary: aiSummary || undefined, nextFollowUpAt: noFollow ? null : follow ? new Date(follow.at).toISOString() : null } }), {
    success: (r: any) => (r.nextAction === 'APPLICATION' ? 'Call saved. Start the application from the lead page.' : 'Call saved'), invalidate: ['/sales/queue', '/crm'], onSuccess: onClose,
  });
  const closing = outcome === 'NOT_INTERESTED';
  return (
    <Modal open onClose={onClose} title={`Call with ${lead.name}`} size="lg" footer={<>
      <button className="btn-secondary" onClick={onClose}>Cancel</button>
      <button className="btn-primary" disabled={!outcome || save.isPending || (closing && !objection)} onClick={() => save.mutate(undefined)}>{save.isPending ? <Spinner className="h-4 w-4 text-white" /> : 'Save call'}</button>
    </>}>
      <div className="space-y-4">
        <div><p className="label">Outcome</p><div className="flex flex-wrap gap-2">{meta.outcomes.map((o: any) => <button key={o.value} type="button" onClick={() => setOutcome(o.value)} className={cx('rounded-full px-3 py-1.5 text-sm ring-1 ring-inset', outcome === o.value ? 'bg-brand-600 text-white ring-brand-600' : o.connected ? 'bg-white text-slate-700 ring-slate-200 hover:bg-slate-50' : 'bg-slate-50 text-slate-600 ring-slate-200 hover:bg-slate-100')}>{o.label}</button>)}</div></div>
        <Textarea label="Note" value={note} maxLength={3000} onChange={(e) => setNote(e.target.value)} hint="What was discussed, questions asked, what they will do next." />
        {meta.ai.noteSummary && <div className="rounded-lg bg-slate-50 p-3 text-sm">
          <button type="button" className="btn-secondary btn-sm" disabled={note.trim().length < 20 || summarize.isPending} onClick={() => summarize.mutate(undefined)}><Sparkles className="h-4 w-4" /> {summarize.isPending ? 'Summarising…' : 'Summarise and tag objection'}</button>
          {aiSummary && <div className="mt-2"><Textarea label="AI summary (edit before saving)" value={aiSummary} onChange={(e) => setAiSummary(e.target.value)} /></div>}
        </div>}
        <Select label={closing ? 'Reason (objection) — required' : 'Objection raised (optional)'} value={objection} onChange={(e) => setObjection(e.target.value)} placeholder="None" options={meta.objections.map((o: any) => ({ value: o.value, label: o.label }))} />
        {outcome && !closing && outcome !== 'WRONG_NUMBER' && <div className="rounded-lg border border-slate-100 p-3">
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={!noFollow} onChange={(e) => setNoFollow(!e.target.checked)} /> Schedule the next follow-up</label>
          {!noFollow && <div className="mt-2 grid gap-2 sm:grid-cols-2"><Input type="datetime-local" label="Next follow-up" value={follow?.at ?? ''} onChange={(e) => setFollow({ at: e.target.value, reason: follow?.reason ?? '' })} />{follow?.reason && <p className="self-end pb-2 text-xs text-slate-500">Suggested: {follow.reason}</p>}</div>}
        </div>}
        {outcome === 'ADMISSION_CONFIRMED' && <p className="rounded bg-emerald-50 p-2 text-sm text-emerald-800">After saving, open the lead and start the application; the lead becomes a student when the admission is approved.</p>}
      </div>
    </Modal>
  );
}

// ───────────── Email & SMS ─────────────

function Compose({ meta, leadIds, courseId, stage, onSent }: { meta: any; leadIds: string[]; courseId?: string; stage?: string; onSent?: () => void }) {
  const templates = useGet<any>('/sales/templates');
  const [channel, setChannel] = useState<'EMAIL' | 'TEXT'>('EMAIL');
  const [templateId, setTemplateId] = useState('');
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [aiDrafted, setAiDrafted] = useState(false);
  const [reviewed, setReviewed] = useState(false);
  const [purpose, setPurpose] = useState('');
  const [preview, setPreview] = useState<any>(null);
  const list = (templates.data?.items ?? []).filter((t: any) => t.channel === channel);
  const tpl = list.find((t: any) => t.id === templateId);
  useEffect(() => { if (tpl) { setSubject(tpl.subject ?? ''); setBody(tpl.body); setAiDrafted(!!tpl.aiDrafted); setReviewed(false); } }, [templateId]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { setTemplateId(''); setSubject(''); setBody(''); setAiDrafted(false); setPreview(null); }, [channel]);
  const payload = () => ({ channel, leadIds, templateId: templateId || undefined, subject: channel === 'EMAIL' ? subject : undefined, body: channel === 'TEXT' ? undefined : body, aiDrafted, reviewed });
  const draft = useMut(() => api('/sales/messages/draft', { body: { channel, courseId: courseId || null, stage: stage && ['NEW', 'CONTACTED', 'INTERESTED', 'COUNSELLED', 'APPLICATION'].includes(stage) ? stage : null, purpose } }), { onSuccess: (r: any) => { setTemplateId(''); setSubject(r.subject ?? ''); setBody(r.body); setAiDrafted(true); setReviewed(false); } });
  const check = useMut(() => api('/sales/messages/preview', { body: payload() }), { onSuccess: setPreview });
  const send = useMut(() => api('/sales/messages', { body: payload() }), { success: (r: any) => (r.queued ? `${r.queued} queued to send${r.skipped ? `, ${r.skipped} not sent (see history)` : ''}` : r.sent ? 'Sent' : 'Not sent — see the message history for the reason'), invalidate: ['/sales/messages'], onSuccess: () => onSent?.() });
  const ready = meta.channels[channel];
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2">
        <button type="button" className={cx('btn-sm', channel === 'EMAIL' ? 'btn-primary' : 'btn-secondary')} onClick={() => setChannel('EMAIL')}><Mail className="h-4 w-4" /> Email</button>
        <button type="button" className={cx('btn-sm', channel === 'TEXT' ? 'btn-primary' : 'btn-secondary')} onClick={() => setChannel('TEXT')}><MessageSquare className="h-4 w-4" /> SMS</button>
      </div>
      {!ready && <p className="rounded bg-amber-50 p-2 text-sm text-amber-800">{channel === 'EMAIL' ? 'Email sending is not set up, so messages will be recorded as not sent.' : 'No SMS provider is set up yet, so text messages will be recorded as not sent. For WhatsApp, use WhatsApp broadcasts.'}</p>}
      <Select label="Template" value={templateId} onChange={(e) => setTemplateId(e.target.value)} placeholder={channel === 'TEXT' ? 'Choose an approved template' : 'No template (write your own)'} options={list.map((t: any) => ({ value: t.id, label: t.name }))} />
      {channel === 'EMAIL' && meta.ai.draft && <div className="flex flex-col gap-2 rounded-lg bg-slate-50 p-3 sm:flex-row sm:items-end">
        <div className="flex-1"><Input label="Ask AI for a draft: what is the message for?" placeholder="e.g. Invite to a campus visit this Saturday" value={purpose} onChange={(e) => setPurpose(e.target.value)} /></div>
        <button type="button" className="btn-secondary" disabled={purpose.trim().length < 5 || draft.isPending} onClick={() => draft.mutate(undefined)}><Sparkles className="h-4 w-4" /> {draft.isPending ? 'Drafting…' : 'Draft'}</button>
      </div>}
      {channel === 'EMAIL' && <Input label="Subject" value={subject} maxLength={150} onChange={(e) => setSubject(e.target.value)} />}
      <Textarea label={channel === 'TEXT' ? 'Message (fixed by the approved template)' : 'Message'} rows={6} value={body} readOnly={channel === 'TEXT'} onChange={(e) => setBody(e.target.value)} hint={`Placeholders: ${meta.placeholders.map((p: string) => `{{${p}}}`).join(' ')} — filled in for each person.`} />
      {aiDrafted && <label className="flex items-start gap-2 rounded bg-amber-50 p-2 text-sm text-amber-900"><input type="checkbox" className="mt-0.5" checked={reviewed} onChange={(e) => setReviewed(e.target.checked)} /> I have read and reviewed this AI-drafted message.</label>}
      {preview && <div className="rounded-lg border border-slate-100 p-3 text-sm">
        <p><b>{preview.willSend}</b> will be sent{preview.skipped.length ? `, ${preview.skipped.length} skipped` : ''}.</p>
        {preview.skipped.length > 0 && <ul className="mt-1 text-xs text-slate-500">{preview.skipped.slice(0, 10).map((s: any) => <li key={s.leadId}>{s.name}: {s.reason}</li>)}</ul>}
        {preview.sample && <div className="mt-2 whitespace-pre-line rounded bg-slate-50 p-2 text-xs">{preview.sample.subject && <b>{preview.sample.subject}{'\n'}</b>}{preview.sample.body}</div>}
      </div>}
      <div className="flex gap-2">
        <button type="button" className="btn-secondary" disabled={check.isPending || !body} onClick={() => check.mutate(undefined)}>Preview</button>
        <button type="button" className="btn-primary" disabled={send.isPending || !body || (aiDrafted && !reviewed) || !leadIds.length} onClick={() => send.mutate(undefined)}>{send.isPending ? <Spinner className="h-4 w-4 text-white" /> : `Send to ${leadIds.length}`}</button>
      </div>
      <p className="text-xs text-slate-500">Every message is stored on the lead with the date, time and sender. People on the opt-out list are never sent messages; each email has an unsubscribe link.</p>
    </div>
  );
}

const OPEN_STATUSES = ['NEW', 'CONTACTED', 'INTERESTED', 'COUNSELLED', 'APPLICATION'];

function Messages({ meta }: { meta: any }) {
  const courses = useCourses();
  const [f, setF] = useState({ status: 'NEW,CONTACTED,INTERESTED,COUNSELLED,APPLICATION', courseId: '' });
  const leads = useGet<any>(`/crm/leads${qs({ ...f, pageSize: 200 })}`);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  useEffect(() => setPicked(new Set()), [f.status, f.courseId]);
  const items: any[] = leads.data?.items ?? [];
  const history = useGet<any>('/sales/messages');
  return (
    <div className="space-y-6">
      <div className="grid gap-6 lg:grid-cols-2">
        <Card title="1. Choose the leads">
          <div className="grid gap-3 sm:grid-cols-2">
            <Select label="Stage" value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })} options={[{ value: OPEN_STATUSES.join(','), label: 'All open leads' }, ...OPEN_STATUSES.map((s) => ({ value: s, label: label(s) }))]} />
            <Select label="Course" value={f.courseId} onChange={(e) => setF({ ...f, courseId: e.target.value })} placeholder="All courses" options={(courses.data?.items ?? []).map((c: any) => ({ value: c.id, label: c.name }))} />
          </div>
          {leads.isLoading ? <PageLoader /> : <>
            <div className="mt-3 flex items-center justify-between text-sm"><span>{items.length} lead{items.length === 1 ? '' : 's'}{leads.data?.total > items.length ? ` (first ${items.length} of ${leads.data.total})` : ''}</span><button className="text-brand-700" onClick={() => setPicked(picked.size === items.length ? new Set() : new Set(items.map((l) => l.id)))}>{picked.size === items.length && items.length ? 'Clear' : 'Select all'}</button></div>
            <div className="mt-2 max-h-80 divide-y divide-slate-100 overflow-auto rounded border border-slate-100">{items.map((l) => (
              <label key={l.id} className="flex items-center gap-2 px-3 py-2 text-sm"><input type="checkbox" checked={picked.has(l.id)} onChange={() => setPicked((p) => { const n = new Set(p); if (n.has(l.id)) n.delete(l.id); else n.add(l.id); return n; })} /><span className="flex-1">{l.name}</span><span className="text-xs text-slate-500">{l.course?.name ?? ''} · {label(l.status)}</span></label>
            ))}</div>
          </>}
        </Card>
        <Card title="2. Write and send"><Compose meta={meta} leadIds={[...picked]} courseId={f.courseId || undefined} onSent={() => setPicked(new Set())} /></Card>
      </div>
      <Card title="Message history" bodyClass="p-0">
        {history.isLoading ? <PageLoader /> : history.data?.items.length ? (
          <div className="max-h-[50vh] overflow-auto"><table className="min-w-full divide-y divide-slate-100">
            <thead className="sticky top-0 bg-slate-50"><tr>{['When', 'Lead', 'Channel', 'Message', 'Status', 'Sent by'].map((c) => <th key={c} className="th">{c}</th>)}</tr></thead>
            <tbody className="divide-y divide-slate-100">{history.data.items.map((m: any) => <tr key={m.id}><td className="td whitespace-nowrap">{dt(m.sentAt ?? m.createdAt)}</td><td className="td"><Link className="text-brand-700" to={`/staff/leads/${m.lead.id}`}>{m.lead.name}</Link></td><td className="td">{m.channel === 'TEXT' ? 'SMS' : 'Email'}{m.aiDrafted ? ' · AI draft' : ''}</td><td className="td max-w-xs truncate" title={m.body}>{m.subject ?? m.body}</td><td className="td"><Badge status={MSG_TONE[m.status]}>{label(m.status)}</Badge>{m.error && <div className="text-xs text-slate-500">{m.error}</div>}</td><td className="td">{m.sentBy}</td></tr>)}</tbody>
          </table></div>
        ) : <Empty title="No messages yet" />}
      </Card>
    </div>
  );
}

// ───────────── Templates ─────────────

function Templates({ canManage, meta }: { canManage: boolean; meta: any }) {
  const { data, isLoading } = useGet<any>(`/sales/templates${canManage ? '?all=true' : ''}`);
  const [edit, setEdit] = useState<any>(null);
  const toggle = useMut((t: any) => api(`/sales/templates/${t.id}`, { method: 'PATCH', body: { isActive: !t.isActive } }), { success: 'Template updated', invalidate: ['/sales/templates'] });
  if (isLoading || !data) return <PageLoader />;
  return (
    <Card title="Email and SMS templates" actions={canManage && <button className="btn-primary btn-sm" onClick={() => setEdit({ channel: 'EMAIL', name: '', subject: '', body: '', dltTemplateId: '' })}><Plus className="h-4 w-4" /> New template</button>} bodyClass="p-0">
      {data.items.length ? <ul className="divide-y divide-slate-100">{data.items.map((t: any) => (
        <li key={t.id} className="flex flex-col gap-2 px-5 py-4 sm:flex-row sm:justify-between">
          <div className="min-w-0"><p className="font-medium">{t.name} <span className="text-xs font-normal text-slate-500">{t.channel === 'TEXT' ? 'SMS' : 'Email'}{t.dltTemplateId ? ` · DLT ${t.dltTemplateId}` : ''}{t.aiDrafted ? ' · AI drafted' : ''}</span>{!t.isActive && <Badge status="CANCELLED">Inactive</Badge>}</p>{t.subject && <p className="text-sm">{t.subject}</p>}<p className="whitespace-pre-line text-sm text-slate-600">{t.body}</p></div>
          {canManage && <div className="flex shrink-0 gap-2"><button className="btn-secondary btn-sm" onClick={() => setEdit(t)}>Edit</button><button className="btn-secondary btn-sm" onClick={() => toggle.mutate(t)}>{t.isActive ? 'Deactivate' : 'Activate'}</button></div>}
        </li>
      ))}</ul> : <Empty title="No templates yet" hint={canManage ? 'Add the messages your team sends most often.' : 'Ask the Sales Manager to add templates.'} />}
      {edit && <TemplateForm t={edit} meta={meta} onClose={() => setEdit(null)} />}
    </Card>
  );
}

function TemplateForm({ t, meta, onClose }: { t: any; meta: any; onClose: () => void }) {
  const [f, setF] = useState({ name: t.name ?? '', channel: t.channel, subject: t.subject ?? '', body: t.body ?? '', dltTemplateId: t.dltTemplateId ?? '' });
  const save = useMut(() => (t.id ? api(`/sales/templates/${t.id}`, { method: 'PATCH', body: { name: f.name, subject: f.subject || null, body: f.body, dltTemplateId: f.dltTemplateId || null } }) : api('/sales/templates', { body: { ...f, subject: f.channel === 'EMAIL' ? f.subject : null, dltTemplateId: f.channel === 'TEXT' ? f.dltTemplateId || null : null } })), { success: 'Template saved', invalidate: ['/sales/templates'], onSuccess: onClose });
  return (
    <Modal open onClose={onClose} title={t.id ? 'Edit template' : 'New template'} size="lg" footer={<><button className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={save.isPending} onClick={() => save.mutate(undefined)}>Save</button></>}>
      <div className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-2"><Input label="Name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /><Select label="Channel" value={f.channel} disabled={!!t.id} onChange={(e) => setF({ ...f, channel: e.target.value })} options={[{ value: 'EMAIL', label: 'Email' }, { value: 'TEXT', label: 'SMS' }]} /></div>
        {f.channel === 'EMAIL' ? <Input label="Subject" value={f.subject} onChange={(e) => setF({ ...f, subject: e.target.value })} /> : <Input label="DLT template ID" value={f.dltTemplateId} onChange={(e) => setF({ ...f, dltTemplateId: e.target.value })} hint="The ID of this text as registered with your SMS provider (required by Indian SMS rules)." />}
        <Textarea label="Message" rows={6} value={f.body} onChange={(e) => setF({ ...f, body: e.target.value })} hint={`Placeholders: ${meta.placeholders.map((p: string) => `{{${p}}}`).join(' ')}${f.channel === 'TEXT' ? ' · at most 480 characters' : ''}`} />
      </div>
    </Modal>
  );
}

// ───────────── Opt-outs ─────────────

function OptOuts({ canManage }: { canManage: boolean }) {
  const [q, setQ] = useState('');
  const { data, isLoading } = useGet<any>(`/sales/opt-outs${qs({ q })}`);
  const [f, setF] = useState({ channel: 'EMAIL', address: '', reason: '' });
  const add = useMut(() => api('/sales/opt-outs', { body: f }), { success: 'Added to the opt-out list', invalidate: ['/sales/opt-outs'], onSuccess: () => setF({ ...f, address: '', reason: '' }) });
  const remove = useMut((o: any) => { const reason = window.prompt(`Why is ${o.address} being removed from the opt-out list?`); if (!reason) return Promise.reject(new Error('A reason is needed.')); return api('/sales/opt-outs', { method: 'DELETE', body: { channel: o.channel, address: o.address, reason } }); }, { success: 'Removed from the opt-out list', invalidate: ['/sales/opt-outs'] });
  return (
    <div className="space-y-6">
      <Card title="Add to the opt-out list">
        <div className="grid gap-3 sm:grid-cols-4">
          <Select label="Channel" value={f.channel} onChange={(e) => setF({ ...f, channel: e.target.value })} options={[{ value: 'EMAIL', label: 'Email' }, { value: 'TEXT', label: 'SMS' }]} />
          <Input label={f.channel === 'EMAIL' ? 'Email address' : 'Phone number'} value={f.address} onChange={(e) => setF({ ...f, address: e.target.value })} />
          <Input label="Reason" value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} />
          <div className="flex items-end"><button className="btn-primary w-full" disabled={f.address.length < 5 || add.isPending} onClick={() => add.mutate(undefined)}>Add</button></div>
        </div>
        <p className="mt-2 text-xs text-slate-500">WhatsApp opt-outs (STOP replies) are kept separately under WhatsApp broadcasts.</p>
      </Card>
      <Card title="Opt-out list" actions={<input className="input w-56" placeholder="Search" value={q} onChange={(e) => setQ(e.target.value)} />} bodyClass="p-0">
        {isLoading ? <PageLoader /> : data?.items.length ? <table className="min-w-full divide-y divide-slate-100"><thead className="bg-slate-50"><tr>{['Channel', 'Address', 'Reason', 'How', 'Since', ''].map((c) => <th key={c} className="th">{c}</th>)}</tr></thead>
          <tbody className="divide-y divide-slate-100">{data.items.map((o: any) => <tr key={o.channel + o.address}><td className="td">{o.channel === 'TEXT' ? 'SMS' : 'Email'}</td><td className="td">{o.address}</td><td className="td">{o.reason ?? ''}</td><td className="td">{o.source === 'LINK' ? 'Unsubscribe link' : 'Added by staff'}</td><td className="td">{dt(o.createdAt)}</td><td className="td">{canManage && <button className="text-sm text-rose-700" onClick={() => remove.mutate(o)}>Remove</button>}</td></tr>)}</tbody></table> : <Empty title="Nobody has opted out" />}
      </Card>
    </div>
  );
}

// ───────────── Team report ─────────────

function Report() {
  const [f, setF] = useState(() => { const to = todayIso(); const from = new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date(Date.now() - 6 * 864e5)); return { from, to }; });
  const { data, isLoading } = useGet<any>(`/sales/report${qs(f)}`);
  const cols = useMemo(() => (data?.rows?.[0] ? Object.keys(data.rows[0]) : []), [data]);
  const exp = (format: 'xlsx' | 'pdf') => download(`/sales/report${qs({ ...f, format })}`, `sales-report-${f.from}.${format}`).catch((e) => toast.error(e.message));
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end gap-3">
        <label className="text-sm"><span className="label">From</span><input type="date" className="input w-auto" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} /></label>
        <label className="text-sm"><span className="label">To</span><input type="date" className="input w-auto" value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} /></label>
        <button className="btn-secondary" onClick={() => exp('xlsx')}><Download className="h-4 w-4" /> Excel</button>
        <button className="btn-secondary" onClick={() => exp('pdf')}><FileText className="h-4 w-4" /> PDF</button>
      </div>
      {isLoading || !data ? <PageLoader /> : <>
        <Card title={`Summary · ${data.period}`}><ul className="list-disc space-y-1 pl-5 text-sm">{data.summary.map((s: string) => <li key={s}>{s}</li>)}</ul><p className="mt-2 text-xs text-slate-500">Written from the numbers below by a fixed rule (no AI). Reassign leads from the Leads page (select leads → Assign).</p></Card>
        <Card title="By caller" bodyClass="p-0">
          {data.rows.length ? <div className="overflow-auto"><table className="min-w-full divide-y divide-slate-100"><thead className="bg-slate-50"><tr>{cols.map((c) => <th key={c} className="th">{c}</th>)}</tr></thead><tbody className="divide-y divide-slate-100">{data.rows.map((r: any) => <tr key={r.Caller}>{cols.map((c) => <td key={c} className="td">{r[c]}</td>)}</tr>)}</tbody></table></div> : <Empty title="No sales activity in this period" />}
        </Card>
        {data.objections.length > 0 && <Card title="Objections heard on calls"><div className="flex flex-wrap gap-2">{data.objections.map((o: any) => <span key={o.objection} className="chip bg-slate-100 text-slate-700">{o.objection}: {o.count}</span>)}</div></Card>}
      </>}
    </div>
  );
}
