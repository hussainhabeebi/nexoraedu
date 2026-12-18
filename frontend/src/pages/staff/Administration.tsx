import { useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, Bell, CalendarX2, CheckSquare, FileWarning, ShieldAlert } from 'lucide-react';
import { api, qs } from '@/lib/api';
import { useGet, useMut } from '@/lib/hooks';
import { useAuth } from '@/lib/auth';
import { ago, cell, label } from '@/lib/format';
import { Badge, Card, Empty, PageHeader, PageLoader, Stat, Tabs, Textarea } from '@/components/ui';
import AskReports from '@/components/AskReports';

type Tab = 'overview' | 'ask' | 'clashes' | 'activity' | 'documents' | 'reminders' | 'assistant';
const todayIso = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());

/**
 * Administration (client document §4): one place for the approval queue, report questions, student documents,
 * timetable clashes, reminders and unusual activity in the audit log. Every check here is a plain rule that shows its
 * reasons; the only AI use is reading a report question, and it never sees the data.
 */
export default function Administration() {
  const { can } = useAuth();
  const canClash = can('academics:manage', 'users:manage', 'masters:manage');
  const canAudit = can('audit:read');
  const canDocs = can('documents:verify', 'students:manage');
  const canRemind = can('academics:manage', 'users:manage');
  const [tab, setTab] = useState<Tab>('overview');
  const tabs = [
    { key: 'overview' as const, label: 'Overview' },
    ...(can('reports:read') ? [{ key: 'ask' as const, label: 'Ask the reports' }] : []),
    ...(canClash ? [{ key: 'clashes' as const, label: 'Clashes' }] : []),
    ...(canDocs ? [{ key: 'documents' as const, label: 'Student documents' }] : []),
    ...(canRemind ? [{ key: 'reminders' as const, label: 'Reminders' }] : []),
    ...(canAudit ? [{ key: 'activity' as const, label: 'Unusual activity' }] : []),
    ...(can('audit:read', 'settings:manage') ? [{ key: 'assistant' as const, label: 'Assistant usage' }] : []),
  ];
  return (
    <div className="space-y-6">
      <PageHeader title="Administration" subtitle="Approvals, reports, documents, clashes, reminders and the audit log in one place." />
      <Tabs tabs={tabs} value={tab} onChange={setTab} />
      {tab === 'overview' && <Overview go={setTab} />}
      {tab === 'ask' && <AskReports />}
      {tab === 'assistant' && <AssistantUsage />}
      {tab === 'clashes' && <Clashes />}
      {tab === 'documents' && <Documents />}
      {tab === 'reminders' && <Reminders />}
      {tab === 'activity' && <Activity />}
    </div>
  );
}

function Overview({ go }: { go: (t: Tab) => void }) {
  const { data, isLoading } = useGet<any>('/administration/overview');
  if (isLoading || !data) return <PageLoader />;
  const a = data.approvals;
  return (
    <div className="space-y-6">
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Link to="/staff/approvals"><Stat label="Awaiting my approval" value={a.awaitingMe} hint={a.awaitingMeHigh ? `${a.awaitingMeHigh} high urgency` : `${a.pending} pending in all`} tone={a.awaitingMeHigh ? 'rose' : 'brand'} icon={<CheckSquare className="h-5 w-5" />} /></Link>
        {data.documents && <button className="text-left" onClick={() => go('documents')}><Stat label="Students with document gaps" value={data.documents.students} hint={`${data.documents.missing} missing · ${data.documents.awaitingVerification} to verify${data.documents.possiblyUnreadable ? ` · ${data.documents.possiblyUnreadable} possibly unreadable` : ''}`} tone={data.documents.students ? 'amber' : 'green'} icon={<FileWarning className="h-5 w-5" />} /></button>}
        {data.clashes && <button className="text-left" onClick={() => go('clashes')}><Stat label="Timetable clashes (30 days)" value={data.clashes.total} hint={data.clashes.high ? `${data.clashes.high} serious` : 'Batches and teachers'} tone={data.clashes.high ? 'rose' : data.clashes.total ? 'amber' : 'green'} icon={<CalendarX2 className="h-5 w-5" />} /></button>}
        {data.checkIns && <Link to="/staff/check-in"><Stat label="Unusual check-ins (14 days)" value={data.checkIns.toReview} hint={`${data.checkIns.flagged} flagged · open Check-in → For review`} tone={data.checkIns.toReview ? 'amber' : 'green'} icon={<ShieldAlert className="h-5 w-5" />} /></Link>}
        {data.unusual && <button className="text-left" onClick={() => go('activity')}><Stat label="Unusual activity (7 days)" value={data.unusual.flagged} hint={`${data.unusual.failedLogins} sign-in names with repeated failures`} tone={data.unusual.flagged || data.unusual.failedLogins ? 'rose' : 'green'} icon={<ShieldAlert className="h-5 w-5" />} /></button>}
      </div>
      <Card title="Approval queue by type" actions={<Link to="/staff/approvals" className="text-sm text-brand-700">Open queue</Link>} bodyClass="p-0">
        {a.byType.length ? (
          <table className="min-w-full divide-y divide-slate-100">
            <thead className="bg-slate-50"><tr><th className="th">Type</th><th className="th">Pending</th><th className="th">High urgency</th><th className="th">Oldest</th></tr></thead>
            <tbody className="divide-y divide-slate-100">{a.byType.map((t: any) => <tr key={t.type}><td className="td">{t.label}</td><td className="td">{t.total}</td><td className="td">{t.high ? <Badge status="FAILED">{t.high}</Badge> : '0'}</td><td className="td">{ago(t.oldest)}</td></tr>)}</tbody>
          </table>
        ) : <Empty title="No pending requests" />}
      </Card>
      {!data.ai && <p className="text-sm text-slate-500">Plain-English report questions need the AI key, which is not configured. All reports still work from the Reports page.</p>}
    </div>
  );
}

