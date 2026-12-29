import { useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { AlertTriangle, ArrowLeft, Camera, Eye, Mail, MessageCircle, Pencil, Phone, Trash2, Upload } from 'lucide-react';
import { api, download } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { useBatches, useCourses, useGet, useMasters, useMut } from '@/lib/hooks';
import { d, dt, inr, label } from '@/lib/format';
import StudentAccount from '@/components/StudentAccount';
import WaChat from '@/components/WaChat';
import EnrollmentHistory from '@/components/EnrollmentHistory';
import { Avatar, Badge, Card, Confirm, Empty, Input, KV, Modal, PageLoader, Progress, Select, Tabs, Textarea } from '@/components/ui';
import { StudentRemarks } from './Remarks';

type Tab = 'overview' | 'enrollments' | 'fees' | 'academics' | 'remarks' | 'documents' | 'history' | 'whatsapp';
const STATUSES = ['ADMITTED', 'ACTIVE', 'ON_HOLD', 'COMPLETED', 'WITHDRAWN', 'TERMINATED'];

/** Guardians, with parent portal access (fees and receipts of this student) managed by student administrators. */
function Guardians({ studentId, guardians }: { studentId: string; guardians: any[] }) {
  const { can } = useAuth();
  const [unlink, setUnlink] = useState<any>(null);
  const inv = [`/students/${studentId}`];
  const create = useMut((gid: string) => api(`/students/${studentId}/guardians/${gid}/parent-account`, { body: {} }), {
    success: (r: any) => (r.linkedExisting ? 'Linked to the existing parent account' : `Parent account ${r.username} created; activation link sent by WhatsApp / email`), invalidate: inv,
  });
  const remove = useMut((gid: string) => api(`/students/${studentId}/guardians/${gid}/parent-account`, { method: 'DELETE' }), { success: 'Parent portal access removed', invalidate: inv, onSuccess: () => setUnlink(null) });
  return (
    <Card title="Guardians">
      {guardians.length ? (
        <ul className="divide-y divide-slate-100 text-sm">
          {guardians.map((g) => (
            <li key={g.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <span><span className="text-slate-500">{g.relation}:</span> {g.name} · {g.phone}{g.email ? ` · ${g.email}` : ''}</span>
              {g.userId ? (
                <span className="flex items-center gap-2"><Badge status="ACTIVE">Parent portal</Badge>{can('students:manage') && <button className="btn-ghost btn-sm" onClick={() => setUnlink(g)}>Remove access</button>}</span>
              ) : can('students:manage') ? (
                <button className="btn-secondary btn-sm" disabled={create.isPending || !g.email} title={g.email ? 'Create a parent sign-in to view fees and receipts' : 'Add an email for this guardian first'} onClick={() => create.mutate(g.id)}>Give parent portal access</button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : <p className="text-sm text-slate-500">None recorded</p>}
      <Confirm open={!!unlink} onClose={() => setUnlink(null)} title="Remove parent portal access?" message={unlink ? `${unlink.name} will no longer see this student's fees and receipts. The account is deactivated if no other children remain linked.` : ''} confirmLabel="Remove access" onConfirm={() => remove.mutate(unlink.id)} />
    </Card>
  );
}

type EditForm = { fullName: string; dob: string; gender: string; phone: string; email: string; address: string; city: string };

/** Edit the student's personal details (Admin). Course / batch changes go through Batch transfer. */
function EditStudent({ s, onClose }: { s: any; onClose: () => void }) {
  const [f, setF] = useState<EditForm>({ fullName: s.fullName, dob: String(s.dob).slice(0, 10), gender: s.gender, phone: s.phone, email: s.email, address: s.address, city: s.city ?? '' });
  const set = (k: keyof EditForm) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const changed = (Object.keys(f) as (keyof EditForm)[]).filter((k) => (k === 'dob' ? String(s.dob).slice(0, 10) : k === 'city' ? s.city ?? '' : s[k]) !== f[k]);
  const m = useMut(() => api(`/students/${s.id}`, { method: 'PATCH', body: Object.fromEntries(changed.map((k) => [k, k === 'city' ? f.city || null : f[k]])) }), { success: 'Student details updated', invalidate: ['/students', '/dashboard'], onSuccess: onClose });
  return (
    <Modal open onClose={onClose} title="Edit student details" size="lg" footer={<button className="btn-primary" disabled={!changed.length || m.isPending} onClick={() => m.mutate(undefined)}>Save changes</button>}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Input className="sm:col-span-2" label="Full name" required value={f.fullName} onChange={set('fullName')} />
        <Input label="Date of birth" type="date" required value={f.dob} onChange={set('dob')} />
        <Select label="Gender" value={f.gender} onChange={set('gender')} options={['Male', 'Female', 'Other'].map((g) => ({ value: g, label: g }))} />
        <Input label="Phone" required value={f.phone} onChange={set('phone')} />
        <Input label="Email" type="email" required value={f.email} onChange={set('email')} />
        <Textarea className="sm:col-span-2" label="Address" required value={f.address} onChange={set('address')} />
        <Input label="City" value={f.city} onChange={set('city')} />
      </div>
      <p className="mt-3 text-xs text-slate-500">Every change is recorded in the student's History and the audit log. To change course or batch, use Batch transfer.</p>
    </Modal>
  );
}

/** Delete a student (Admin): typed confirmation and a reason. */
function DeleteStudent({ s, onClose }: { s: any; onClose: () => void }) {
  const nav = useNavigate();
  const [reason, setReason] = useState('');
  const [code, setCode] = useState('');
  const m = useMut(() => api(`/students/${s.id}`, { method: 'DELETE', body: { reason, confirmCode: code } }), { success: `Student ${s.studentCode} deleted`, invalidate: ['/students', '/dashboard', '/id-cards'], onSuccess: () => { onClose(); nav('/staff/students'); } });
  return (
    <Modal open onClose={onClose} title={`Delete ${s.fullName}?`} footer={<button className="btn-danger" disabled={reason.trim().length < 5 || code.trim().toUpperCase() !== s.studentCode.toUpperCase() || m.isPending} onClick={() => m.mutate(undefined)}><Trash2 className="h-4 w-4" /> Delete student</button>}>
      <div className="space-y-3 text-sm">
        <p className="text-slate-600">The student will be removed from all lists, their batch and search; their portal login and ID card stop working, and the phone and e-mail can be used for a new registration. Their history is kept in the audit log.</p>
        <p className="rounded-lg bg-amber-50 px-3 py-2 text-amber-800">Students with payments that are not cancelled, or an issued certificate, cannot be deleted — set the status to Withdrawn instead.</p>
        <Textarea label="Reason" required placeholder="Test entry, duplicate registration, entered by mistake…" value={reason} onChange={(e) => setReason(e.target.value)} />
        <Input label={`Type the student ID ${s.studentCode} to confirm`} required value={code} onChange={(e) => setCode(e.target.value)} />
      </div>
    </Modal>
  );
}

export default function StudentProfile() {
  const { id } = useParams();
  const { can } = useAuth();
  const [sp, setSp] = useSearchParams();
  const tab = (sp.get('tab') as Tab) || 'overview';
  const { data: s, isLoading, error } = useGet<any>(`/students/${id}`);
  const docTypes = useMasters('document_type');
  const courses = useCourses();
  const [modal, setModal] = useState<'' | 'status' | 'transfer' | 'edit' | 'doc'>('');
  const [st, setSt] = useState({ status: '', reason: '' });
  const [del, setDel] = useState(false);
  const [tr, setTr] = useState({ toBatchId: '', reason: '' });
  const [trCourse, setTrCourse] = useState('');
  const batches = useBatches(trCourse || s?.courseId);
  const [doc, setDoc] = useState<{ type: string; file: File | null }>({ type: '', file: null });
  const [rej, setRej] = useState<string | null>(null);
  const inv = ['/students', '/dashboard', '/approvals'];
  const statusM = useMut(() => api(`/students/${id}/status`, { body: st }), { success: 'Status updated', invalidate: inv, onSuccess: () => setModal('') });
  const trM = useMut(() => api(`/students/${id}/transfer`, { body: tr }), { success: 'Transfer sent for approval', invalidate: inv, onSuccess: () => setModal('') });
  const docM = useMut(() => { const fd = new FormData(); fd.append('type', doc.type); fd.append('file', doc.file!); return api(`/students/${id}/documents`, { body: fd }); }, { success: 'Document uploaded', invalidate: inv, onSuccess: () => setModal('') });
  const verifyM = useMut(({ docId, status, remarks }: any) => api(`/documents/${docId}/verify`, { body: { status, remarks } }), { success: 'Document updated', invalidate: inv, onSuccess: () => setRej(null) });
  const photoM = useMut((f: File) => { const fd = new FormData(); fd.append('file', f); return api(`/students/${id}/photo`, { body: fd }); }, { success: 'Photo updated', invalidate: inv });

  if (isLoading) return <PageLoader />;
  if (error) return <Empty title="Student not found" hint={(error as Error).message} />;
  const att = s.attendance;
  const setTab = (t: Tab) => setSp({ tab: t });

  return (
    <div className="space-y-6">
      <Link to="/staff/students" className="inline-flex items-center gap-1 text-sm text-slate-500 hover:text-slate-800"><ArrowLeft className="h-4 w-4" /> Students</Link>
      <div className="card p-5">
        <div className="flex flex-col gap-5 sm:flex-row sm:items-center">
          <div className="relative">
            <Avatar name={s.fullName} src={s.photoUrl} size="lg" />
            {can('students:manage') && <label className="absolute -bottom-1 -right-1 cursor-pointer rounded-full bg-white p-1.5 shadow ring-1 ring-slate-200" title="Change photo"><Camera className="h-3.5 w-3.5" /><input type="file" accept="image/*" className="sr-only" onChange={(e) => e.target.files?.[0] && photoM.mutate(e.target.files[0])} /></label>}
          </div>
          <div className="flex-1">
            <div className="flex flex-wrap items-center gap-2"><h1 className="text-2xl font-bold">{s.fullName}</h1><Badge status={s.status} /></div>
            <p className="text-sm text-slate-500">{s.studentCode} · {s.course.name} · {s.batch?.name ?? 'No batch'} · admitted {d(s.admissionDate)}</p>
            <div className="mt-2 flex flex-wrap gap-2 text-sm">
              <a href={`tel:${s.phone}`} className="btn-secondary btn-sm"><Phone className="h-4 w-4" /> {s.phone}</a>
              <a href={`mailto:${s.email}`} className="btn-secondary btn-sm"><Mail className="h-4 w-4" /> {s.email}</a>
              {can('whatsapp:send') && <button className="btn-success btn-sm" onClick={() => setTab('whatsapp')}><MessageCircle className="h-4 w-4" /> WhatsApp</button>}
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            {can('students:manage', 'academics:manage') && <button className="btn-secondary" onClick={() => { setSt({ status: s.status, reason: '' }); setModal('status'); }}>Change status</button>}
            {can('students:manage', 'academics:manage') && <button className="btn-secondary" onClick={() => setModal('transfer')}>Batch transfer</button>}
            {can('students:manage') && <button className="btn-secondary" onClick={() => setModal('edit')}><Pencil className="h-4 w-4" /> Edit details</button>}
            {can('students:manage') && <button className="btn-secondary text-rose-600" onClick={() => setDel(true)}><Trash2 className="h-4 w-4" /> Delete</button>}
          </div>
        </div>
        {!!s.missingDocuments.length && <p className="mt-4 flex items-center gap-2 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800"><AlertTriangle className="h-4 w-4" /> Missing mandatory documents: {s.missingDocuments.join(', ')}</p>}
      </div>

      <Tabs value={tab} onChange={setTab} tabs={[
        { key: 'overview', label: 'Overview' }, { key: 'enrollments', label: 'Enrollments' }, ...(s.balance != null ? [{ key: 'fees' as const, label: 'Fees' }] : []), { key: 'academics', label: 'Attendance & results' }, ...(can('remarks:read', 'attendance:mark', 'academics:manage', 'students:manage') ? [{ key: 'remarks' as const, label: 'Remarks' }] : []),
        { key: 'documents', label: 'Documents', count: s.documents.length }, { key: 'history', label: 'History' }, ...(can('whatsapp:send') ? [{ key: 'whatsapp' as const, label: 'WhatsApp' }] : []),
      ]} />

      {tab === 'overview' && (
        <div className="grid gap-6 lg:grid-cols-3">
          <div className="space-y-6 lg:col-span-2">
            <Card title="Personal"><KV items={[['Date of birth', d(s.dob)], ['Gender', s.gender], ['Phone', s.phone], ['Email', s.email], ['Address', `${s.address}${s.city ? `, ${s.city}` : ''}`], ['Portal login', s.user ? `${s.studentCode.toLowerCase()} · last login ${s.user.lastLoginAt ? dt(s.user.lastLoginAt) : 'never'}` : '—']]} /></Card>
            <Guardians studentId={s.id} guardians={s.guardians} />
            <Card title="Education">{s.education.length ? <KV cols={1} items={s.education.map((e: any) => [label(e.level), `${e.institution}${e.board ? `, ${e.board}` : ''}${e.year ? ` (${e.year})` : ''}${e.marks ? ` — ${e.marks}` : ''}`])} /> : <p className="text-sm text-slate-500">None recorded</p>}</Card>
          </div>
          <div className="space-y-6">
            {s.balance != null && <Card title="Fees"><p className="text-3xl font-bold">{inr(s.balance)}</p><p className="text-sm text-slate-500">outstanding</p><button className="btn-secondary btn-sm mt-3" onClick={() => setTab('fees')}>Open fee account</button></Card>}
            <Card title="Attendance">{att.percentage != null ? <><p className="text-3xl font-bold">{att.percentage}%</p><Progress value={att.percentage} tone={att.percentage < 75 ? 'rose' : 'green'} /><p className="mt-1 text-sm text-slate-500">{att.present} of {att.total} sessions</p></> : <p className="text-sm text-slate-500">No sessions yet</p>}</Card>
            {s.lead && <Card title="Source"><p className="text-sm">Lead <Link className="link" to={`/staff/leads/${s.lead.id}`}>{s.lead.code}</Link> via {label(s.lead.source)}</p></Card>}
          </div>
        </div>
      )}
      {tab === 'enrollments' && <EnrollmentHistory studentId={s.id} />}
      {tab === 'remarks' && <StudentRemarks studentId={s.id} />}
      {tab === 'fees' && <StudentAccount studentId={s.id} />}
      {tab === 'academics' && (
        <div className="grid gap-6 lg:grid-cols-2">
          <Card title="Attendance">{att.percentage != null ? <div className="space-y-2"><p className="text-4xl font-bold">{att.percentage}%</p><Progress value={att.percentage} tone={att.percentage < 75 ? 'rose' : 'green'} /><p className="text-sm text-slate-500">Present/late in {att.present} of {att.total} sessions</p></div> : <Empty title="No attendance records" />}</Card>
          <Card title="Exam results" bodyClass="p-0">{s.results.length ? <ul className="divide-y divide-slate-100">{s.results.map((r: any) => <li key={r.id} className="flex justify-between px-5 py-3 text-sm"><span>{r.exam.title} <span className="text-slate-400">({label(r.exam.type)})</span>{!r.exam.resultsPublished && <Badge status="DRAFT" className="ml-2">Unpublished</Badge>}</span><span className="font-medium">{r.marks} · {r.grade} <Badge status={r.passed ? 'APPROVED' : 'REJECTED'}>{r.passed ? 'Pass' : 'Fail'}</Badge></span></li>)}</ul> : <Empty title="No results yet" />}</Card>
          {!!s.certificates.length && <Card title="Certificates" bodyClass="p-0"><ul className="divide-y divide-slate-100">{s.certificates.map((c: any) => <li key={c.id} className="flex justify-between px-5 py-3 text-sm"><span>{c.number}</span><Badge status={c.status} /></li>)}</ul></Card>}
        </div>
      )}
      {tab === 'documents' && (
        <Card title="Documents" actions={can('students:manage') && <button className="btn-secondary btn-sm" onClick={() => setModal('doc')}><Upload className="h-4 w-4" /> Upload</button>} bodyClass="p-0">
          {s.documents.length ? <ul className="divide-y divide-slate-100">{s.documents.map((x: any) => (
            <li key={x.id} className="flex flex-col gap-2 px-5 py-3 text-sm sm:flex-row sm:items-center sm:justify-between">
              <div><p className="font-medium">{docTypes.data?.items.find((t) => t.code === x.type)?.label ?? label(x.type)} <Badge status={x.status} className="ml-1" /></p><p className="text-xs text-slate-500">{x.fileName} · {d(x.createdAt)}{x.remarks && ` · ${x.remarks}`}</p></div>
              <div className="flex gap-2">
                <button className="btn-secondary btn-sm" onClick={() => download(`/documents/${x.id}/download`, x.fileName, true)}><Eye className="h-4 w-4" /> View</button>
                {can('documents:verify') && x.status === 'PENDING' && <><button className="btn-success btn-sm" onClick={() => verifyM.mutate({ docId: x.id, status: 'VERIFIED' })}>Verify</button><button className="btn-secondary btn-sm text-rose-600" onClick={() => setRej(x.id)}>Reject</button></>}
              </div>
            </li>))}</ul> : <Empty title="No documents" />}
        </Card>
      )}
      {tab === 'history' && (
        <Card bodyClass="p-0">
          <ol className="divide-y divide-slate-100">{s.history.map((h: any) => <li key={h.id} className="flex gap-3 px-5 py-3 text-sm"><Badge>{label(h.type)}</Badge><span className="flex-1">{h.message}</span><span className="shrink-0 text-xs text-slate-400">{dt(h.createdAt)}</span></li>)}</ol>
        </Card>
      )}
      {tab === 'whatsapp' && <div className="card overflow-hidden"><WaChat name={s.fullName} messagesPath={s.lead?.chatwootConversationId ? `/whatsapp/conversations/${s.lead.chatwootConversationId}/messages` : null} sendPath={`/whatsapp/students/${s.id}/send`} /></div>}

      {modal === 'edit' && <EditStudent s={s} onClose={() => setModal('')} />}
      {del && <DeleteStudent s={s} onClose={() => setDel(false)} />}
      <Modal open={modal === 'status'} onClose={() => setModal('')} title="Change status" size="sm" footer={<button className="btn-primary" disabled={st.reason.length < 3 || statusM.isPending} onClick={() => statusM.mutate(undefined)}>Update</button>}>
        <div className="space-y-3"><Select label="New status" value={st.status} onChange={(e) => setSt({ ...st, status: e.target.value })} options={STATUSES.map((x) => ({ value: x, label: label(x) }))} /><Textarea label="Reason" required value={st.reason} onChange={(e) => setSt({ ...st, reason: e.target.value })} /></div>
      </Modal>
      <Modal open={modal === 'transfer'} onClose={() => setModal('')} title="Batch transfer / course change" size="sm" footer={<button className="btn-primary" disabled={!tr.toBatchId || tr.reason.length < 3 || trM.isPending} onClick={() => trM.mutate(undefined)}>Send for approval</button>}>
        <div className="space-y-3"><Select label="Course" value={trCourse || s.courseId} onChange={(e) => { setTrCourse(e.target.value); setTr({ ...tr, toBatchId: '' }); }} options={(courses.data?.items ?? []).filter((c) => c.isActive).map((c) => ({ value: c.id, label: c.name }))} />
          {(trCourse || s.courseId) !== s.courseId && <p className="rounded-lg bg-amber-50 p-2 text-xs text-amber-800">Course change: the current enrollment is closed as Transferred and a new one is opened after approval. No fee plan is created automatically.</p>}
          <Select label="Move to batch" value={tr.toBatchId} onChange={(e) => setTr({ ...tr, toBatchId: e.target.value })} placeholder="Select" options={(batches.data?.items ?? []).filter((b) => b.id !== s.batchId).map((b) => ({ value: b.id, label: `${b.code} (${b._count.students}/${b.capacity})` }))} /><Textarea label="Reason" required value={tr.reason} onChange={(e) => setTr({ ...tr, reason: e.target.value })} /></div>
      </Modal>
      <Modal open={modal === 'doc'} onClose={() => setModal('')} title="Upload document" size="sm" footer={<button className="btn-primary" disabled={!doc.type || !doc.file || docM.isPending} onClick={() => docM.mutate(undefined)}>Upload</button>}>
        <div className="space-y-3"><Select label="Type" value={doc.type} onChange={(e) => setDoc({ ...doc, type: e.target.value })} placeholder="Select" options={(docTypes.data?.items ?? []).map((t) => ({ value: t.code, label: t.label }))} /><Input label="File (PDF/JPG/PNG, max 5 MB)" type="file" accept="application/pdf,image/*" onChange={(e) => setDoc({ ...doc, file: e.target.files?.[0] ?? null })} /></div>
      </Modal>
      <Confirm open={!!rej} onClose={() => setRej(null)} title="Reject document" tone="danger" confirmLabel="Reject" requireReason busy={verifyM.isPending} onConfirm={(r) => verifyM.mutate({ docId: rej, status: 'REJECTED', remarks: r })} />
    </div>
  );
}
