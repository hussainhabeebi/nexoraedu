import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { AlertTriangle, Download, FileText, Plus, Send, UserCheck } from 'lucide-react';
import { toast } from 'sonner';
import { api, download, qs } from '@/lib/api';
import { useGet, useMut } from '@/lib/hooks';
import { useAuth } from '@/lib/auth';
import { cell, d, dt, inr, label } from '@/lib/format';
import { Badge, Card, cx, Empty, Input, Modal, PageHeader, PageLoader, Select, Spinner, Stat, Tabs, Textarea } from '@/components/ui';
import { DayLegend, DayStrip, leaveTone } from './MyHr';

type Tab = 'staff' | 'attendance' | 'leave' | 'payroll' | 'settings';
const thisMonth = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date()).slice(0, 7);
const monthLabel = (m: string) => new Date(`${m}-01T00:00:00`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric' });
const exportFile = (path: string, name: string) => download(path, name).catch((e) => toast.error(e.message));

/**
 * HR (client document §5): staff records, attendance from teacher check-in, leave with cover from free slots, and
 * the monthly payroll — HR sends attendance and leave days, Finance builds the salary sheet, Admin approves.
 */
export default function HR() {
  const { can } = useAuth();
  const [sp, setSp] = useSearchParams();
  const tabs = [
    ...(can('hr:read') ? [{ key: 'staff' as const, label: 'Staff records' }, { key: 'attendance' as const, label: 'Attendance' }, { key: 'leave' as const, label: 'Leave' }] : []),
    ...(can('hr:manage', 'payroll:read', 'payroll:manage') ? [{ key: 'payroll' as const, label: 'Payroll' }] : []),
    ...(can('hr:manage') ? [{ key: 'settings' as const, label: 'Leave & holidays' }] : []),
  ];
  const tab = (tabs.find((t) => t.key === sp.get('tab'))?.key ?? tabs[0]?.key) as Tab;
  const meta = useGet<any>('/hr/meta', { staleTime: 5 * 60_000 });
  if (meta.isLoading || !meta.data) return <PageLoader />;
  return (
    <div className="space-y-6">
      <PageHeader title="HR" subtitle="Staff records, attendance, leave and payroll. Flags are rules with their reasons; HR and Admin decide." />
      <Tabs tabs={tabs} value={tab} onChange={(k) => setSp({ tab: k })} />
      {tab === 'staff' && <Staff meta={meta.data} />}
      {tab === 'attendance' && <Attendance />}
      {tab === 'leave' && <Leave />}
      {tab === 'payroll' && <Payroll />}
      {tab === 'settings' && <HrSettings meta={meta.data} />}
    </div>
  );
}

// ───────────── Staff records ─────────────

function Staff({ meta }: { meta: any }) {
  const { can } = useAuth();
  const [f, setF] = useState({ q: '', flagged: '' });
  const { data, isLoading } = useGet<any>(`/hr/staff${qs(f)}`);
  const [open, setOpen] = useState<string | null>(null);
  const create = useMut(() => api('/hr/staff/records', { body: {} }), { success: (r: any) => `${r.created} record(s) created`, invalidate: ['/hr/staff'] });
  return (
    <div className="space-y-6">
      {data && <div className="grid gap-4 sm:grid-cols-3"><Stat label="Staff" value={data.totals.staff} /><Stat label="Without an HR record" value={data.totals.withoutRecord} tone={data.totals.withoutRecord ? 'amber' : 'green'} /><Stat label="Need attention" value={data.totals.flagged} tone={data.totals.flagged ? 'rose' : 'green'} /></div>}
      <div className="flex flex-wrap items-center gap-3">
        <input className="input w-60" placeholder="Name, username or designation" value={f.q} onChange={(e) => setF({ ...f, q: e.target.value })} />
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={!!f.flagged} onChange={(e) => setF({ ...f, flagged: e.target.checked ? 'true' : '' })} /> Needs attention only</label>
        {can('hr:manage') && data?.totals.withoutRecord > 0 && <button className="btn-primary ml-auto" disabled={create.isPending} onClick={() => create.mutate(undefined)}><Plus className="h-4 w-4" /> Create missing records</button>}
      </div>
      {isLoading || !data ? <PageLoader /> : <Card bodyClass="p-0">{data.items.length ? <ul className="divide-y divide-slate-100">{data.items.map((s: any) => (
        <li key={s.id}><button className="flex w-full flex-col gap-1 px-5 py-3 text-left hover:bg-slate-50 sm:flex-row sm:items-center sm:justify-between" onClick={() => setOpen(s.id)}>
          <div><p className="font-medium">{s.name} <span className="text-xs font-normal text-slate-500">{s.employeeCode ?? s.username} · {s.designation ?? s.roles.join(', ')}{s.department ? ` · ${s.department}` : ''}</span></p>{s.flags.length > 0 && <p className="flex items-center gap-1 text-xs text-amber-700"><AlertTriangle className="h-3 w-3" /> {s.flags.join(' · ')}</p>}</div>
          <div className="text-xs text-slate-500">{s.employmentType ? meta.employmentTypes.find((t: any) => t.value === s.employmentType)?.label : 'No record'}{s.joiningDate ? ` · joined ${d(s.joiningDate)}` : ''}</div>
        </button></li>
      ))}</ul> : <Empty title="No staff" />}</Card>}
      {open && <StaffDetail id={open} meta={meta} onClose={() => setOpen(null)} />}
    </div>
  );
}

function StaffDetail({ id, meta, onClose }: { id: string; meta: any; onClose: () => void }) {
  const { can } = useAuth();
  const { data: s, isLoading } = useGet<any>(`/hr/staff/${id}`);
  const depts = useGet<any>(can('hr:manage') ? '/admin/departments' : null);
  const [edit, setEdit] = useState<any>(null);
  const save = useMut((body: any) => api(`/hr/staff/${id}`, { method: 'PUT', body }), { success: 'Saved', invalidate: ['/hr/staff'], onSuccess: () => setEdit(null) });
  const startEdit = () => {
    const r = s.record ?? {};
    setEdit({
      employeeCode: r.employeeCode ?? '', employmentType: r.employmentType ?? 'FULL_TIME', contractStart: r.contractStart ?? '', contractEnd: r.contractEnd ?? '', probationEnd: r.probationEnd ?? '', exitDate: r.exitDate ?? '', dateOfBirth: r.dateOfBirth ?? '',
      emergencyName: r.emergencyName ?? '', emergencyPhone: r.emergencyPhone ?? '', address: r.address ?? '', checkInRequired: r.checkInRequired ?? true, shiftStart: r.shiftStart ?? '', notes: r.notes ?? '',
      documents: (r.documents ?? meta.defaultDocuments.map((name: string) => ({ name, received: false }))).map((x: any) => ({ ...x, expiresOn: x.expiresOn ?? '' })),
      designation: s.designation ?? '', joiningDate: s.joiningDate ? String(s.joiningDate).slice(0, 10) : '', departmentId: s.departmentId ?? '',
    });
  };
  const clean = (o: any) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, v === '' ? null : v]));
  return (
    <Modal open onClose={onClose} title={s ? s.name : 'Staff record'} size="xl" footer={edit ? <><button className="btn-secondary" onClick={() => setEdit(null)}>Cancel</button><button className="btn-primary" disabled={save.isPending} onClick={() => save.mutate(clean({ ...edit, documents: edit.documents.filter((x: any) => x.name.trim()).map((x: any) => ({ ...x, expiresOn: x.expiresOn || null })) }))}>Save</button></> : can('hr:manage') && s ? <button className="btn-primary" onClick={startEdit}>Edit record</button> : undefined}>
      {isLoading || !s ? <Spinner /> : edit ? (
        <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-3">
            <Input label="Employee code" value={edit.employeeCode} onChange={(e) => setEdit({ ...edit, employeeCode: e.target.value })} />
            <Input label="Designation" value={edit.designation} onChange={(e) => setEdit({ ...edit, designation: e.target.value })} />
            <Select label="Department" value={edit.departmentId} onChange={(e) => setEdit({ ...edit, departmentId: e.target.value })} placeholder="—" options={(depts.data?.items ?? []).map((x: any) => ({ value: x.id, label: x.name }))} />
            <Select label="Employment" value={edit.employmentType} onChange={(e) => setEdit({ ...edit, employmentType: e.target.value })} options={meta.employmentTypes} />
            <Input type="date" label="Joining date" value={edit.joiningDate} onChange={(e) => setEdit({ ...edit, joiningDate: e.target.value })} />
            <Input type="date" label="Date of birth" value={edit.dateOfBirth} onChange={(e) => setEdit({ ...edit, dateOfBirth: e.target.value })} />
            <Input type="date" label="Contract start" value={edit.contractStart} onChange={(e) => setEdit({ ...edit, contractStart: e.target.value })} />
            <Input type="date" label="Contract end" value={edit.contractEnd} onChange={(e) => setEdit({ ...edit, contractEnd: e.target.value })} />
            <Input type="date" label="Probation ends" value={edit.probationEnd} onChange={(e) => setEdit({ ...edit, probationEnd: e.target.value })} />
            <Input label="Emergency contact" value={edit.emergencyName} onChange={(e) => setEdit({ ...edit, emergencyName: e.target.value })} />
            <Input label="Emergency phone" value={edit.emergencyPhone} onChange={(e) => setEdit({ ...edit, emergencyPhone: e.target.value })} />
            <Input type="date" label="Last working day (exit)" value={edit.exitDate} onChange={(e) => setEdit({ ...edit, exitDate: e.target.value })} />
            <Input type="time" label="Shift start (blank = office start)" value={edit.shiftStart} onChange={(e) => setEdit({ ...edit, shiftStart: e.target.value })} />
            <label className="flex items-center gap-2 pt-6 text-sm"><input type="checkbox" checked={edit.checkInRequired} onChange={(e) => setEdit({ ...edit, checkInRequired: e.target.checked })} /> Checks in daily</label>
          </div>
          <Textarea label="Address" value={edit.address} onChange={(e) => setEdit({ ...edit, address: e.target.value })} />
          <div><p className="label">Documents</p>{edit.documents.map((x: any, i: number) => <div key={i} className="mb-1 flex flex-wrap items-center gap-2 text-sm"><input type="checkbox" checked={x.received} onChange={(e) => setEdit({ ...edit, documents: edit.documents.map((y: any, j: number) => (j === i ? { ...y, received: e.target.checked } : y)) })} /><input className="input w-56" value={x.name} onChange={(e) => setEdit({ ...edit, documents: edit.documents.map((y: any, j: number) => (j === i ? { ...y, name: e.target.value } : y)) })} /><span className="text-xs text-slate-500">expires</span><input type="date" className="input w-40" value={x.expiresOn} onChange={(e) => setEdit({ ...edit, documents: edit.documents.map((y: any, j: number) => (j === i ? { ...y, expiresOn: e.target.value } : y)) })} /><button className="text-xs text-rose-700" onClick={() => setEdit({ ...edit, documents: edit.documents.filter((_: any, j: number) => j !== i) })}>Remove</button></div>)}<button className="link text-sm" onClick={() => setEdit({ ...edit, documents: [...edit.documents, { name: '', received: false, expiresOn: '' }] })}>Add document</button></div>
          <Textarea label="HR notes" value={edit.notes} onChange={(e) => setEdit({ ...edit, notes: e.target.value })} />
        </div>
      ) : (
        <div className="space-y-5">
          <p className="text-sm text-slate-500">{s.designation ?? s.roles.join(', ')}{s.department ? ` · ${s.department.name}` : ''} · {s.email}{s.phone ? ` · ${s.phone}` : ''}</p>
          {s.flags.length > 0 && <p className="rounded bg-amber-50 p-2 text-sm text-amber-800">{s.flags.join(' · ')}</p>}
          {s.record ? <dl className="grid gap-3 text-sm sm:grid-cols-3">{[['Employee code', s.record.employeeCode], ['Employment', meta.employmentTypes.find((t: any) => t.value === s.record.employmentType)?.label], ['Joined', s.joiningDate ? d(s.joiningDate) : null], ['Contract', s.record.contractEnd ? `${cell(s.record.contractStart)} to ${cell(s.record.contractEnd)}` : null], ['Probation ends', cell(s.record.probationEnd)], ['Exit', cell(s.record.exitDate)], ['Emergency contact', s.record.emergencyName ? `${s.record.emergencyName} ${s.record.emergencyPhone ?? ''}` : null], ['Checks in daily', s.record.checkInRequired ? 'Yes' : 'No'], ['Shift start', s.record.shiftStart]].map(([k, v]) => <div key={k as string}><dt className="text-xs text-slate-500">{k}</dt><dd>{v && v !== '—' ? v : '—'}</dd></div>)}</dl> : <p className="text-sm text-slate-500">No HR record yet.</p>}
          {s.record && <div><p className="label">Documents</p><div className="flex flex-wrap gap-2">{(s.record.documents as any[]).map((x: any) => <span key={x.name} className={cx('chip', x.received ? 'bg-emerald-50 text-emerald-700' : 'bg-amber-50 text-amber-700')}>{x.received ? '✓' : '✗'} {x.name}{x.expiresOn ? ` (expires ${cell(x.expiresOn)})` : ''}</span>)}</div></div>}
          <div className="grid gap-3 sm:grid-cols-4">{s.balances.filter((b: any) => b.paid).map((b: any) => <div key={b.type} className="rounded-lg bg-slate-50 p-3 text-sm"><p className="text-xs text-slate-500">{b.label}</p><p className="font-semibold">{b.balance} left</p><p className="text-xs text-slate-500">{b.used} used · {b.pending} pending</p></div>)}</div>
          {s.attendance && <div><p className="label">Attendance · {monthLabel(s.month)}</p><DayStrip days={s.attendance.days} /><DayLegend />{s.attendance.flags.length > 0 && <p className="mt-1 text-sm text-rose-700">{s.attendance.flags.join(' · ')}</p>}</div>}
          {can('payroll:read', 'payroll:manage') && <Salaries userId={id} />}
          {s.leaves.length > 0 && <div><p className="label">Leave</p><ul className="space-y-1 text-sm">{s.leaves.map((l: any) => <li key={l.id}>{l.typeLabel}: {cell(l.fromDate)}{l.toDate !== l.fromDate ? ` to ${cell(l.toDate)}` : ''} ({l.days}) <Badge status={leaveTone(l.status)}>{label(l.status)}</Badge></li>)}</ul></div>}
          <p className="text-xs text-slate-400">Opening this record was written to the audit log.</p>
        </div>
      )}
    </Modal>
  );
}

