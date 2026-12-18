import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, Clock, Copy, Download, FileText, Landmark, Plus, Upload } from 'lucide-react';
import { toast } from 'sonner';
import { api, download, qs } from '@/lib/api';
import { useGet, useMut } from '@/lib/hooks';
import { useAuth } from '@/lib/auth';
import { ago, cell, dt, inr, label, toLocalInput } from '@/lib/format';
import { autoMap, readSpreadsheet, toTable, type FieldDef } from '@/lib/sheet';
import { Badge, Card, cx, Empty, Input, Modal, PageHeader, PageLoader, Select, Spinner, Stat, Tabs, Textarea } from '@/components/ui';

type Tab = 'followup' | 'loans' | 'expenses' | 'matching' | 'receipts';
const TZ = 'Asia/Kolkata';
const todayIso = () => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date());
const RISK: Record<string, string> = { HIGH: 'bg-rose-50 text-rose-700 ring-rose-200', MEDIUM: 'bg-amber-50 text-amber-700 ring-amber-200', LOW: 'bg-slate-50 text-slate-600 ring-slate-200' };
const studentLink = (s: { id: string; fullName: string }) => <Link className="link" to={`/staff/students/${s.id}?tab=fees`}>{s.fullName}</Link>;

/**
 * Finance desk (client document §6): fee follow-up with promised dates and late-payer risk, education loans with
 * one stage each, expenses for Admin approval, matching bank credits, and receipt checks. Every flag shows its
 * reasons; nothing here changes an amount, and payments are recorded only when a person confirms them.
 */
export default function FinanceDesk() {
  const { can } = useAuth();
  const [tab, setTab] = useState<Tab>('followup');
  const meta = useGet<any>('/finance/desk/meta', { staleTime: 5 * 60_000 });
  const tabs = [
    { key: 'followup' as const, label: 'Fee follow-up' },
    { key: 'loans' as const, label: 'Education loans' },
    { key: 'expenses' as const, label: 'Expenses' },
    ...(can('finance:collect') ? [{ key: 'matching' as const, label: 'Match bank credits' }] : []),
    ...(can('finance:manage', 'audit:read') ? [{ key: 'receipts' as const, label: 'Receipt checks' }] : []),
  ];
  if (meta.isLoading || !meta.data) return <PageLoader />;
  return (
    <div className="space-y-6">
      <PageHeader title="Finance desk" subtitle="Fee follow-up, education loans, expenses, bank credit matching and receipt checks." />
      <Tabs tabs={tabs} value={tab} onChange={setTab} />
      {tab === 'followup' && <FollowUp meta={meta.data} />}
      {tab === 'loans' && <Loans meta={meta.data} />}
      {tab === 'expenses' && <Expenses meta={meta.data} />}
      {tab === 'matching' && <Matching />}
      {tab === 'receipts' && <Receipts />}
    </div>
  );
}

// ───────────── Fee follow-up ─────────────

function FollowUp({ meta }: { meta: any }) {
  const [filter, setFilter] = useState('all');
  const { data, isLoading } = useGet<any>(`/finance/follow-up${qs({ filter })}`);
  const [open, setOpen] = useState<any>(null);
  return (
    <div className="space-y-6">
      {data && <div className="grid gap-4 sm:grid-cols-4">
        <Stat label="Students to follow up" value={data.totals.students} />
        <Stat label="Overdue" value={inr(data.totals.overdue, { decimals: false })} tone="rose" />
        <Stat label="Due in next 14 days" value={inr(data.totals.upcoming, { decimals: false })} tone="amber" />
        <Stat label="Broken promises" value={data.totals.broken} tone={data.totals.broken ? 'rose' : 'brand'} />
      </div>}
      <div className="flex flex-wrap gap-2">{[['all', 'All'], ['due', 'Follow-up due'], ['overdue', 'Overdue'], ['promised', 'Promised'], ['broken', 'Broken promises'], ['risk', 'Likely to pay late']].map(([k, l]) => <button key={k} className={cx('btn-sm', filter === k ? 'btn-primary' : 'btn-secondary')} onClick={() => setFilter(k)}>{l}</button>)}</div>
      {isLoading || !data ? <PageLoader /> : (
        <Card bodyClass="p-0">
          <p className="px-5 pt-3 text-xs text-slate-500">Ordered by broken promises, follow-ups due, late-payer risk, then amount overdue. Risk is a rule from the student's own payment record; hover it for the reasons.</p>
          {data.items.length ? <ul className="divide-y divide-slate-100">{data.items.map((i: any) => (
            <li key={i.student.id} className="flex flex-col gap-2 px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className={cx('chip ring-1 ring-inset', RISK[i.risk.level])} title={i.risk.reasons.join(' · ') || 'No warning signs'}>{label(i.risk.level)} risk</span>
                  {studentLink(i.student)}<span className="text-xs text-slate-500">{i.student.studentCode} · {i.student.course?.name}{i.student.batch ? ` · ${i.student.batch.code}` : ''}</span>
                  {i.brokenPromises > 0 && <Badge status="FAILED">Broken promise</Badge>}
                  {i.promise?.status === 'OPEN' && <Badge status="PENDING">Promised {cell(i.promise.promisedDate)}{i.promise.promisedAmount ? ` · ${inr(i.promise.promisedAmount)}` : ''}</Badge>}
                  {i.followUpDue && <Badge status="PENDING">Follow-up due</Badge>}
                  {i.atRiskUpcoming && <Badge status="FAILED">EMI likely to be missed</Badge>}
                </div>
                <p className="mt-0.5 text-sm">{i.overdue > 0 && <span className="font-medium text-rose-700">{inr(i.overdue)} overdue ({i.overdueDays} days)</span>}{i.overdue > 0 && i.upcoming > 0 && ' · '}{i.upcoming > 0 && <span>{inr(i.upcoming)} due {cell(i.nextDue)}</span>}</p>
                <p className="text-xs text-slate-500">{i.risk.reasons.slice(0, 3).join(' · ')}{i.lastFollowUp ? ` · last: ${i.lastFollowUp.label} ${ago(i.lastFollowUp.at)}` : ' · not followed up yet'}{i.lastReminderAt ? ` · reminder sent ${ago(i.lastReminderAt)}` : ''}</p>
                {i.bestTime && <p className="flex items-center gap-1 text-xs text-slate-500"><Clock className="h-3 w-3" /> Best time {i.bestTime.label} — {i.bestTime.basis}</p>}
              </div>
              <div className="flex shrink-0 gap-2">{i.student.phone && <a className="btn-secondary btn-sm" href={`tel:${i.student.phone}`}>{i.student.phone}</a>}<button className="btn-primary btn-sm" onClick={() => setOpen(i.student)}>Follow up</button></div>
            </li>
          ))}</ul> : <Empty title="Nothing to follow up" />}
        </Card>
      )}
      {open && <FollowUpModal student={open} meta={meta} onClose={() => setOpen(null)} />}
    </div>
  );
}