function Clashes() {
  const [days, setDays] = useState(30);
  const { data, isLoading } = useGet<any>(`/administration/clashes${qs({ days })}`);
  return (
    <Card title="Batch and teacher clashes" actions={<select className="input w-auto" value={days} onChange={(e) => setDays(Number(e.target.value))}><option value={7}>Next 7 days</option><option value={30}>Next 30 days</option><option value={90}>Next 90 days</option></select>}>
      <p className="mb-3 text-sm text-slate-500">Checks the timetable for teachers or batches booked twice, classes without a teacher, deactivated teachers, teachers not assigned to the batch, and subjects with no teacher.</p>
      {isLoading || !data ? <PageLoader /> : data.items.length ? (
        <ul className="divide-y divide-slate-100">{data.items.map((c: any, i: number) => (
          <li key={i} className="flex items-start gap-3 py-3 text-sm"><AlertTriangle className={c.severity === 'HIGH' ? 'mt-0.5 h-4 w-4 text-rose-600' : 'mt-0.5 h-4 w-4 text-amber-500'} /><div><p>{c.message}</p><p className="text-xs text-slate-500">{label(c.kind)}</p></div></li>
        ))}</ul>
      ) : <Empty title="No clashes found" />}
      <p className="mt-3 text-sm"><Link className="text-brand-700" to="/staff/timetable">Open the timetable</Link> · <Link className="text-brand-700" to="/staff/batches">Batches and teacher allocation</Link></p>
    </Card>
  );
}

function Documents() {
  const { data, isLoading } = useGet<any>('/dashboard/reports/documents-pending');
  const older = useMut(() => api('/administration/documents/check-files', { body: {} }), { success: (r: any) => `Checked ${r.checked} files: ${r.flagged} flagged${r.missingFiles ? `, ${r.missingFiles} missing` : ''}${r.remaining ? `; ${r.remaining} left — run again` : ''}`, invalidate: ['/dashboard/reports/documents-pending', '/administration'] });
  if (isLoading || !data) return <PageLoader />;
  const rows: any[] = data.rows;
  return (
    <Card title={`Students with documents missing, waiting or rejected · ${rows.length}`} actions={<div className="flex items-center gap-3"><button className="btn-secondary btn-sm" disabled={older.isPending} onClick={() => older.mutate(undefined)}>Check older uploads</button><Link to="/staff/documents" className="text-sm text-brand-700">Verify documents</Link></div>} bodyClass="p-0">
      {rows.length ? (
        <div className="max-h-[65vh] overflow-auto">
          <table className="min-w-full divide-y divide-slate-100">
            <thead className="sticky top-0 bg-slate-50"><tr>{['Course', 'Batch', 'Student', 'Missing', 'Awaiting verification', 'Rejected', 'Possibly unreadable'].map((c) => <th key={c} className="th">{c}</th>)}</tr></thead>
            <tbody className="divide-y divide-slate-100">{rows.map((r) => <tr key={r._studentId}><td className="td">{r.Course}</td><td className="td">{r.Batch}</td><td className="td"><Link className="text-brand-700" to={`/staff/students/${r._studentId}`}>{r.Student}</Link> <span className="text-xs text-slate-500">{r.ID}</span></td><td className="td text-rose-700">{cell(r.Missing)}</td><td className="td">{cell(r['Awaiting verification'])}</td><td className="td">{cell(r.Rejected)}</td><td className="td text-amber-800">{cell(r['Possibly unreadable'])}</td></tr>)}</tbody>
          </table>
        </div>
      ) : <Empty title="Every current student has the required documents" />}
      <p className="p-4 text-xs text-slate-500">Missing documents are checked against the required document types in Settings. "Possibly unreadable" comes from simple checks on the file itself (very small or low-resolution images, password-protected or cut-off PDFs) made when it is uploaded; the person verifying still opens every document. No document is sent to AI.</p>
    </Card>
  );
}