function Salaries({ userId }: { userId: string }) {
  const { can } = useAuth();
  const { data } = useGet<any>(`/hr/staff/${userId}/salaries`);
  const [f, setF] = useState({ monthlyAmount: '', effectiveFrom: thisMonth(), note: '' });
  const add = useMut(() => api(`/hr/staff/${userId}/salaries`, { body: { ...f, monthlyAmount: Number(f.monthlyAmount), note: f.note || undefined } }), { success: 'Salary added', invalidate: [`/hr/staff/${userId}`, '/hr/staff'], onSuccess: () => setF({ ...f, monthlyAmount: '', note: '' }) });
  return (
    <div className="rounded-lg border border-slate-100 p-3"><p className="label">Salary (visible to payroll only)</p>
      {data?.items.length ? <ul className="text-sm">{data.items.map((x: any) => <li key={x.id}>{inr(x.monthlyAmount)} / month from {monthLabel(x.effectiveFrom)}{x.note ? ` — ${x.note}` : ''} <span className="text-xs text-slate-500">({x.createdBy}, {dt(x.createdAt)})</span></li>)}</ul> : <p className="text-sm text-slate-500">No salary set.</p>}
      {can('payroll:manage') && <div className="mt-2 flex flex-wrap items-end gap-2"><Input type="number" label="Monthly salary (₹)" value={f.monthlyAmount} onChange={(e) => setF({ ...f, monthlyAmount: e.target.value })} /><Input type="month" label="From" value={f.effectiveFrom} onChange={(e) => setF({ ...f, effectiveFrom: e.target.value })} /><Input label="Note" value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /><button className="btn-secondary" disabled={!Number(f.monthlyAmount) || add.isPending} onClick={() => add.mutate(undefined)}>Add</button></div>}
      <p className="mt-1 text-xs text-slate-500">A change is a new row from its month; earlier rows stay on record.</p>
    </div>
  );
}

