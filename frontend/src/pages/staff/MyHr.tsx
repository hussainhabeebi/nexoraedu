import { useState } from 'react';
import { CalendarPlus } from 'lucide-react';
import { api } from '@/lib/api';
import { useGet, useMut } from '@/lib/hooks';
import { cell, d, label } from '@/lib/format';
import { Badge, Card, Empty, Input, Modal, PageHeader, PageLoader, Select, Stat, Textarea } from '@/components/ui';

export const DAY_TONE: Record<string, string> = {
  PRESENT: 'bg-emerald-500', LATE: 'bg-amber-400', LEAVE: 'bg-sky-400', HALF_LEAVE: 'bg-sky-300', UNPAID_LEAVE: 'bg-violet-400',
  ABSENT: 'bg-rose-500', PENDING: 'bg-slate-300', UPCOMING: 'bg-slate-100 ring-1 ring-inset ring-slate-200', OFF: 'bg-white ring-1 ring-inset ring-slate-100',
};
export const DAY_LABEL: Record<string, string> = { PRESENT: 'Present', LATE: 'Late', LEAVE: 'Paid leave', HALF_LEAVE: 'Half-day leave', UNPAID_LEAVE: 'Unpaid leave', ABSENT: 'Missed check-in', PENDING: 'Not checked in yet', UPCOMING: 'Coming up', OFF: 'Day off / holiday' };

export function DayStrip({ days }: { days: { date: string; status: string; lateMinutes?: number }[] }) {
  return (
    <div className="flex flex-wrap gap-1">
      {days.map((x) => <span key={x.date} title={`${cell(x.date)}: ${DAY_LABEL[x.status] ?? x.status}${x.lateMinutes ? ` (${x.lateMinutes} min)` : ''}`} className={`flex h-6 w-6 items-center justify-center rounded text-[10px] ${DAY_TONE[x.status] ?? 'bg-slate-100'} ${['PRESENT', 'LATE', 'LEAVE', 'ABSENT', 'UNPAID_LEAVE'].includes(x.status) ? 'text-white' : 'text-slate-500'}`}>{Number(x.date.slice(8))}</span>)}
    </div>
  );
}
export function DayLegend() {
  return <div className="mt-2 flex flex-wrap gap-3 text-xs text-slate-500">{['PRESENT', 'LATE', 'LEAVE', 'UNPAID_LEAVE', 'ABSENT', 'OFF'].map((k) => <span key={k} className="flex items-center gap-1"><span className={`inline-block h-3 w-3 rounded ${DAY_TONE[k]}`} />{DAY_LABEL[k]}</span>)}</div>;
}
export const leaveTone = (s: string) => (s === 'APPROVED' ? 'APPROVED' : s === 'PENDING' ? 'PENDING' : s === 'REJECTED' ? 'REJECTED' : 'CANCELLED');

