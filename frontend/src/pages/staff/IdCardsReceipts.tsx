import { useState } from 'react';
import { Download, Printer, RefreshCw, Search, Send } from 'lucide-react';
import { toast } from 'sonner';
import { api, download, qs } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { useBatches, useCourses, useGet, useMut } from '@/lib/hooks';
import { d, inr, label } from '@/lib/format';
import { DataTable } from '@/components/DataTable';
import { Badge, Empty, Modal, PageHeader, Stat, Tabs, Textarea, useDebounced } from '@/components/ui';

type Tab = 'students' | 'staff' | 'receipts';
const MODES = ['CASH', 'CHEQUE', 'BANK_TRANSFER', 'UPI', 'CARD', 'ONLINE'];
const dmy = (s?: string | null) => (s ? s.split('-').reverse().join('-') : '—');
const today = () => new Date().toISOString().slice(0, 10);
const monthStart = () => today().slice(0, 8) + '01';

/** ID cards (students, staff) and fee receipts in one place. Cards and receipts are generated from ERP records. */
export default function IdCardsReceipts() {
  const { can } = useAuth();
  const tabs = [
    ...(can('students:manage') ? [{ key: 'students' as Tab, label: 'Student ID cards' }] : []),
    ...(can('hr:manage') ? [{ key: 'staff' as Tab, label: 'Staff ID cards' }] : []),
    ...(can('finance:read') ? [{ key: 'receipts' as Tab, label: 'Fee receipts' }] : []),
  ];
  const [tab, setTab] = useState<Tab>(tabs[0]?.key ?? 'receipts');
  return (
    <div>
      <PageHeader title="ID cards & receipts" subtitle="Generated automatically from student, staff and payment records" />
      {tabs.length > 1 && <Tabs tabs={tabs} value={tab} onChange={setTab} />}
      {tab === 'students' && <StudentCards />}
      {tab === 'staff' && <StaffCards />}
      {tab === 'receipts' && <Receipts />}
    </div>
  );
}

const openPdf = (path: string, name: string) => download(path, name, true).catch((e) => toast.error(e.message));

function CardCell({ card }: { card: any }) {
  return card ? <div><p className="font-mono text-xs">{card.cardNumber}</p><p className="text-xs text-slate-500">Issued {d(card.issuedAt)} · valid to {dmy(card.validUntil)}</p></div> : <Badge status="PENDING">Not issued</Badge>;
}

function Reissue({ card, onClose }: { card: any; onClose: () => void }) {
  const [reason, setReason] = useState('');
  const m = useMut(() => api(`/id-cards/${card.id}/reissue`, { body: { reason } }), { success: (r: any) => `New card ${r.cardNumber} issued; ${r.replaces} no longer valid`, invalidate: ['/id-cards'], onSuccess: onClose });
  return (
    <Modal open onClose={onClose} title={`Reissue card ${card.cardNumber}`} footer={<button className="btn-primary" disabled={reason.trim().length < 3 || m.isPending} onClick={() => m.mutate(undefined)}><RefreshCw className="h-4 w-4" /> Reissue</button>}>
      <p className="mb-3 text-sm text-slate-600">The old card's QR code will show "not valid". Print the new card afterwards.</p>
      <Textarea label="Reason" required placeholder="Lost card, name corrected, new photo…" value={reason} onChange={(e) => setReason(e.target.value)} />
    </Modal>
  );
}