// ───────────── Attendance ─────────────

function Attendance() {
  const [month, setMonth] = useState(thisMonth());
  const [flagged, setFlagged] = useState(false);
  const { data, isLoading } = useGet<any>(`/hr/attendance${qs({ month, flagged: flagged ? 'true' : '' })}`);
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <Input type="month" label="Month" value={month} onChange={(e) => setMonth(e.target.value)} />
        <label className="flex items-center gap-2 pb-2 text-sm"><input type="checkbox" checked={flagged} onChange={(e) => setFlagged(e.target.checked)} /> Flagged only</label>
        <button className="btn-secondary" onClick={() => exportFile(`/hr/attendance${qs({ month, format: 'xlsx' })}`, `staff-attendance-${month}.xlsx`)}><Download className="h-4 w-4" /> Excel</button>
        <button className="btn-secondary" onClick={() => exportFile(`/hr/attendance${qs({ month, format: 'pdf' })}`, `staff-attendance-${month}.pdf`)}><FileText className="h-4 w-4" /> PDF</button>
      </div>
      <p className="text-xs text-slate-500">From teacher check-in (QR and manual). Teachers are late after their first class plus the grace minutes; other staff after the office start. A working day without check-in or leave is a missed check-in.</p>
      {isLoading || !data ? <PageLoader /> : <Card bodyClass="p-0">{data.items.length ? <ul className="divide-y divide-slate-100">{data.items.map((i: any) => (
        <li key={i.user.id} className="px-5 py-3">
          <div className="flex flex-wrap items-center justify-between gap-2"><p className="font-medium">{i.user.name} <span className="text-xs font-normal text-slate-500">{i.user.designation ?? ''}{i.user.department ? ` · ${i.user.department}` : ''}{!i.checkInRequired ? ' · no daily check-in' : ''}</span></p><p className="text-xs text-slate-600">{i.summary.present} present · {i.summary.late} late · {i.summary.paidLeave + i.summary.unpaidLeave} leave · <span className={i.summary.absent ? 'text-rose-700' : ''}>{i.summary.absent} missed</span> of {i.summary.workingDays}</p></div>
          <div className="mt-1"><DayStrip days={i.days} /></div>
          {i.flags.length > 0 && <p className="mt-1 flex items-center gap-1 text-xs text-rose-700"><AlertTriangle className="h-3 w-3" /> {i.flags.join(' · ')}</p>}
        </li>
      ))}</ul> : <Empty title="Nothing to show" />}</Card>}
      <DayLegend />
    </div>
  );
}