function FollowUpModal({ student, meta, onClose }: { student: any; meta: any; onClose: () => void }) {
  const { can } = useAuth();
  const h = useGet<any>(`/finance/students/${student.id}/fee-follow-ups`);
  const [f, setF] = useState({ outcome: '', note: '', promisedDate: '', promisedAmount: '', next: '' });
  const save = useMut(() => api(`/finance/students/${student.id}/fee-follow-ups`, { body: { outcome: f.outcome, note: f.note || undefined, promisedDate: f.promisedDate || undefined, promisedAmount: f.promisedAmount ? Number(f.promisedAmount) : undefined, ...(f.next && { nextFollowUpAt: new Date(f.next).toISOString() }) } }), { success: 'Follow-up saved', invalidate: ['/finance/follow-up', `/finance/students/${student.id}`], onSuccess: onClose });
  const remind = useMut(() => api('/finance/reminders/send', { body: { studentIds: [student.id] } }), { success: 'Reminder sent through the standard reminder flow', invalidate: ['/finance/follow-up'] });
  return (
    <Modal open onClose={onClose} title={`Fee follow-up · ${student.fullName}`} size="lg" footer={can('finance:collect') && <><button className="btn-secondary" onClick={onClose}>Close</button><button className="btn-primary" disabled={!f.outcome || save.isPending || (f.outcome === 'PROMISED' && !f.promisedDate)} onClick={() => save.mutate(undefined)}>Save</button></>}>
      {h.isLoading || !h.data ? <Spinner /> : <div className="space-y-4">
        <div className="rounded-lg bg-slate-50 p-3 text-sm"><p><b>{inr(h.data.overdue)}</b> overdue · {inr(h.data.due)} open in total</p><p className="text-slate-600">{h.data.summary}</p>{h.data.bestTime && <p className="text-xs text-slate-500">Best time to call: {h.data.bestTime.label} ({h.data.bestTime.basis})</p>}</div>
        {h.data.draft && <div className="rounded-lg border border-slate-100 p-3 text-sm"><p className="label">Draft reminder (review before using)</p><p className="whitespace-pre-line">{h.data.draft}</p><div className="mt-2 flex gap-2"><button className="btn-secondary btn-sm" onClick={() => navigator.clipboard.writeText(h.data.draft).then(() => toast.success('Copied'))}><Copy className="h-4 w-4" /> Copy</button>{can('finance:collect') && <button className="btn-secondary btn-sm" disabled={remind.isPending} onClick={() => remind.mutate(undefined)}>Send the standard reminder</button>}</div></div>}
        {can('finance:collect') && <>
          <div><p className="label">Outcome</p><div className="flex flex-wrap gap-2">{meta.followUpOutcomes.map((o: any) => <button key={o.value} type="button" onClick={() => setF({ ...f, outcome: o.value })} className={cx('rounded-full px-3 py-1.5 text-sm ring-1 ring-inset', f.outcome === o.value ? 'bg-brand-600 text-white ring-brand-600' : 'bg-white text-slate-700 ring-slate-200 hover:bg-slate-50')}>{o.label}</button>)}</div></div>
          {(f.outcome === 'PROMISED' || f.outcome === 'TALKED') && <div className="grid gap-3 sm:grid-cols-2"><Input type="date" label={f.outcome === 'PROMISED' ? 'Promised payment date' : 'Promised date (if any)'} min={todayIso()} value={f.promisedDate} onChange={(e) => setF({ ...f, promisedDate: e.target.value })} /><Input type="number" label="Promised amount (₹)" value={f.promisedAmount} onChange={(e) => setF({ ...f, promisedAmount: e.target.value })} /></div>}
          <Textarea label="Note" value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} />
          <Input type="datetime-local" label="Next follow-up (optional)" value={f.next} min={toLocalInput(new Date())} onChange={(e) => setF({ ...f, next: e.target.value })} hint="Left empty: the day after the promised date, or tomorrow if nobody answered." />
        </>}
        {h.data.items.length > 0 && <div><p className="label">History</p><ul className="space-y-1 text-sm">{h.data.items.map((x: any) => <li key={x.id} className="border-l-2 border-slate-200 pl-2"><span className="text-xs text-slate-500">{dt(x.createdAt)} · {x.user}</span><br />{x.label}{x.promisedDate ? ` · promised ${cell(x.promisedDate)}${x.promisedAmount ? ` (${inr(x.promisedAmount)})` : ''}` : ''}{x.promiseStatus && <Badge className="ml-1" status={x.promiseStatus === 'KEPT' ? 'APPROVED' : x.promiseStatus === 'BROKEN' ? 'FAILED' : 'PENDING'}>{label(x.promiseStatus)}</Badge>}{x.note && <span className="text-slate-600"> — {x.note}</span>}</li>)}</ul></div>}
      </div>}
    </Modal>
  );
}