const KINDS = [
  { value: 'DAILY_UPDATE', label: 'Send the daily update' },
  { value: 'ATTENDANCE', label: 'Mark attendance' },
  { value: 'INTERNAL_MARKS', label: 'Submit internal marks' },
  { value: 'CUSTOM', label: 'Own message' },
];

function Reminders() {
  const [kind, setKind] = useState('DAILY_UPDATE');
  const [date, setDate] = useState(todayIso());
  const [msg, setMsg] = useState('');
  const [pick, setPick] = useState<Set<string>>(new Set());
  const faculty = useGet<any>('/academics/faculty');
  const missing = useGet<any>(kind === 'DAILY_UPDATE' ? `/teaching/daily-updates${qs({ date })}` : null);
  const send = useMut(() => api('/administration/reminders', { body: { kind, userIds: [...pick], date: kind === 'INTERNAL_MARKS' || kind === 'CUSTOM' ? undefined : date, message: kind === 'CUSTOM' ? msg : undefined } }), { success: (r: any) => `Reminder sent to ${r.sent}`, onSuccess: () => setPick(new Set()) });
  const toggle = (id: string) => setPick((p) => { const n = new Set(p); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const missingIds: string[] = missing.data?.missing?.map((m: any) => m.id) ?? [];
  return (
    <Card title={<span className="flex items-center gap-2"><Bell className="h-4 w-4" /> Send a reminder</span>}>
      <div className="grid gap-4 sm:grid-cols-3">
        <label className="text-sm"><span className="label">Reminder</span><select className="input" value={kind} onChange={(e) => setKind(e.target.value)}>{KINDS.map((k) => <option key={k.value} value={k.value}>{k.label}</option>)}</select></label>
        {(kind === 'DAILY_UPDATE' || kind === 'ATTENDANCE') && <label className="text-sm"><span className="label">For the day</span><input type="date" className="input" value={date} max={todayIso()} onChange={(e) => e.target.value && setDate(e.target.value)} /></label>}
      </div>
      {kind === 'CUSTOM' && <div className="mt-4"><Textarea label="Message" maxLength={500} value={msg} onChange={(e) => setMsg(e.target.value)} /></div>}
      {kind === 'DAILY_UPDATE' && missingIds.length > 0 && <button className="btn-secondary btn-sm mt-4" onClick={() => setPick(new Set(missingIds))}>Select the {missingIds.length} teacher{missingIds.length > 1 ? 's' : ''} with no update for that day</button>}
      <div className="mt-4">
        <p className="label">Teachers</p>
        {faculty.isLoading ? <PageLoader /> : (
          <div className="grid max-h-72 gap-1 overflow-auto sm:grid-cols-2 lg:grid-cols-3">{(faculty.data?.items ?? []).map((u: any) => (
            <label key={u.id} className="flex items-center gap-2 rounded px-2 py-1 text-sm hover:bg-slate-50"><input type="checkbox" checked={pick.has(u.id)} onChange={() => toggle(u.id)} />{u.name}{missingIds.includes(u.id) && <Badge status="FAILED">no update</Badge>}</label>
          ))}</div>
        )}
      </div>
      <div className="mt-4 flex items-center gap-3">
        <button className="btn-primary" disabled={!pick.size || send.isPending || (kind === 'CUSTOM' && !msg.trim())} onClick={() => send.mutate(undefined)}>Send to {pick.size}</button>
        <span className="text-xs text-slate-500">Sent as an in-app notification and recorded in the audit log.</span>
      </div>
    </Card>
  );
}

function Activity() {
  const [days, setDays] = useState(7);
  const { data, isLoading } = useGet<any>(`/administration/unusual-activity${qs({ days })}`);
  if (isLoading || !data) return <PageLoader />;
  const t = data.thresholds;
  return (
    <div className="space-y-6">
      <Card title="Unusual activity" actions={<select className="input w-auto" value={days} onChange={(e) => setDays(Number(e.target.value))}><option value={1}>Last day</option><option value={7}>Last 7 days</option><option value={30}>Last 30 days</option></select>}>
        <p className="mb-3 text-sm text-slate-500">Flagged when a person makes {t.afterHoursActions}+ changes between {t.afterHoursFrom}:00 and 0{t.afterHoursTo}:00, {t.deletes}+ deletions, {t.exports}+ exports or downloads, or {t.perHour}+ changes in one hour. Flags are for review, not proof of wrongdoing.</p>
        {data.flagged.length ? (
          <ul className="divide-y divide-slate-100">{data.flagged.map((f: any) => (
            <li key={f.userId} className="py-3 text-sm"><p className="font-medium">{f.name} <span className="text-xs font-normal text-slate-500">{f.username}</span></p><ul className="mt-1 list-disc pl-5 text-rose-700">{f.reasons.map((r: string) => <li key={r}>{r}</li>)}</ul><Link className="text-xs text-brand-700" to={`/staff/audit${qs({ userId: f.userId })}`}>See their audit log</Link></li>
          ))}</ul>
        ) : <Empty title="Nothing unusual" />}
      </Card>
      {data.failedLogins.length > 0 && (
        <Card title="Repeated failed sign-ins">
          <ul className="space-y-1 text-sm">{data.failedLogins.map((f: any) => <li key={f.identifier}>{f.identifier}: {f.failures} failed attempts</li>)}</ul>
        </Card>
      )}
      <Card title="Activity by person" bodyClass="p-0">
        <div className="max-h-[50vh] overflow-auto">
          <table className="min-w-full divide-y divide-slate-100">
            <thead className="sticky top-0 bg-slate-50"><tr>{['Person', 'Changes', 'After hours', 'Deletions', 'Exports', 'Busiest hour'].map((c) => <th key={c} className="th">{c}</th>)}</tr></thead>
            <tbody className="divide-y divide-slate-100">{data.users.map((u: any) => <tr key={u.userId}><td className="td">{u.name}</td><td className="td">{u.changes}</td><td className="td">{u.afterHours}</td><td className="td">{u.deletes}</td><td className="td">{u.exports}</td><td className="td">{u.peakPerHour}</td></tr>)}</tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}

/** §8: AI use is traceable — what people asked in the last 30 days, what could not be answered, and feedback. */
function AssistantUsage() {
  const { data, isLoading } = useGet<any>('/assistant/usage');
  if (isLoading || !data) return <PageLoader />;
  return (
    <div className="space-y-6">
      <div className="grid gap-4 sm:grid-cols-4">
        <Stat label="Questions (30 days)" value={data.total} />
        <Stat label="Report answers" value={data.byIntent.REPORT} tone="sky" />
        <Stat label="Policy / navigation" value={data.byIntent.POLICY + data.byIntent.NAVIGATE} tone="violet" />
        <Stat label="Could not answer" value={data.byIntent.UNANSWERABLE} tone={data.byIntent.UNANSWERABLE ? 'amber' : 'green'} />
      </div>
      <p className="text-sm text-slate-600">Feedback: {data.helpful} helpful · {data.notHelpful} not helpful. Every question and what its answer used is in the audit log (action AI_ASSISTANT); the AI never receives records.</p>
      <Card title="Questions it could not answer" bodyClass="p-0">{data.unanswered.length ? <ul className="divide-y divide-slate-100 text-sm">{data.unanswered.map((u: any, i: number) => <li key={i} className="flex justify-between gap-3 px-5 py-2"><span>{u.question}</span><span className="shrink-0 text-xs text-slate-500">{ago(u.at)}</span></li>)}</ul> : <Empty title="Nothing unanswered" />}</Card>
      <p className="text-xs text-slate-500">Unanswered questions show which reports or policy pages are missing.</p>
    </div>
  );
}