// ───────────── Leave ─────────────

function Leave() {
  const [f, setF] = useState({ status: 'PENDING', month: '' });
  const { data, isLoading } = useGet<any>(`/hr/leave${qs(f)}`);
  const [open, setOpen] = useState<string | null>(null);
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <div className="flex gap-2">{[['PENDING', 'Waiting'], ['APPROVED', 'Approved'], ['REJECTED', 'Not approved'], ['', 'All']].map(([k, l]) => <button key={k} className={cx('btn-sm', f.status === k ? 'btn-primary' : 'btn-secondary')} onClick={() => setF({ ...f, status: k })}>{l}</button>)}</div>
        <Input type="month" label="Month" value={f.month} onChange={(e) => setF({ ...f, month: e.target.value })} />
        <button className="btn-secondary" onClick={() => exportFile(`/hr/leave${qs({ ...f, format: 'xlsx' })}`, 'staff-leave.xlsx')}><Download className="h-4 w-4" /> Excel</button>
      </div>
      <p className="text-xs text-slate-500">Leave is decided in <a className="link" href="/staff/approvals">Approvals</a>. Open a request to see its flags, the balance and cover teachers who are free.</p>
      {isLoading || !data ? <PageLoader /> : <Card bodyClass="p-0">{data.items.length ? <ul className="divide-y divide-slate-100">{data.items.map((l: any) => (
        <li key={l.id}><button className="flex w-full flex-col gap-1 px-5 py-3 text-left hover:bg-slate-50 sm:flex-row sm:items-center sm:justify-between" onClick={() => setOpen(l.id)}>
          <div><p className="font-medium">{l.user.name} <span className="text-sm font-normal text-slate-500">{l.typeLabel} · {cell(l.fromDate)}{l.toDate !== l.fromDate ? ` to ${cell(l.toDate)}` : ''} ({l.days})</span></p><p className="text-sm text-slate-600">{l.reason}</p>{l.flags.length > 0 && <p className="text-xs text-amber-700">{l.flags.join(' · ')}</p>}</div>
          <Badge status={leaveTone(l.status)}>{label(l.status)}</Badge>
        </button></li>
      ))}</ul> : <Empty title="No leave requests" />}</Card>}
      {open && <LeaveDetail id={open} onClose={() => setOpen(null)} />}
    </div>
  );
}