// ───────────── Education loans ─────────────

function Loans({ meta }: { meta: any }) {
  const { can } = useAuth();
  const [f, setF] = useState({ stage: '', bank: '', stuck: '', q: '' });
  const { data, isLoading } = useGet<any>(`/finance/loans${qs(f)}`);
  const [open, setOpen] = useState<string | null>(null);
  const [create, setCreate] = useState(false);
  return (
    <div className="space-y-6">
      {data && <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-6">{meta.loanStages.map((s: any) => <button key={s.value} className="text-left" onClick={() => setF({ ...f, stage: f.stage === s.value ? '' : s.value })}><div className={cx('card p-3', f.stage === s.value && 'ring-2 ring-brand-500')}><p className="text-xs uppercase text-slate-500">{s.label}</p><p className="text-xl font-bold">{data.byStage[s.value] ?? 0}</p></div></button>)}</div>}
      <div className="flex flex-wrap items-end gap-3">
        <input className="input w-56" placeholder="Student, ID or bank reference" value={f.q} onChange={(e) => setF({ ...f, q: e.target.value })} />
        <select className="input w-auto" value={f.bank} onChange={(e) => setF({ ...f, bank: e.target.value })}><option value="">All banks</option>{(data?.banks ?? []).map((b: any) => <option key={b.bank}>{b.bank}</option>)}</select>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={!!f.stuck} onChange={(e) => setF({ ...f, stuck: e.target.checked ? 'true' : '' })} /> Needs attention only</label>
        {can('finance:collect') && <button className="btn-primary ml-auto" onClick={() => setCreate(true)}><Plus className="h-4 w-4" /> New loan</button>}
      </div>
      {isLoading || !data ? <PageLoader /> : <>
        <Card bodyClass="p-0">{data.items.length ? <ul className="divide-y divide-slate-100">{data.items.map((l: any) => (
          <li key={l.id}><button className="flex w-full flex-col gap-1 px-5 py-3 text-left hover:bg-slate-50 sm:flex-row sm:items-center sm:justify-between" onClick={() => setOpen(l.id)}>
            <div><p className="font-medium">{l.student.fullName} <span className="text-xs font-normal text-slate-500">{l.student.studentCode} · {l.student.course?.name}</span></p><p className="text-xs text-slate-500">{l.bank}{l.branch ? `, ${l.branch}` : ''} · {inr(l.amountRequested)}{l.amountSanctioned ? ` · sanctioned ${inr(l.amountSanctioned)}` : ''} · {l.nextAction}</p>{l.missing.length > 0 && <p className="text-xs text-amber-700">Missing: {l.missing.join(', ')}</p>}{l.flags.length > 0 && <p className="flex items-center gap-1 text-xs text-rose-700"><AlertTriangle className="h-3 w-3" /> {l.flags.join(' · ')}</p>}</div>
            <div className="flex shrink-0 items-center gap-2"><Badge status={l.stage === 'DISBURSED' ? 'APPROVED' : l.stage === 'REJECTED' ? 'REJECTED' : 'PENDING'}>{l.stageLabel}</Badge><span className="text-xs text-slate-500">{l.daysInStage} d</span></div>
          </button></li>
        ))}</ul> : <Empty title="No loans" />}</Card>
        {data.banks.length > 0 && <Card title="By bank" bodyClass="p-0"><table className="min-w-full divide-y divide-slate-100"><thead className="bg-slate-50"><tr>{['Bank', 'Open', 'Needs attention', ...meta.loanStages.map((s: any) => s.label), 'Avg days to sanction'].map((c: string) => <th key={c} className="th">{c}</th>)}</tr></thead><tbody className="divide-y divide-slate-100">{data.banks.map((b: any) => <tr key={b.bank}><td className="td font-medium">{b.bank}</td><td className="td">{b.open}</td><td className="td">{b.stuck ? <Badge status="FAILED">{b.stuck}</Badge> : 0}</td>{meta.loanStages.map((s: any) => <td key={s.value} className="td">{b.byStage[s.value]}</td>)}<td className="td">{b.avgDaysToSanction ?? '—'}</td></tr>)}</tbody></table></Card>}
      </>}
      {open && <LoanDetail id={open} meta={meta} onClose={() => setOpen(null)} />}
      {create && <NewLoan meta={meta} onClose={() => setCreate(false)} />}
    </div>
  );
}

function NewLoan({ meta, onClose }: { meta: any; onClose: () => void }) {
  const [q, setQ] = useState('');
  const students = useGet<any>(q.trim().length >= 2 ? `/students${qs({ q, pageSize: 10 })}` : null);
  const [st, setSt] = useState<any>(null);
  const [f, setF] = useState({ bank: '', branch: '', applicationRef: '', amountRequested: '', docs: meta.defaultLoanDocuments.join('\n') });
  const save = useMut(() => api('/finance/loans', { body: { studentId: st.id, bank: f.bank, branch: f.branch || null, applicationRef: f.applicationRef || null, amountRequested: Number(f.amountRequested), documents: f.docs.split('\n').map((x: string) => x.trim()).filter(Boolean) } }), { success: 'Loan added', invalidate: ['/finance/loans'], onSuccess: onClose });
  return (
    <Modal open onClose={onClose} title="New education loan" size="lg" footer={<><button className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={!st || !f.bank || !Number(f.amountRequested) || save.isPending} onClick={() => save.mutate(undefined)}>Save</button></>}>
      <div className="space-y-4">
        {st ? <p className="text-sm">Student: <b>{st.fullName}</b> ({st.studentCode}) <button className="link ml-2" onClick={() => setSt(null)}>Change</button></p> : <div><Input label="Find the student" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Name, ID or phone" />{(students.data?.items ?? []).map((s: any) => <button key={s.id} className="block w-full rounded px-2 py-1 text-left text-sm hover:bg-slate-50" onClick={() => setSt(s)}>{s.fullName} <span className="text-xs text-slate-500">{s.studentCode}</span></button>)}</div>}
        <div className="grid gap-3 sm:grid-cols-2"><Input label="Bank" value={f.bank} onChange={(e) => setF({ ...f, bank: e.target.value })} /><Input label="Branch" value={f.branch} onChange={(e) => setF({ ...f, branch: e.target.value })} /><Input label="Amount requested (₹)" type="number" value={f.amountRequested} onChange={(e) => setF({ ...f, amountRequested: e.target.value })} /><Input label="Bank application reference" value={f.applicationRef} onChange={(e) => setF({ ...f, applicationRef: e.target.value })} /></div>
        <Textarea label="Documents needed (one per line)" rows={6} value={f.docs} onChange={(e) => setF({ ...f, docs: e.target.value })} />
      </div>
    </Modal>
  );
}

function LoanDetail({ id, meta, onClose }: { id: string; meta: any; onClose: () => void }) {
  const { can } = useAuth();
  const { data: l, isLoading } = useGet<any>(`/finance/loans/${id}`);
  const [stage, setStage] = useState('');
  const [s, setS] = useState({ note: '', amountSanctioned: '', rejectionReason: '', amount: '', reference: '', followUpAt: '' });
  const [draft, setDraft] = useState<any>(null);
  const inv = ['/finance/loans'];
  const docs = useMut((documents: any[]) => api(`/finance/loans/${id}`, { method: 'PATCH', body: { documents } }), { invalidate: inv });
  const follow = useMut((followUpAt: string | null) => api(`/finance/loans/${id}`, { method: 'PATCH', body: { followUpAt } }), { success: 'Follow-up date saved', invalidate: inv });
  const move = useMut(() => api(`/finance/loans/${id}/stage`, { body: { stage, note: s.note || undefined, ...(stage === 'SANCTIONED' && { amountSanctioned: Number(s.amountSanctioned) }), ...(stage === 'REJECTED' && { rejectionReason: s.rejectionReason }), ...(stage === 'DISBURSED' && { payment: { amount: Number(s.amount), reference: s.reference } }), ...(s.followUpAt && { followUpAt: new Date(s.followUpAt).toISOString() }) } }), { success: (r: any) => `Moved to ${r.stageLabel}`, invalidate: [...inv, '/finance'], onSuccess: () => setStage('') });
  const getDraft = async () => { try { setDraft(await api(`/finance/loans/${id}/bank-draft`)); } catch (e: any) { toast.error(e.message); } };
  const closed = l && ['DISBURSED', 'REJECTED'].includes(l.stage);
  return (
    <Modal open onClose={onClose} title="Education loan" size="xl">
      {isLoading || !l ? <Spinner /> : <div className="space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-3"><div><p className="text-lg font-semibold">{studentLink(l.student)}</p><p className="text-sm text-slate-500">{l.student.studentCode} · {l.student.course?.name} · {l.bank}{l.branch ? `, ${l.branch}` : ''}{l.applicationRef ? ` · ref ${l.applicationRef}` : ''}</p><p className="text-sm">Requested {inr(l.amountRequested)}{l.amountSanctioned ? ` · sanctioned ${inr(l.amountSanctioned)}` : ''}</p></div><div className="text-right"><Badge status={l.stage === 'DISBURSED' ? 'APPROVED' : l.stage === 'REJECTED' ? 'REJECTED' : 'PENDING'}>{l.stageLabel}</Badge><p className="text-xs text-slate-500">{l.daysInStage} days in this stage</p></div></div>
        {l.flags.length > 0 && <p className="rounded bg-rose-50 p-2 text-sm text-rose-800">{l.flags.join(' · ')}</p>}
        {!closed && <p className="text-sm"><b>Next:</b> {l.nextAction}</p>}
        {l.payment && <p className="rounded bg-emerald-50 p-2 text-sm text-emerald-800">Disbursed: receipt {l.payment.receiptNumber}, {inr(l.payment.amount)} on {cell(l.payment.paidAt)}.</p>}
        {l.rejectionReason && <p className="text-sm text-rose-700">Rejected: {l.rejectionReason}</p>}
        <div><p className="label">Documents</p><div className="grid gap-1 sm:grid-cols-2">{(l.documents as any[]).map((d: any, i: number) => <label key={d.name} className="flex items-center gap-2 text-sm"><input type="checkbox" disabled={closed || !can('finance:collect')} checked={d.received} onChange={(e) => docs.mutate((l.documents as any[]).map((x: any, j: number) => (j === i ? { ...x, received: e.target.checked } : x)))} /> {d.name}</label>)}</div></div>
        {!closed && can('finance:collect') && <div className="flex flex-wrap items-end gap-2"><Input type="date" label="Follow-up date" value={l.followUpAt ? String(l.followUpAt).slice(0, 10) : ''} onChange={(e) => follow.mutate(e.target.value ? new Date(`${e.target.value}T11:00:00+05:30`).toISOString() : null)} /><button className="btn-secondary" onClick={getDraft}><Landmark className="h-4 w-4" /> Draft bank follow-up</button></div>}
        {draft && <div className="rounded-lg border border-slate-100 p-3 text-sm"><p className="font-medium">{draft.subject}</p><p className="mt-1 whitespace-pre-line">{draft.body}</p><button className="btn-secondary btn-sm mt-2" onClick={() => navigator.clipboard.writeText(`${draft.subject}\n\n${draft.body}`).then(() => toast.success('Copied — review and send from your email'))}><Copy className="h-4 w-4" /> Copy</button></div>}
        {!closed && can('finance:collect') && <div className="rounded-lg bg-slate-50 p-3">
          <Select label="Move to stage" value={stage} onChange={(e) => setStage(e.target.value)} placeholder="Choose" options={meta.loanStages.filter((x: any) => x.value !== l.stage).map((x: any) => ({ value: x.value, label: x.label }))} />
          {stage && <div className="mt-3 grid gap-3 sm:grid-cols-2">
            {stage === 'SANCTIONED' && <Input type="number" label="Sanctioned amount (₹)" value={s.amountSanctioned} onChange={(e) => setS({ ...s, amountSanctioned: e.target.value })} />}
            {stage === 'REJECTED' && <Input label="Bank's reason" value={s.rejectionReason} onChange={(e) => setS({ ...s, rejectionReason: e.target.value })} />}
            {stage === 'DISBURSED' && <><Input type="number" label="Amount received (₹)" value={s.amount} onChange={(e) => setS({ ...s, amount: e.target.value })} hint="A numbered receipt is created and the balance updated." /><Input label="Transfer reference (UTR)" value={s.reference} onChange={(e) => setS({ ...s, reference: e.target.value })} /></>}
            {!['DISBURSED', 'REJECTED'].includes(stage) && <Input type="datetime-local" label="Next follow-up" value={s.followUpAt} onChange={(e) => setS({ ...s, followUpAt: e.target.value })} />}
            <div className="sm:col-span-2"><Input label="Note" value={s.note} onChange={(e) => setS({ ...s, note: e.target.value })} /></div>
            <div><button className="btn-primary" disabled={move.isPending} onClick={() => move.mutate(undefined)}>{move.isPending ? <Spinner className="h-4 w-4 text-white" /> : 'Save stage'}</button></div>
          </div>}
        </div>}
        <div><p className="label">Stage history</p><ol className="space-y-1 text-sm">{l.stages.map((x: any) => <li key={x.id} className="border-l-2 border-slate-200 pl-2"><span className="text-xs text-slate-500">{dt(x.createdAt)} · {x.user}</span><br />{x.fromLabel ? `${x.fromLabel} → ` : ''}<b>{x.toLabel}</b>{x.note && <span className="text-slate-600"> — {x.note}</span>}</li>)}</ol></div>
      </div>}
    </Modal>
  );
}

// ───────────── Expenses ─────────────

function Expenses({ meta }: { meta: any }) {
  const { can } = useAuth();
  const [f, setF] = useState({ status: '', category: '', from: '', to: '' });
  const { data, isLoading } = useGet<any>(`/finance/expenses${qs(f)}`);
  const [edit, setEdit] = useState<any>(null);
  const [confirm, setConfirm] = useState<{ id: string; flags: string[] } | null>(null);
  const submit = useMut(({ id, confirmFlags }: { id: string; confirmFlags?: boolean }) => api(`/finance/expenses/${id}/submit`, { body: { confirmFlags } }), { success: 'Sent to Admin for approval', invalidate: ['/finance/expenses'], onSuccess: () => setConfirm(null) });
  const doSubmit = (id: string, confirmFlags?: boolean) => submit.mutateAsync({ id, confirmFlags }).catch((e: any) => { if (e.details?.needsConfirmation) setConfirm({ id, flags: e.details.flags }); });
  const del = useMut((id: string) => api(`/finance/expenses/${id}`, { method: 'DELETE' }), { success: 'Draft deleted', invalidate: ['/finance/expenses'] });
  const cat = (k: string) => meta.expenseCategories.find((c: any) => c.value === k)?.label ?? k;
  const exp = (format: 'xlsx' | 'pdf') => download(`/finance/expenses${qs({ ...f, format })}`, `expenses.${format}`).catch((e) => toast.error(e.message));
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end gap-3">
        <select className="input w-auto" value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })}><option value="">All statuses</option>{['DRAFT', 'SUBMITTED', 'APPROVED', 'REJECTED'].map((s) => <option key={s} value={s}>{label(s)}</option>)}</select>
        <select className="input w-auto" value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })}><option value="">All categories</option>{meta.expenseCategories.map((c: any) => <option key={c.value} value={c.value}>{c.label}</option>)}</select>
        <label className="text-sm"><span className="label">From</span><input type="date" className="input w-auto" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} /></label>
        <label className="text-sm"><span className="label">To</span><input type="date" className="input w-auto" value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} /></label>
        <button className="btn-secondary" onClick={() => exp('xlsx')}><Download className="h-4 w-4" /> Excel</button>
        <button className="btn-secondary" onClick={() => exp('pdf')}><FileText className="h-4 w-4" /> PDF</button>
        {can('finance:collect', 'finance:manage') && <button className="btn-primary ml-auto" onClick={() => setEdit({ spentOn: todayIso(), category: 'OFFICE', amount: '', payee: '', mode: 'UPI', reference: '', description: '' })}><Plus className="h-4 w-4" /> New expense</button>}
      </div>
      {isLoading || !data ? <PageLoader /> : <>
        {data.totals.length > 0 && <div className="flex flex-wrap gap-2">{data.totals.map((t: any) => <span key={t.category} className="chip bg-slate-100 text-slate-700">{t.label}: {inr(t.total)}</span>)}<span className="text-xs text-slate-500">Approved, in the filter</span></div>}
        <Card bodyClass="p-0">{data.items.length ? <div className="overflow-auto"><table className="min-w-full divide-y divide-slate-100"><thead className="bg-slate-50"><tr>{['Number', 'Date', 'Category', 'Payee', 'Amount', 'Status', ''].map((c) => <th key={c} className="th">{c}</th>)}</tr></thead>
          <tbody className="divide-y divide-slate-100">{data.items.map((e: any) => <tr key={e.id}><td className="td">{e.number}</td><td className="td">{cell(e.spentOn)}</td><td className="td">{cat(e.category)}</td><td className="td">{e.payee}<div className="text-xs text-slate-500">{e.description}</div></td><td className="td">{inr(e.amount)}</td>
            <td className="td"><Badge status={e.status === 'SUBMITTED' ? 'PENDING' : e.status} />{e.approvedBy && <div className="text-xs text-slate-500">by {e.approvedBy}, {dt(e.approvedAt)}</div>}{e.returnedNote && e.status !== 'APPROVED' && <div className="text-xs text-amber-700">{e.returnedNote}</div>}{Array.isArray(e.flags) && e.flags.length > 0 && <div className="text-xs text-rose-700">{e.flags.join(' · ')}</div>}</td>
            <td className="td whitespace-nowrap">{e.canEdit && <><button className="link mr-2" onClick={() => setEdit({ ...e })}>Edit</button><button className="link mr-2" onClick={() => doSubmit(e.id)}>Submit</button><button className="text-sm text-rose-700" onClick={() => del.mutate(e.id)}>Delete</button></>}</td></tr>)}</tbody></table></div> : <Empty title="No expenses" />}</Card>
      </>}
      {edit && <ExpenseForm e={edit} meta={meta} onClose={() => setEdit(null)} />}
      {confirm && <Modal open onClose={() => setConfirm(null)} title="Check before submitting" footer={<><button className="btn-secondary" onClick={() => setConfirm(null)}>Go back</button><button className="btn-primary" onClick={() => doSubmit(confirm.id, true)}>Submit anyway</button></>}><ul className="list-disc space-y-1 pl-5 text-sm">{confirm.flags.map((x) => <li key={x}>{x}</li>)}</ul><p className="mt-2 text-xs text-slate-500">The approver will see these notes.</p></Modal>}
    </div>
  );
}