function StudentCards() {
  const courses = useCourses();
  const [f, setF] = useState({ courseId: '', batchId: '', issued: '', q: '' });
  const batches = useBatches(f.courseId || undefined);
  const dq = useDebounced(f.q);
  const [page, setPage] = useState(1);
  const [sel, setSel] = useState<string[]>([]);
  const [re, setRe] = useState<any>(null);
  const filters = { courseId: f.courseId, batchId: f.batchId, q: dq };
  const { data, isLoading } = useGet<any>(`/id-cards/students${qs({ ...filters, issued: f.issued, page, pageSize: 25 })}`);
  const set = (k: string, v: string) => { setF({ ...f, [k]: v, ...(k === 'courseId' && { batchId: '' }) }); setPage(1); setSel([]); };
  const print = (extra: Record<string, string>, layout = 'sheet') => openPdf(`/id-cards/students/cards.pdf${qs({ ...extra, layout })}`, 'student-id-cards.pdf');
  const canBulk = !!(f.batchId || f.courseId || dq);
  return (
    <div className="space-y-5">
      {data?.summary && <div className="grid gap-4 sm:grid-cols-3"><Stat label="Current students" value={data.summary.students} /><Stat label="Cards issued" value={data.summary.issued} tone="green" /><Stat label="Not issued yet" value={data.summary.notIssued} tone={data.summary.notIssued ? 'amber' : 'green'} /></div>}
      <div className="flex flex-wrap gap-2">
        <button className="btn-primary" disabled={!sel.length} onClick={() => print({ ids: sel.join(',') })}><Printer className="h-4 w-4" /> Print selected ({sel.length})</button>
        <button className="btn-secondary" disabled={!canBulk} title={canBulk ? '' : 'Choose a course or batch first'} onClick={() => print({ ...filters, notIssued: '1' })}><Printer className="h-4 w-4" /> Print all not yet issued</button>
        <button className="btn-secondary" disabled={!canBulk} title={canBulk ? '' : 'Choose a course or batch first'} onClick={() => print(filters)}>Print all in this list</button>
      </div>
      <DataTable
        rows={data?.items ?? []} loading={isLoading} total={data?.total} page={page} pageSize={25} onPage={setPage}
        selectable selected={sel} onSelect={setSel}
        empty={<Empty title="No students match" hint="Current students (admitted, active, on hold) are listed." />}
        toolbar={<>
          <div className="relative w-full sm:w-56"><Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" /><input className="input pl-9" placeholder="Name or student ID" value={f.q} onChange={(e) => set('q', e.target.value)} /></div>
          <select className="input w-auto" value={f.courseId} onChange={(e) => set('courseId', e.target.value)} aria-label="Course"><option value="">All courses</option>{courses.data?.items.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
          <select className="input w-auto" value={f.batchId} onChange={(e) => set('batchId', e.target.value)} aria-label="Batch"><option value="">All batches</option>{batches.data?.items.map((b) => <option key={b.id} value={b.id}>{b.code}</option>)}</select>
          <select className="input w-auto" value={f.issued} onChange={(e) => set('issued', e.target.value)} aria-label="Card"><option value="">Any card status</option><option value="no">Not issued yet</option><option value="yes">Issued</option></select>
        </>}
        columns={[
          { key: 'fullName', header: 'Student', cell: (r: any) => <div><p className="font-medium">{r.fullName}</p><p className="text-xs text-slate-500">{r.studentCode}</p></div> },
          { key: 'course', header: 'Course / batch', cell: (r: any) => <span className="text-sm">{r.course.name}{r.batch ? ` · ${r.batch.code}` : ''}</span> },
          { key: 'photo', header: 'Photo', cell: (r: any) => (r.hasPhoto ? <Badge status="APPROVED">Uploaded</Badge> : <span className="text-xs text-amber-700">Missing — initials print instead</span>) },
          { key: 'card', header: 'Card', cell: (r: any) => <CardCell card={r.card} /> },
          { key: 'actions', header: '', cell: (r: any) => <div className="flex justify-end gap-1">
            <button className="btn-ghost btn-sm" onClick={() => print({ ids: r.id }, 'single')} aria-label={`Print card for ${r.fullName}`}><Printer className="h-4 w-4" /></button>
            {r.card && <button className="btn-ghost btn-sm" onClick={() => setRe(r.card)} aria-label={`Reissue card for ${r.fullName}`}><RefreshCw className="h-4 w-4" /></button>}
          </div> },
        ]}
      />
      <p className="text-xs text-slate-500">Cards are issued the first time they are printed; printing again gives the same card. The photo is the passport photo uploaded with the student's documents. Sheets print 10 cards per A4 page (85.6 × 54 mm each).</p>
      {re && <Reissue card={re} onClose={() => setRe(null)} />}
    </div>
  );
}

function StaffCards() {
  const [f, setF] = useState({ departmentId: '', issued: '', q: '' });
  const dq = useDebounced(f.q);
  const depts = useGet<any>('/admin/departments');
  const [page, setPage] = useState(1);
  const [sel, setSel] = useState<string[]>([]);
  const [re, setRe] = useState<any>(null);
  const { data, isLoading } = useGet<any>(`/id-cards/staff${qs({ departmentId: f.departmentId, q: dq, issued: f.issued, page, pageSize: 25 })}`);
  const set = (k: string, v: string) => { setF({ ...f, [k]: v }); setPage(1); setSel([]); };
  const print = (extra: Record<string, string>, layout = 'sheet') => openPdf(`/id-cards/staff/cards.pdf${qs({ ...extra, layout })}`, 'staff-id-cards.pdf');
  return (
    <div className="space-y-5">
      {data?.summary && <div className="grid gap-4 sm:grid-cols-3"><Stat label="Active staff" value={data.summary.staff} /><Stat label="Cards issued" value={data.summary.issued} tone="green" /><Stat label="Not issued yet" value={data.summary.notIssued} tone={data.summary.notIssued ? 'amber' : 'green'} /></div>}
      <div className="flex flex-wrap gap-2">
        <button className="btn-primary" disabled={!sel.length} onClick={() => print({ ids: sel.join(',') })}><Printer className="h-4 w-4" /> Print selected ({sel.length})</button>
        <button className="btn-secondary" onClick={() => print({ departmentId: f.departmentId, q: dq, notIssued: '1' })}><Printer className="h-4 w-4" /> Print all not yet issued</button>
      </div>
      <DataTable
        rows={data?.items ?? []} loading={isLoading} total={data?.total} page={page} pageSize={25} onPage={setPage}
        selectable selected={sel} onSelect={setSel}
        empty={<Empty title="No staff match" />}
        toolbar={<>
          <div className="relative w-full sm:w-56"><Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" /><input className="input pl-9" placeholder="Name or username" value={f.q} onChange={(e) => set('q', e.target.value)} /></div>
          <select className="input w-auto" value={f.departmentId} onChange={(e) => set('departmentId', e.target.value)} aria-label="Department"><option value="">All departments</option>{depts.data?.items?.map((x: any) => <option key={x.id} value={x.id}>{x.name}</option>)}</select>
          <select className="input w-auto" value={f.issued} onChange={(e) => set('issued', e.target.value)} aria-label="Card"><option value="">Any card status</option><option value="no">Not issued yet</option><option value="yes">Issued</option></select>
        </>}
        columns={[
          { key: 'name', header: 'Staff member', cell: (r: any) => <div><p className="font-medium">{r.name}</p><p className="text-xs text-slate-500">{r.staffRecord?.employeeCode || r.username}</p></div> },
          { key: 'designation', header: 'Designation / department', cell: (r: any) => <span className="text-sm">{[r.designation, r.department?.name].filter(Boolean).join(' · ') || '—'}</span> },
          { key: 'card', header: 'Card', cell: (r: any) => <CardCell card={r.card} /> },
          { key: 'actions', header: '', cell: (r: any) => <div className="flex justify-end gap-1">
            <button className="btn-ghost btn-sm" onClick={() => print({ ids: r.id }, 'single')} aria-label={`Print card for ${r.name}`}><Printer className="h-4 w-4" /></button>
            {r.card && <button className="btn-ghost btn-sm" onClick={() => setRe(r.card)} aria-label={`Reissue card for ${r.name}`}><RefreshCw className="h-4 w-4" /></button>}
          </div> },
        ]}
      />
      <p className="text-xs text-slate-500">Staff cards show the employee code (or username), designation and department, and are valid until the contract end date (or 12 months).</p>
      {re && <Reissue card={re} onClose={() => setRe(null)} />}
    </div>
  );
}

function Receipts() {
  const { can } = useAuth();
  const [f, setF] = useState({ from: monthStart(), to: today(), mode: '', status: '', q: '' });
  const dq = useDebounced(f.q);
  const [page, setPage] = useState(1);
  const filters = { from: f.from, to: f.to, mode: f.mode, status: f.status, q: dq };
  const { data, isLoading } = useGet<any>(`/finance/payments${qs({ ...filters, page, pageSize: 25 })}`);
  const set = (k: string, v: string) => { setF({ ...f, [k]: v }); setPage(1); };
  const resend = useMut((id: string) => api(`/finance/payments/${id}/resend-receipt`, { body: {} }), { success: 'Receipt details sent to the student again' });
  return (
    <div className="space-y-5">
      <div className="grid gap-4 sm:grid-cols-2"><Stat label="Receipts in range" value={data?.total ?? '—'} /><Stat label="Amount received (not cancelled)" value={data ? inr(data.sum) : '—'} tone="green" /></div>
      <div className="flex flex-wrap gap-2">
        <button className="btn-primary" disabled={!f.from || !f.to || !data?.total} onClick={() => openPdf(`/finance/receipts/bundle.pdf${qs(filters)}`, `receipts-${f.from}-to-${f.to}.pdf`)}><Download className="h-4 w-4" /> Download all receipts (one PDF)</button>
        <button className="btn-secondary" onClick={() => download(`/finance/payments${qs({ ...filters, format: 'csv' })}`, 'receipts.csv').catch((e) => toast.error(e.message))}><Download className="h-4 w-4" /> Export list (CSV)</button>
      </div>
      <DataTable
        rows={data?.items ?? []} loading={isLoading} total={data?.total} page={page} pageSize={25} onPage={setPage}
        empty={<Empty title="No receipts in this range" hint="A receipt is created automatically for every payment recorded." />}
        toolbar={<>
          <div className="relative w-full sm:w-56"><Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" /><input className="input pl-9" placeholder="Receipt no., name, reference" value={f.q} onChange={(e) => set('q', e.target.value)} /></div>
          <input type="date" className="input w-auto" value={f.from} onChange={(e) => set('from', e.target.value)} aria-label="From" />
          <input type="date" className="input w-auto" value={f.to} onChange={(e) => set('to', e.target.value)} aria-label="To" />
          <select className="input w-auto" value={f.mode} onChange={(e) => set('mode', e.target.value)} aria-label="Payment method"><option value="">All methods</option>{MODES.map((m) => <option key={m} value={m}>{label(m)}</option>)}</select>
          <select className="input w-auto" value={f.status} onChange={(e) => set('status', e.target.value)} aria-label="Status"><option value="">Any status</option><option value="POSTED">Posted</option><option value="CANCEL_REQUESTED">Cancellation requested</option><option value="CANCELLED">Cancelled</option></select>
        </>}
        columns={[
          { key: 'receiptNumber', header: 'Receipt', cell: (r: any) => <span className="font-mono text-sm">{r.receiptNumber}</span> },
          { key: 'paidAt', header: 'Date', cell: (r: any) => d(r.paidAt) },
          { key: 'student', header: 'Student', cell: (r: any) => <div><p className="font-medium">{r.student.fullName}</p><p className="text-xs text-slate-500">{r.student.studentCode}</p></div> },
          { key: 'mode', header: 'Method', cell: (r: any) => label(r.mode) },
          { key: 'amount', header: 'Amount', cell: (r: any) => <b>{inr(Number(r.amount))}</b> },
          { key: 'status', header: 'Status', cell: (r: any) => <Badge status={r.status} /> },
          { key: 'actions', header: '', cell: (r: any) => <div className="flex justify-end gap-1">
            <button className="btn-ghost btn-sm" onClick={() => openPdf(`/finance/payments/${r.id}/receipt.pdf`, `${r.receiptNumber}.pdf`)} aria-label={`Open receipt ${r.receiptNumber}`}><Printer className="h-4 w-4" /></button>
            {can('finance:collect') && r.status !== 'CANCELLED' && <button className="btn-ghost btn-sm" disabled={resend.isPending} onClick={() => confirm(`Send receipt ${r.receiptNumber} details to ${r.student.fullName} again?`) && resend.mutate(r.id)} aria-label={`Send receipt ${r.receiptNumber} again`}><Send className="h-4 w-4" /></button>}
          </div> },
        ]}
      />
      <p className="text-xs text-slate-500">Every payment gets a numbered receipt automatically, and the student is notified at once (in-app, e-mail, WhatsApp). Students and parents can download their receipts from their portals.</p>
    </div>
  );
}