function LeaveDetail({ id, onClose }: { id: string; onClose: () => void }) {
  const { can } = useAuth();
  const { data: l, isLoading } = useGet<any>(`/hr/leave/${id}`);
  const assign = useMut((b: { sessionId: string; facultyId: string }) => api(`/hr/leave/${id}/cover`, { body: b }), { success: (r: any) => `${r.name} will take the class`, invalidate: [`/hr/leave/${id}`, '/hr/leave'] });
  const cancel = useMut(() => api(`/hr/leave/${id}/cancel`, { body: {} }), { success: 'Leave cancelled', invalidate: ['/hr/leave'], onSuccess: onClose });
  const assigned = new Set(((l?.cover as any[]) ?? []).map((c: any) => c.sessionId));
  return (
    <Modal open onClose={onClose} title="Leave request" size="lg" footer={l && can('hr:manage') && ['PENDING', 'APPROVED'].includes(l.status) && <button className="btn-secondary" onClick={() => cancel.mutate(undefined)}>Cancel this leave</button>}>
      {isLoading || !l ? <Spinner /> : <div className="space-y-4 text-sm">
        <div><p className="text-base font-semibold">{l.user.name}</p><p className="text-slate-500">{l.typeLabel} · {cell(l.fromDate)}{l.toDate !== l.fromDate ? ` to ${cell(l.toDate)}` : ''} · {l.days} day(s){l.halfDay ? ' (half day)' : ''}</p><p className="mt-1">{l.reason}</p></div>
        <div className="flex items-center gap-2"><Badge status={leaveTone(l.status)}>{label(l.status)}</Badge>{l.decisionNote && <span className="text-slate-500">{l.decisionNote}</span>}{l.status === 'PENDING' && l.approvalRequestId && <a className="link" href={`/staff/approvals/${l.approvalRequestId}`}>Decide in Approvals</a>}</div>
        {l.flags.length > 0 && <ul className="list-disc rounded bg-amber-50 py-2 pl-8 pr-2 text-amber-800">{l.flags.map((x: string) => <li key={x}>{x}</li>)}</ul>}
        <div className="flex flex-wrap gap-2">{l.balances.filter((b: any) => b.paid).map((b: any) => <span key={b.type} className="chip bg-slate-100 text-slate-700">{b.label}: {b.balance} left, {b.pending} pending</span>)}</div>
        {l.cover.length > 0 && <div><p className="label">Classes during the leave — cover from free slots</p>{l.cover.map((c: any) => (
          <div key={c.session.id} className="mb-2 rounded border border-slate-100 p-2">
            <p className="font-medium">{dt(c.session.startsAt)} · {c.session.batch ?? ''} {c.session.title ?? ''}{c.session.room ? ` · ${c.session.room}` : ''}</p>
            {assigned.has(c.session.id) ? <p className="text-emerald-700"><UserCheck className="mr-1 inline h-4 w-4" />Cover assigned</p> : c.suggestions.length ? c.suggestions.map((sg: any) => <div key={sg.facultyId} className="mt-1 flex flex-wrap items-center gap-2"><span>{sg.name}</span><span className="text-xs text-slate-500">{sg.reasons.join(' · ')}</span>{l.canAssignCover && <button className="btn-secondary btn-sm ml-auto" disabled={assign.isPending} onClick={() => assign.mutate({ sessionId: c.session.id, facultyId: sg.facultyId })}>Assign</button>}</div>) : <p className="text-rose-700">No teacher is free at this time.</p>}
          </div>
        ))}{!l.canAssignCover && <p className="text-xs text-slate-500">Cover can be assigned once the leave is approved.</p>}</div>}
        {(l.cover as any[])?.length > 0 && l.cover.some?.((c: any) => c.toName) && <p className="text-xs text-slate-500">Assigned: {(l.cover as any[]).filter((c) => c.toName).map((c) => `${c.toName} (${dt(c.startsAt)})`).join(', ')}</p>}
      </div>}
    </Modal>
  );
}