function ExpenseForm({ e, meta, onClose }: { e: any; meta: any; onClose: () => void }) {
  const [f, setF] = useState({ spentOn: e.spentOn, category: e.category, amount: String(e.amount ?? ''), payee: e.payee, mode: e.mode, reference: e.reference ?? '', description: e.description });
  const body = () => ({ ...f, amount: Number(f.amount), reference: f.reference || null });
  const save = useMut(() => (e.id ? api(`/finance/expenses/${e.id}`, { method: 'PATCH', body: body() }) : api('/finance/expenses', { body: body() })), { success: 'Saved as draft', invalidate: ['/finance/expenses'], onSuccess: onClose });
  const [flags, setFlags] = useState<string[] | null>(null);
  const check = async () => { try { setFlags((await api('/finance/expenses/check', { body: { ...body(), id: e.id } })).flags); } catch (x: any) { toast.error(x.message); } };
  return (
    <Modal open onClose={onClose} title={e.id ? `Edit ${e.number}` : 'New expense'} size="lg" footer={<><button className="btn-secondary" onClick={check}>Check for duplicates</button><button className="btn-primary" disabled={save.isPending || !Number(f.amount) || f.payee.length < 2 || f.description.length < 3} onClick={() => save.mutate(undefined)}>Save draft</button></>}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Input type="date" label="Date" value={f.spentOn} onChange={(x) => setF({ ...f, spentOn: x.target.value })} />
        <Select label="Category" value={f.category} onChange={(x) => setF({ ...f, category: x.target.value })} options={meta.expenseCategories} />
        <Input type="number" label="Amount (₹)" value={f.amount} onChange={(x) => setF({ ...f, amount: x.target.value })} />
        <Input label="Paid to" value={f.payee} onChange={(x) => setF({ ...f, payee: x.target.value })} />
        <Select label="Paid by" value={f.mode} onChange={(x) => setF({ ...f, mode: x.target.value })} options={meta.expenseModes.map((m: string) => ({ value: m, label: label(m) }))} />
        <Input label="Reference / bill number" value={f.reference} onChange={(x) => setF({ ...f, reference: x.target.value })} />
        <div className="sm:col-span-2"><Textarea label="What was it for?" value={f.description} onChange={(x) => setF({ ...f, description: x.target.value })} /></div>
      </div>
      {flags && <p className={cx('mt-3 rounded p-2 text-sm', flags.length ? 'bg-amber-50 text-amber-800' : 'bg-emerald-50 text-emerald-800')}>{flags.length ? flags.join(' · ') : 'No duplicates or unusual amounts found.'}</p>}
    </Modal>
  );
}