/** Every staff member's own HR page (client document §5: staff see only their own record). */
export default function MyHr() {
  const { data, isLoading } = useGet<any>('/hr/me');
  const meta = useGet<any>('/hr/meta', { staleTime: 5 * 60_000 });
  const [apply, setApply] = useState(false);
  const [contact, setContact] = useState<any>(null);
  const cancel = useMut((id: string) => api(`/hr/leave/${id}/cancel`, { body: {} }), { success: 'Leave cancelled', invalidate: ['/hr/me'] });
  const saveContact = useMut(() => api('/hr/me', { method: 'PATCH', body: contact }), { success: 'Saved', invalidate: ['/hr/me'], onSuccess: () => setContact(null) });
  if (isLoading || !data || !meta.data) return <PageLoader />;
  const rec = data.record;
  const s = data.attendance?.summary;
  const today = meta.data.today;
  return (
    <div className="space-y-6">
      <PageHeader title="My leave & attendance" subtitle="Your HR record, leave balance and this month's attendance from check-in." actions={<button className="btn-primary" onClick={() => setApply(true)}><CalendarPlus className="h-4 w-4" /> Apply for leave</button>} />
      <div className="grid gap-4 sm:grid-cols-4">{data.balances.filter((b: any) => b.paid).map((b: any) => <Stat key={b.type} label={b.label} value={`${b.balance} left`} hint={`${b.used} used${b.pending ? ` · ${b.pending} pending` : ''} of ${b.allowance}`} tone={b.balance <= 0 ? 'rose' : 'sky'} />)}
        {s && <Stat label="This month" value={`${s.present} present`} hint={`${s.late} late · ${s.absent} missed check-in`} tone={s.absent ? 'amber' : 'green'} />}</div>
      {data.attendance && <Card title={`Attendance · ${data.month.split('-').reverse().join('-')}`}><DayStrip days={data.attendance.days} /><DayLegend /><p className="mt-2 text-xs text-slate-500">Taken from your check-ins. Teachers are late after the first class of the day; others after the office start time. Something wrong? Tell HR.</p></Card>}
      <Card title="My leave" bodyClass="p-0">{data.leaves.length ? <ul className="divide-y divide-slate-100">{data.leaves.map((l: any) => (
        <li key={l.id} className="flex flex-col gap-1 px-5 py-3 sm:flex-row sm:items-center sm:justify-between">
          <div><p className="font-medium">{l.typeLabel} · {cell(l.fromDate)}{l.toDate !== l.fromDate ? ` to ${cell(l.toDate)}` : ''} <span className="text-sm font-normal text-slate-500">({l.days} day{l.days === 1 ? '' : 's'}{l.halfDay ? ', half day' : ''})</span></p><p className="text-sm text-slate-600">{l.reason}</p>{l.decisionNote && <p className="text-xs text-slate-500">{l.decisionNote}</p>}</div>
          <div className="flex items-center gap-2"><Badge status={leaveTone(l.status)}>{label(l.status)}</Badge>{(l.status === 'PENDING' || (l.status === 'APPROVED' && l.fromDate > today)) && <button className="text-sm text-rose-700" onClick={() => cancel.mutate(l.id)}>Cancel</button>}</div>
        </li>
      ))}</ul> : <Empty title="No leave yet" />}</Card>
      <Card title="My record" actions={rec && <button className="link" onClick={() => setContact({ address: rec.address ?? '', emergencyName: rec.emergencyName ?? '', emergencyPhone: rec.emergencyPhone ?? '' })}>Update contact details</button>}>
        {rec ? <dl className="grid gap-3 text-sm sm:grid-cols-3">
          {[['Employee code', rec.employeeCode], ['Designation', data.user.designation], ['Department', data.user.department?.name], ['Joined', data.user.joiningDate ? d(data.user.joiningDate) : null], ['Employment', meta.data.employmentTypes.find((t: any) => t.value === rec.employmentType)?.label], ['Contract', rec.contractEnd ? `${cell(rec.contractStart)} to ${cell(rec.contractEnd)}` : null], ['Emergency contact', rec.emergencyName ? `${rec.emergencyName} ${rec.emergencyPhone ?? ''}` : null], ['Address', rec.address]].map(([k, v]) => <div key={k as string}><dt className="text-xs text-slate-500">{k}</dt><dd>{v || '—'}</dd></div>)}
        </dl> : <p className="text-sm text-slate-500">HR has not created your record yet.</p>}
        {data.flags.length > 0 && <p className="mt-3 rounded bg-amber-50 p-2 text-sm text-amber-800">{data.flags.join(' · ')} — please give these to HR.</p>}
      </Card>
      {apply && <ApplyLeave meta={meta.data} balances={data.balances} onClose={() => setApply(false)} />}
      {contact && <Modal open onClose={() => setContact(null)} title="Contact details" footer={<button className="btn-primary" disabled={saveContact.isPending} onClick={() => saveContact.mutate(undefined)}>Save</button>}>
        <div className="space-y-3"><Textarea label="Address" value={contact.address} onChange={(e) => setContact({ ...contact, address: e.target.value })} /><Input label="Emergency contact name" value={contact.emergencyName} onChange={(e) => setContact({ ...contact, emergencyName: e.target.value })} /><Input label="Emergency contact phone" value={contact.emergencyPhone} onChange={(e) => setContact({ ...contact, emergencyPhone: e.target.value })} /></div>
      </Modal>}
    </div>
  );
}

function ApplyLeave({ meta, balances, onClose }: { meta: any; balances: any[]; onClose: () => void }) {
  const [f, setF] = useState({ type: 'CASUAL', fromDate: '', toDate: '', halfDay: false, reason: '' });
  const save = useMut(() => api('/hr/leave', { body: { ...f, toDate: f.halfDay ? f.fromDate : f.toDate || f.fromDate } }), { success: 'Leave applied — it is now with your approver', invalidate: ['/hr/me'], onSuccess: onClose });
  const bal = balances.find((b) => b.type === f.type);
  return (
    <Modal open onClose={onClose} title="Apply for leave" footer={<><button className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={!f.fromDate || f.reason.trim().length < 3 || save.isPending} onClick={() => save.mutate(undefined)}>Apply</button></>}>
      <div className="space-y-3">
        <Select label="Type" value={f.type} onChange={(e) => setF({ ...f, type: e.target.value })} options={meta.leaveTypes.map((t: any) => ({ value: t.value, label: t.label }))} />
        {bal?.paid && <p className="text-xs text-slate-500">{bal.balance} day(s) left this leave year{bal.pending ? `, ${bal.pending} waiting for approval` : ''}.</p>}
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.halfDay} onChange={(e) => setF({ ...f, halfDay: e.target.checked })} /> Half day</label>
        <div className="grid gap-3 sm:grid-cols-2"><Input type="date" label={f.halfDay ? 'Date' : 'From'} value={f.fromDate} onChange={(e) => setF({ ...f, fromDate: e.target.value })} />{!f.halfDay && <Input type="date" label="To" min={f.fromDate} value={f.toDate} onChange={(e) => setF({ ...f, toDate: e.target.value })} hint="Days off and holidays are not counted." />}</div>
        <Textarea label="Reason" value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} />
        <p className="text-xs text-slate-500">Teachers: HR will arrange cover for your classes from teachers who are free.</p>
      </div>
    </Modal>
  );
}