// ───────────── Payroll ─────────────

const RUN_LABEL: Record<string, string> = { DRAFT: 'HR inputs (draft)', INPUTS_SENT: 'With Finance', SUBMITTED: 'Waiting for Admin', APPROVED: 'Approved' };
const RUN_TONE: Record<string, string> = { DRAFT: 'PENDING', INPUTS_SENT: 'PENDING', SUBMITTED: 'PENDING', APPROVED: 'APPROVED' };

function Payroll() {
  const { can } = useAuth();
  const list = useGet<any>('/hr/payroll');
  const [month, setMonth] = useState(thisMonth());
  const run = useGet<any>(`/hr/payroll/${month}`, { retry: false });
  const inv = ['/hr/payroll'];
  const prepare = useMut(() => api(`/hr/payroll/${month}/prepare`, { body: {} }), { success: 'Inputs built from attendance and leave', invalidate: inv });
  const send = useMut(() => api(`/hr/payroll/${month}/send`, { body: {} }), { success: 'Inputs sent to Finance', invalidate: inv });
  const reopen = useMut(() => api(`/hr/payroll/${month}/reopen`, { body: {} }), { success: 'Inputs reopened', invalidate: inv });
  const recalc = useMut(() => api(`/hr/payroll/${month}/recalculate`, { body: {} }), { success: 'Salaries refreshed', invalidate: inv });
  const [confirm, setConfirm] = useState<string[] | null>(null);
  const submit = useMut((confirmWarnings?: boolean) => api(`/hr/payroll/${month}/submit`, { body: { confirmWarnings } }), { success: 'Sent to Admin for approval', invalidate: inv, onSuccess: () => setConfirm(null) });
  const doSubmit = (c?: boolean) => submit.mutateAsync(c).catch((e: any) => { if (e.details?.needsConfirmation) setConfirm(e.details.warnings); });
  const [line, setLine] = useState<any>(null);
  const r = run.data;
  const pay = r?.canSeePay;
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end gap-3">
        <Input type="month" label="Month" value={month} max={thisMonth()} onChange={(e) => setMonth(e.target.value)} />
        {r && <Badge status={RUN_TONE[r.status]}>{RUN_LABEL[r.status]}</Badge>}
        {can('hr:manage') && (!r || r.status === 'DRAFT') && <button className="btn-secondary" disabled={prepare.isPending} onClick={() => prepare.mutate(undefined)}>{r ? 'Rebuild from attendance' : 'Build inputs from attendance'}</button>}
        {can('hr:manage') && r?.status === 'DRAFT' && <button className="btn-primary" disabled={send.isPending || r.checks.inputs.errors.length > 0} onClick={() => send.mutate(undefined)}><Send className="h-4 w-4" /> Send to Finance</button>}
        {can('hr:manage') && r?.status === 'INPUTS_SENT' && <button className="btn-secondary" onClick={() => reopen.mutate(undefined)}>Reopen inputs</button>}
        {can('payroll:manage') && r?.status === 'INPUTS_SENT' && <><button className="btn-secondary" onClick={() => recalc.mutate(undefined)}>Refresh salaries</button><button className="btn-primary" disabled={submit.isPending} onClick={() => doSubmit()}>Submit for Admin approval</button></>}
        {r && <button className="btn-secondary" onClick={() => exportFile(`/hr/payroll/${month}?format=xlsx`, `payroll-${month}.xlsx`)}><Download className="h-4 w-4" /> Excel</button>}
        {r && <button className="btn-secondary" onClick={() => exportFile(`/hr/payroll/${month}?format=pdf`, `payroll-${month}.pdf`)}><FileText className="h-4 w-4" /> PDF</button>}
      </div>
      <p className="text-xs text-slate-500">HR builds the attendance and leave days from check-in and approved leave and sends them to Finance. Finance adds salaries, allowances and deductions; the sheet goes to Admin for approval and is then locked. Days still ahead in the month count as present.</p>
      {run.isLoading ? <PageLoader /> : !r ? <Empty title={`No payroll for ${monthLabel(month)} yet`} /> : <>
        {r.returnedNote && r.status !== 'APPROVED' && <p className="rounded bg-amber-50 p-2 text-sm text-amber-800">Returned by Admin: {r.returnedNote}</p>}
        <div className="grid gap-4 sm:grid-cols-4"><Stat label="Staff" value={r.totals.staff} /><Stat label="Working days" value={r.workingDays} /><Stat label="Loss-of-pay days" value={r.totals.lopDays} tone="amber" />{pay && <Stat label="Total net pay" value={inr(r.totals.net)} tone="green" />}</div>
        {[...r.checks.inputs.errors, ...(r.checks.sheet?.errors ?? [])].length > 0 && <Card title="Fix before sending"><ul className="list-disc pl-5 text-sm text-rose-700">{[...r.checks.inputs.errors, ...(r.checks.sheet?.errors ?? [])].map((x: string) => <li key={x}>{x}</li>)}</ul></Card>}
        {[...r.checks.inputs.warnings, ...(r.checks.sheet?.warnings ?? [])].length > 0 && <Card title="Check these"><ul className="list-disc pl-5 text-sm text-amber-700">{[...r.checks.inputs.warnings, ...(r.checks.sheet?.warnings ?? [])].map((x: string) => <li key={x}>{x}</li>)}</ul></Card>}
        <Card bodyClass="p-0"><div className="overflow-auto"><table className="min-w-full divide-y divide-slate-100 text-sm"><thead className="bg-slate-50"><tr>{['Staff', 'Days', 'Present', 'Paid leave', 'Unpaid', 'Missed', 'Late', 'LOP days', ...(pay ? ['Salary', 'LOP ₹', '+ Allow.', '− Deduct.', 'Net'] : []), ''].map((c) => <th key={c} className="th">{c}</th>)}</tr></thead>
          <tbody className="divide-y divide-slate-100">{r.lines.map((l: any) => <tr key={l.id}>
            <td className="td font-medium">{l.user.name}<div className="text-xs font-normal text-slate-500">{l.user.department?.name ?? ''}</div></td><td className="td">{l.workingDays}</td><td className="td">{l.presentDays}</td><td className="td">{l.paidLeaveDays}</td><td className="td">{l.unpaidLeaveDays}</td><td className="td">{l.absentDays}</td><td className="td">{l.lateCount}</td>
            <td className="td">{l.lopDays}{l.lopDays !== l.computedLop && <div className="text-xs text-amber-700" title={l.adjustNote}>changed from {l.computedLop}</div>}</td>
            {pay && <><td className="td">{l.monthlySalary != null ? inr(l.monthlySalary) : <span className="text-rose-700">not set</span>}</td><td className="td">{l.lopDeduction != null ? inr(l.lopDeduction) : ''}</td><td className="td">{l.allowances ? inr(l.allowances) : ''}</td><td className="td">{l.deductions ? inr(l.deductions) : ''}</td><td className="td font-medium">{l.net != null ? inr(l.net) : ''}{l.financeNote && <div className="text-xs font-normal text-slate-500">{l.financeNote}</div>}</td></>}
            <td className="td">{((can('hr:manage') && r.status === 'DRAFT') || (can('payroll:manage') && r.status === 'INPUTS_SENT')) && <button className="link" onClick={() => setLine(l)}>Adjust</button>}</td>
          </tr>)}</tbody></table></div></Card>
      </>}
      {line && <LineModal month={month} line={line} mode={r?.status === 'DRAFT' ? 'inputs' : 'pay'} onClose={() => setLine(null)} />}
      {confirm && <Modal open onClose={() => setConfirm(null)} title="Check before submitting" footer={<><button className="btn-secondary" onClick={() => setConfirm(null)}>Go back</button><button className="btn-primary" onClick={() => doSubmit(true)}>Submit anyway</button></>}><ul className="list-disc space-y-1 pl-5 text-sm">{confirm.map((x) => <li key={x}>{x}</li>)}</ul></Modal>}
      {list.data?.items.length > 0 && <Card title="Earlier months" bodyClass="p-0"><ul className="divide-y divide-slate-100 text-sm">{list.data.items.map((x: any) => <li key={x.id}><button className="flex w-full justify-between px-5 py-2 text-left hover:bg-slate-50" onClick={() => setMonth(x.month)}><span>{monthLabel(x.month)} · {x.staff} staff</span><Badge status={RUN_TONE[x.status]}>{RUN_LABEL[x.status]}</Badge></button></li>)}</ul></Card>}
    </div>
  );
}