// ───────────── Matching bank credits ─────────────

const STATEMENT_FIELDS: FieldDef[] = [
  { key: 'date', label: 'Date', synonyms: ['date', 'txn date', 'transaction date', 'value date', 'posting date'] },
  { key: 'amount', label: 'Credit amount', required: true, synonyms: ['credit', 'credit amount', 'deposit', 'deposits', 'amount', 'cr', 'credit amt'] },
  { key: 'reference', label: 'Reference / UTR', synonyms: ['reference', 'ref no', 'utr', 'cheque no', 'chq no', 'ref', 'transaction id', 'txn id'] },
  { key: 'narration', label: 'Narration', synonyms: ['narration', 'description', 'particulars', 'remarks', 'details', 'transaction details'] },
];

function Matching() {
  const [rows, setRows] = useState<any[] | null>(null);
  const [res, setRes] = useState<any[] | null>(null);
  const [busy, setBusy] = useState(false);
  const suggest = useMut((r: any[]) => api('/finance/matching/suggest', { body: { rows: r } }), { onSuccess: (x: any) => setRes(x.items) });
  const record = useMut((x: { row: any; s: any }) => api('/finance/payments', { body: { studentId: x.s.studentId, amount: x.row.amount, mode: 'BANK_TRANSFER', reference: x.row.reference || `STMT-${x.row.date ?? ''}-${x.row.row}`, payer: 'Bank statement match', ...(x.row.date && !isNaN(Date.parse(x.row.date)) && { paidAt: new Date(x.row.date).toISOString() }) } }), {
    success: (p: any) => `Recorded — receipt ${p.receiptNumber}`, invalidate: ['/finance'], onSuccess: (_p: any) => undefined,
  });
  const onFile = async (file: File) => {
    setBusy(true);
    try {
      const sheets = await readSpreadsheet(file);
      const t = toTable(sheets[0].rows, STATEMENT_FIELDS);
      const m = autoMap(t.columns, STATEMENT_FIELDS);
      if (m.amount == null) throw new Error('Could not find the credit amount column. Use a column named "Credit" or "Amount".');
      const out = t.rows.map((r) => ({ date: m.date != null ? r.cells[m.date] : undefined, amount: Number(String(r.cells[m.amount!] ?? '').replace(/[^\d.]/g, '')), reference: m.reference != null ? r.cells[m.reference] || undefined : undefined, narration: m.narration != null ? r.cells[m.narration] || undefined : undefined })).filter((r) => r.amount > 0).slice(0, 500);
      if (!out.length) throw new Error('No credit rows found in this file.');
      setRows(out);
      setRes(null);
      suggest.mutate(out);
    } catch (e: any) { toast.error(e.message); } finally { setBusy(false); }
  };
  const done = useMemo(() => new Set<number>(), [res]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="space-y-6">
      <Card title="Match bank credits to students">
        <p className="text-sm text-slate-600">Upload a bank statement (Excel or CSV). Each credit is matched by student ID, phone or name in the narration and by amounts equal to a due instalment. Nothing is recorded until you press <b>Record payment</b>, which creates the numbered receipt and updates the balance.</p>
        <label className="btn-secondary mt-3 inline-flex cursor-pointer">{busy || suggest.isPending ? <Spinner className="h-4 w-4" /> : <Upload className="h-4 w-4" />} Choose statement file<input type="file" className="hidden" accept=".xlsx,.csv,.txt" onChange={(e) => e.target.files?.[0] && onFile(e.target.files[0])} /></label>
        {rows && <p className="mt-2 text-xs text-slate-500">{rows.length} credit row(s) read.</p>}
      </Card>
      {res && <Card bodyClass="p-0">{res.length ? <ul className="divide-y divide-slate-100">{res.map((r) => (
        <li key={r.row} className="px-5 py-3 text-sm">
          <div className="flex flex-wrap items-center gap-2"><b>{inr(r.amount)}</b><span className="text-slate-500">{cell(r.date)} {r.reference ?? ''}</span><span className="truncate text-slate-600">{r.narration}</span><Badge status={r.status === 'LIKELY' ? 'APPROVED' : r.status === 'POSSIBLE' ? 'PENDING' : r.status === 'ALREADY_RECORDED' ? 'CANCELLED' : 'FAILED'}>{label(r.status)}</Badge></div>
          {r.message && <p className="text-xs text-slate-500">{r.message}</p>}
          {r.suggestions.map((s: any) => <div key={s.studentId} className="mt-1 flex flex-wrap items-center gap-2 rounded bg-slate-50 px-2 py-1"><Link className="link" to={`/staff/students/${s.studentId}?tab=fees`}>{s.name}</Link><span className="text-xs text-slate-500">{s.studentCode} · due {inr(s.due)} · {s.reasons.join(' · ')}</span><button className="btn-secondary btn-sm ml-auto" disabled={record.isPending || done.has(r.row)} onClick={() => record.mutateAsync({ row: r, s }).then(() => { done.add(r.row); setRes([...res]); }).catch(() => undefined)}>{done.has(r.row) ? 'Recorded' : 'Record payment'}</button></div>)}
        </li>
      ))}</ul> : <Empty title="No credits" />}</Card>}
    </div>
  );
}

// ───────────── Receipt checks ─────────────

function Receipts() {
  const [f, setF] = useState(() => ({ from: new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date(Date.now() - 30 * 864e5)), to: todayIso() }));
  const { data, isLoading } = useGet<any>(`/finance/receipt-checks${qs(f)}`);
  const row = (p: any) => <li key={p.id}>{p.receiptNumber} · {p.student} · {inr(p.amount)} · {label(p.mode)}{p.reference ? ` ${p.reference}` : ''} · {cell(p.paidAt)}{p.status !== 'POSTED' ? ` · ${label(p.status)}` : ''}</li>;
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end gap-3">
        <label className="text-sm"><span className="label">From</span><input type="date" className="input w-auto" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} /></label>
        <label className="text-sm"><span className="label">To</span><input type="date" className="input w-auto" value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} /></label>
      </div>
      {isLoading || !data ? <PageLoader /> : <>
        <p className="text-sm text-slate-600">{data.receipts} receipts from {data.period}. Receipt numbers cannot be edited, and a cancelled receipt stays on record (cancellation needs approval).</p>
        <Card title={`Gaps in the receipt sequence · ${data.gaps.length}`}>{data.gaps.length ? <ul className="text-sm">{data.gaps.map((g: any) => <li key={g.after}>{g.missing} number(s) missing between {g.after} and {g.before}</li>)}</ul> : <p className="text-sm text-emerald-700">No gaps.</p>}<p className="mt-2 text-xs text-slate-500">A gap can be a number used by a payment outside the period, or a payment that failed after its number was taken; check before acting.</p></Card>
        <Card title={`Same reference on more than one receipt · ${data.duplicateReferences.length}`}>{data.duplicateReferences.length ? data.duplicateReferences.map((d: any) => <div key={d.mode + d.reference} className="mb-2 text-sm"><p className="font-medium">{label(d.mode)} {d.reference}</p><ul className="text-slate-600">{d.receipts.map(row)}</ul></div>) : <p className="text-sm text-emerald-700">None.</p>}</Card>
        <Card title={`Possible double entries (same student, amount and day) · ${data.possibleDoubleEntries.length}`}>{data.possibleDoubleEntries.length ? data.possibleDoubleEntries.map((d: any, i: number) => <div key={i} className="mb-2 text-sm"><p className="font-medium">{d.student} · {inr(d.amount)}</p><ul className="text-slate-600">{d.receipts.map(row)}</ul></div>) : <p className="text-sm text-emerald-700">None.</p>}</Card>
        <Card title={`Cancelled or awaiting cancellation · ${data.cancelled.length}`}>{data.cancelled.length ? <ul className="text-sm text-slate-600">{data.cancelled.map(row)}</ul> : <p className="text-sm text-slate-500">None.</p>}</Card>
      </>}
    </div>
  );
}