function LineModal({ month, line, mode, onClose }: { month: string; line: any; mode: 'inputs' | 'pay'; onClose: () => void }) {
  const [f, setF] = useState({ lopDays: String(line.lopDays), adjustNote: line.adjustNote ?? '', allowances: String(line.allowances ?? 0), deductions: String(line.deductions ?? 0), financeNote: line.financeNote ?? '' });
  const save = useMut(() => (mode === 'inputs'
    ? api(`/hr/payroll/${month}/lines/${line.id}/inputs`, { method: 'PATCH', body: { lopDays: Number(f.lopDays), adjustNote: f.adjustNote || null } })
    : api(`/hr/payroll/${month}/lines/${line.id}/pay`, { method: 'PATCH', body: { allowances: Number(f.allowances), deductions: Number(f.deductions), financeNote: f.financeNote || null } })), { success: 'Saved', invalidate: ['/hr/payroll'], onSuccess: onClose });
  return (
    <Modal open onClose={onClose} title={`${line.user.name} · ${monthLabel(month)}`} footer={<button className="btn-primary" disabled={save.isPending} onClick={() => save.mutate(undefined)}>Save</button>}>
      {mode === 'inputs' ? <div className="space-y-3">
        <p className="text-sm text-slate-600">From attendance: {line.unpaidLeaveDays} unpaid leave + {line.absentDays} missed check-in = {line.computedLop} loss-of-pay days.</p>
        <Input type="number" step="0.5" label="Loss-of-pay days" value={f.lopDays} onChange={(e) => setF({ ...f, lopDays: e.target.value })} />
        <Textarea label="Reason for the change (required if different)" value={f.adjustNote} onChange={(e) => setF({ ...f, adjustNote: e.target.value })} />
      </div> : <div className="space-y-3">
        <p className="text-sm text-slate-600">Salary {line.monthlySalary != null ? inr(line.monthlySalary) : 'not set'} · loss of pay {line.lopDays} day(s).</p>
        <div className="grid gap-3 sm:grid-cols-2"><Input type="number" label="Allowances (₹)" value={f.allowances} onChange={(e) => setF({ ...f, allowances: e.target.value })} /><Input type="number" label="Deductions (₹)" value={f.deductions} onChange={(e) => setF({ ...f, deductions: e.target.value })} /></div>
        <Textarea label="Note (required with allowances or deductions)" value={f.financeNote} onChange={(e) => setF({ ...f, financeNote: e.target.value })} />
      </div>}
    </Modal>
  );
}

// ───────────── Settings ─────────────

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
function HrSettings({ meta }: { meta: any }) {
  const s0 = meta.settings;
  const [s, setS] = useState({ ...s0, holidaysText: (s0.holidays as string[]).join('\n') });
  const save = useMut(() => api('/hr/settings', { method: 'PUT', body: { workDays: s.workDays, officeStart: s.officeStart, lateGraceMinutes: Number(s.lateGraceMinutes), leaveYearStartMonth: Number(s.leaveYearStartMonth), leaveAllowances: Object.fromEntries(Object.entries(s.leaveAllowances).map(([k, v]) => [k, Number(v)])), holidays: s.holidaysText.split(/\s+/).filter(Boolean), contractAlertDays: Number(s.contractAlertDays), lateFlagCount: Number(s.lateFlagCount), missedFlagCount: Number(s.missedFlagCount) } }), { success: 'HR settings saved', invalidate: ['/hr'] });
  return (
    <Card title="Leave, working days and holidays">
      <div className="space-y-4">
        <div><p className="label">Working days</p><div className="flex gap-2">{WEEKDAYS.map((w, i) => <label key={w} className="flex items-center gap-1 text-sm"><input type="checkbox" checked={s.workDays.includes(i)} onChange={(e) => setS({ ...s, workDays: e.target.checked ? [...s.workDays, i] : s.workDays.filter((x: number) => x !== i) })} />{w}</label>)}</div></div>
        <div className="grid gap-3 sm:grid-cols-4">
          <Input type="time" label="Office start" value={s.officeStart} onChange={(e) => setS({ ...s, officeStart: e.target.value })} />
          <Input type="number" label="Late after (grace minutes)" value={s.lateGraceMinutes} onChange={(e) => setS({ ...s, lateGraceMinutes: e.target.value })} />
          <Select label="Leave year starts" value={String(s.leaveYearStartMonth)} onChange={(e) => setS({ ...s, leaveYearStartMonth: e.target.value })} options={Array.from({ length: 12 }, (_, i) => ({ value: String(i + 1), label: new Date(2026, i, 1).toLocaleString('en-IN', { month: 'long' }) }))} />
          <Input type="number" label="Contract alert (days ahead)" value={s.contractAlertDays} onChange={(e) => setS({ ...s, contractAlertDays: e.target.value })} />
          {Object.keys(s.leaveAllowances).map((k) => <Input key={k} type="number" label={`${meta.leaveTypes.find((t: any) => t.value === k)?.label ?? k} per year`} value={s.leaveAllowances[k]} onChange={(e) => setS({ ...s, leaveAllowances: { ...s.leaveAllowances, [k]: e.target.value } })} />)}
          <Input type="number" label="Flag after late (times/month)" value={s.lateFlagCount} onChange={(e) => setS({ ...s, lateFlagCount: e.target.value })} />
          <Input type="number" label="Flag after missed check-ins" value={s.missedFlagCount} onChange={(e) => setS({ ...s, missedFlagCount: e.target.value })} />
        </div>
        <Textarea label="Holidays (one date per line, YYYY-MM-DD)" rows={6} value={s.holidaysText} onChange={(e) => setS({ ...s, holidaysText: e.target.value })} />
        <button className="btn-primary" disabled={save.isPending} onClick={() => save.mutate(undefined)}>Save</button>
      </div>
    </Card>
  );
}
