import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Briefcase, Download, FileText, Plus, Sparkles, Users } from 'lucide-react';
import { api, download } from '@/lib/api';
import { useGet, useMut } from '@/lib/hooks';
import { useAuth } from '@/lib/auth';
import { d, dt, label, toLocalInput } from '@/lib/format';
import { Badge, Card, Empty, Input, Modal, PageHeader, PageLoader, Select, Stat, Tabs, Textarea, cx } from '@/components/ui';

/**
 * Recruitment (client document §5 HR): openings, applicants, interview stages. The rule match and any AI suggestion
 * only help HR read CVs faster — HR moves every applicant, and invites are reviewed before they are sent (§8).
 */
export default function Recruitment() {
  const { can } = useAuth();
  const manage = can('hr:manage');
  const [sp, setSp] = useSearchParams();
  const [tab, setTab] = useState<'applicants' | 'openings'>('applicants');
  const meta = useGet<any>('/recruitment/meta');
  const openings = useGet<any>('/recruitment/openings');
  const applicantId = sp.get('applicant');
  if (!meta.data || !openings.data) return <PageLoader />;
  const m = meta.data;
  const items: any[] = openings.data.items;
  const openJobs = items.filter((o) => o.status === 'OPEN');
  return (
    <div className="space-y-6">
      <PageHeader title="Recruitment" subtitle="Job openings, applicants and interviews. Matches and AI suggestions help you read CVs; you decide every step." />
      <div className="grid gap-4 sm:grid-cols-3">
        <Stat label="Open jobs" value={openJobs.length} hint={`${openJobs.filter((o) => o.published).length} on the careers page`} icon={<Briefcase className="h-5 w-5" />} />
        <Stat label="Applicants in progress" value={items.reduce((s, o) => s + o.open, 0)} icon={<Users className="h-5 w-5" />} tone="sky" />
        <Stat label="AI screening of CVs" value={m.ai.cvScreening ? 'On' : 'Off'} hint={m.ai.cvScreening ? 'Suggestions only; HR decides' : 'Off until the data-privacy review (Super Admin, Settings)'} icon={<Sparkles className="h-5 w-5" />} tone={m.ai.cvScreening ? 'violet' : 'amber'} />
      </div>
      <Tabs tabs={[{ key: 'applicants', label: 'Applicants' }, { key: 'openings', label: 'Openings', count: items.length }]} value={tab} onChange={setTab} />
      {tab === 'applicants' ? <Applicants meta={m} openings={items} manage={manage} onOpen={(id) => setSp({ applicant: id })} /> : <Openings meta={m} items={items} manage={manage} />}
      {applicantId && <ApplicantDetail id={applicantId} meta={m} manage={manage} onClose={() => setSp({})} />}
    </div>
  );
}

const fitTone: Record<string, string> = { STRONG: 'APPROVED', POSSIBLE: 'PENDING', WEAK: 'REJECTED', UNKNOWN: 'DRAFT' };
const stageTone: Record<string, string> = { HIRED: 'APPROVED', REJECTED: 'REJECTED', WITHDRAWN: 'CANCELLED', OFFERED: 'ACTIVE', INTERVIEW: 'PENDING', SHORTLISTED: 'PENDING' };

function Applicants({ meta, openings, manage, onOpen }: { meta: any; openings: any[]; manage: boolean; onOpen: (id: string) => void }) {
  const [f, setF] = useState({ openingId: '', stage: '', open: '1', q: '' });
  const [adding, setAdding] = useState(false);
  const qs = new URLSearchParams(Object.entries(f).filter(([k, v]) => v && !(k === 'open' && f.stage))).toString();
  const { data, isLoading } = useGet<any>(`/recruitment/applicants?${qs}`);
  return (
    <Card title="Applicants" actions={<div className="flex gap-2">
      <button className="btn-secondary btn-sm" onClick={() => download(`/recruitment/export?format=xlsx${f.openingId ? `&openingId=${f.openingId}` : ''}`, 'applicants.xlsx')}><Download className="h-4 w-4" /> Excel</button>
      <button className="btn-secondary btn-sm" onClick={() => download(`/recruitment/export?format=pdf${f.openingId ? `&openingId=${f.openingId}` : ''}`, 'applicants.pdf')}><Download className="h-4 w-4" /> PDF</button>
      {manage && <button className="btn-primary btn-sm" disabled={!openings.length} onClick={() => setAdding(true)}><Plus className="h-4 w-4" /> Add applicant</button>}
    </div>}>
      <div className="mb-4 grid gap-3 sm:grid-cols-4">
        <Select label="Opening" value={f.openingId} onChange={(e) => setF({ ...f, openingId: e.target.value })} placeholder="All openings" options={openings.map((o) => ({ value: o.id, label: o.title }))} />
        <Select label="Stage" value={f.stage} onChange={(e) => setF({ ...f, stage: e.target.value })} placeholder="Any stage" options={meta.stages.map((s: any) => ({ value: s.value, label: s.label }))} />
        <Select label="Show" value={f.open} onChange={(e) => setF({ ...f, open: e.target.value })} options={[{ value: '1', label: 'In progress' }, { value: '', label: 'All, including closed' }]} disabled={!!f.stage} />
        <Input label="Search" placeholder="Name, role or skill" value={f.q} onChange={(e) => setF({ ...f, q: e.target.value })} />
      </div>
      {isLoading || !data ? <PageLoader /> : !data.items.length ? <Empty title="No applicants" hint="Applications from the careers page appear here, or add a referral or walk-in." /> : (
        <div className="overflow-x-auto">
          <table className="table">
            <thead><tr><th>Applicant</th><th>Opening</th><th>Stage</th><th>Rule match</th><th>AI suggestion</th><th>Source</th><th>Applied</th></tr></thead>
            <tbody>
              {data.items.map((a: any) => (
                <tr key={a.id} className="cursor-pointer hover:bg-slate-50" onClick={() => onOpen(a.id)}>
                  <td><div className="font-medium text-brand-700">{a.name}</div><div className="text-xs text-slate-500">{a.currentRole ?? ''}{a.experienceYears != null ? ` · ${a.experienceYears} yrs` : ''}{a.hasCv ? ' · CV' : ''}</div></td>
                  <td>{a.opening.title}</td>
                  <td><Badge status={stageTone[a.stage]}>{label(a.stage)}</Badge></td>
                  <td>{a.rule ? <span className="flex items-center gap-2"><Badge status={fitTone[a.rule.fit]}>{label(a.rule.fit)}</Badge>{a.rule.score != null && <span className="text-xs text-slate-500">{a.rule.score}%</span>}{a.rule.flags > 0 && <span className="text-xs text-amber-700">{a.rule.flags} flag{a.rule.flags > 1 ? 's' : ''}</span>}</span> : '—'}</td>
                  <td>{a.ai ? <Badge status={fitTone[a.ai.fit]}>{label(a.ai.fit)} · {a.ai.score}</Badge> : <span className="text-xs text-slate-400">—</span>}</td>
                  <td className="text-xs">{meta.sources.find((s: any) => s.value === a.source)?.label ?? a.source}</td>
                  <td className="text-xs">{d(a.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {adding && <AddApplicant meta={meta} openings={openings} onClose={() => setAdding(false)} onDone={(id) => { setAdding(false); onOpen(id); }} />}
    </Card>
  );
}

function AddApplicant({ meta, openings, onClose, onDone }: { meta: any; openings: any[]; onClose: () => void; onDone: (id: string) => void }) {
  const [f, setF] = useState({ openingId: openings.find((o) => o.status === 'OPEN')?.id ?? openings[0]?.id ?? '', source: 'REFERRAL', name: '', email: '', phone: '', experienceYears: '', currentRole: '', skills: '', cvText: '' });
  const [cv, setCv] = useState<File | null>(null);
  const save = useMut(() => {
    const fd = new FormData();
    const { experienceYears, ...rest } = f;
    fd.append('data', JSON.stringify({ ...rest, experienceYears: experienceYears === '' ? null : Number(experienceYears) }));
    if (cv) fd.append('cv', cv);
    return api('/recruitment/applicants', { body: fd });
  }, { success: (r: any) => (r.duplicate ? 'Added — note: same phone already applied for this job' : 'Applicant added'), invalidate: ['/recruitment'], onSuccess: (r: any) => onDone(r.id) });
  const set = (k: keyof typeof f) => (e: any) => setF({ ...f, [k]: e.target.value });
  return (
    <Modal open onClose={onClose} title="Add applicant" size="lg" footer={<><button className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={save.isPending || f.name.trim().length < 2 || !(f.email || f.phone)} onClick={() => save.mutate(undefined)}>Add</button></>}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Select label="Opening" value={f.openingId} onChange={set('openingId')} options={openings.map((o) => ({ value: o.id, label: `${o.title} (${label(o.status)})` }))} />
        <Select label="Source" value={f.source} onChange={set('source')} options={meta.sources} />
        <Input label="Name" value={f.name} onChange={set('name')} />
        <Input label="Phone" value={f.phone} onChange={set('phone')} />
        <Input label="E-mail" value={f.email} onChange={set('email')} />
        <Input label="Years of experience" type="number" value={f.experienceYears} onChange={set('experienceYears')} />
        <Input label="Current job title" value={f.currentRole} onChange={set('currentRole')} />
        <label className="block text-sm"><span className="mb-1 block font-medium text-slate-700">CV file</span><input type="file" accept="application/pdf,image/jpeg,image/png,image/webp" onChange={(e) => setCv(e.target.files?.[0] ?? null)} className="block w-full text-sm" /></label>
        <div className="sm:col-span-2"><Textarea label="Skills" rows={2} value={f.skills} onChange={set('skills')} /></div>
        <div className="sm:col-span-2"><Textarea label="CV text (used for matching)" rows={5} value={f.cvText} onChange={set('cvText')} /></div>
      </div>
    </Modal>
  );
}

function Openings({ meta, items, manage }: { meta: any; items: any[]; manage: boolean }) {
  const [edit, setEdit] = useState<any>(null);
  return (
    <Card title="Job openings" actions={manage && <button className="btn-primary btn-sm" onClick={() => setEdit({})}><Plus className="h-4 w-4" /> New opening</button>}>
      {!items.length ? <Empty title="No openings yet" hint="Create an opening, set it to Open and tick 'Show on the careers page' to take applications." /> : (
        <div className="overflow-x-auto">
          <table className="table">
            <thead><tr><th>Opening</th><th>Status</th><th>Careers page</th><th>Applicants</th><th>In progress</th><th>Hired</th><th>Closes</th><th /></tr></thead>
            <tbody>{items.map((o) => (
              <tr key={o.id}>
                <td><div className="font-medium">{o.title}</div><div className="text-xs text-slate-500">{[o.department, o.location, label(o.employmentType)].filter(Boolean).join(' · ')} · {o.vacancies} vacanc{o.vacancies > 1 ? 'ies' : 'y'}</div></td>
                <td><Badge status={o.status === 'OPEN' ? 'ACTIVE' : o.status === 'CLOSED' ? 'CANCELLED' : 'DRAFT'}>{label(o.status)}</Badge></td>
                <td>{o.published ? <Badge status="APPROVED">Shown</Badge> : <span className="text-xs text-slate-400">Hidden</span>}</td>
                <td>{o.total}</td><td>{o.open}</td><td>{o.counts.HIRED ?? 0}</td><td className="text-xs">{o.closesOn ? d(o.closesOn) : '—'}</td>
                <td>{manage && <button className="btn-ghost btn-sm" onClick={() => setEdit(o)}>Edit</button>}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      )}
      {edit && <OpeningEditor meta={meta} o={edit} onClose={() => setEdit(null)} />}
    </Card>
  );
}

const lines = (s: string) => s.split('\n').map((x) => x.trim()).filter(Boolean);

function OpeningEditor({ meta, o, onClose }: { meta: any; o: any; onClose: () => void }) {
  const [f, setF] = useState({
    title: o.title ?? '', department: o.department ?? '', location: o.location ?? '', employmentType: o.employmentType ?? 'FULL_TIME', description: o.description ?? '',
    requirements: (o.requirements ?? []).join('\n'), niceToHave: (o.niceToHave ?? []).join('\n'), minExperienceYears: String(o.minExperienceYears ?? 0), vacancies: String(o.vacancies ?? 1),
    status: o.status ?? 'DRAFT', published: !!o.published, closesOn: o.closesOn ?? '',
  });
  const body = { ...f, requirements: lines(f.requirements), niceToHave: lines(f.niceToHave), minExperienceYears: Number(f.minExperienceYears) || 0, vacancies: Number(f.vacancies) || 1, closesOn: f.closesOn || null, published: f.status === 'OPEN' && f.published, department: f.department || null, location: f.location || null };
  const save = useMut(() => (o.id ? api(`/recruitment/openings/${o.id}`, { method: 'PUT', body }) : api('/recruitment/openings', { body })), { success: 'Opening saved', invalidate: ['/recruitment'], onSuccess: onClose });
  const set = (k: keyof typeof f) => (e: any) => setF({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value });
  return (
    <Modal open onClose={onClose} title={o.id ? `Edit ${o.title}` : 'New opening'} size="xl" footer={<><button className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={save.isPending || f.title.trim().length < 3 || f.description.trim().length < 10} onClick={() => save.mutate(undefined)}>Save</button></>}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Input label="Job title" value={f.title} onChange={set('title')} />
        <Select label="Employment type" value={f.employmentType} onChange={set('employmentType')} options={meta.employmentTypes} />
        <Input label="Department" value={f.department} onChange={set('department')} />
        <Input label="Location" value={f.location} onChange={set('location')} />
        <div className="sm:col-span-2"><Textarea label="Job description" rows={6} value={f.description} onChange={set('description')} /></div>
        <Textarea label="Requirements (one per line)" rows={5} value={f.requirements} onChange={set('requirements')} hint="Used for the rule match, e.g. React, Teaching experience, B.Com" />
        <Textarea label="Nice to have (one per line)" rows={5} value={f.niceToHave} onChange={set('niceToHave')} />
        <Input label="Minimum experience (years)" type="number" value={f.minExperienceYears} onChange={set('minExperienceYears')} />
        <Input label="Vacancies" type="number" value={f.vacancies} onChange={set('vacancies')} />
        <Select label="Status" value={f.status} onChange={set('status')} options={meta.openingStatuses.map((s: string) => ({ value: s, label: label(s) }))} />
        <Input label="Apply by (optional)" type="date" value={f.closesOn} onChange={set('closesOn')} />
        <label className="flex items-center gap-2 text-sm sm:col-span-2"><input type="checkbox" checked={f.published} disabled={f.status !== 'OPEN'} onChange={set('published')} /> Show on the careers page{!meta.careersPageEnabled && ' (the careers page is switched off in Settings)'}</label>
      </div>
    </Modal>
  );
}

function ApplicantDetail({ id, meta, manage, onClose }: { id: string; meta: any; manage: boolean; onClose: () => void }) {
  const { can } = useAuth();
  const [account, setAccount] = useState(false);
  const { data: a, isLoading } = useGet<any>(`/recruitment/applicants/${id}`);
  const [stage, setStage] = useState('');
  const [note, setNote] = useState('');
  const [scheduling, setScheduling] = useState(false);
  const [editing, setEditing] = useState(false);
  const move = useMut(() => api(`/recruitment/applicants/${id}/stage`, { body: { stage, note: note || undefined } }), { success: 'Stage updated', invalidate: ['/recruitment'], onSuccess: () => { setStage(''); setNote(''); } });
  const screen = useMut((ai: boolean) => api(`/recruitment/applicants/${id}/screen`, { body: { ai } }), { success: 'Screening updated', invalidate: ['/recruitment'] });
  useEffect(() => { setStage(''); setNote(''); }, [id]);
  if (isLoading || !a) return <Modal open onClose={onClose} title="Applicant" size="xl"><PageLoader /></Modal>;
  const rule = a.screening?.rule, ai = a.screening?.ai;
  const closed = ['HIRED', 'REJECTED', 'WITHDRAWN'].includes(a.stage);
  return (
    <Modal open onClose={onClose} title={<span className="flex items-center gap-2">{a.name} <Badge status={stageTone[a.stage]}>{a.stageLabel}</Badge></span>} size="xl">
      <div className="space-y-5">
        <div className="grid gap-x-6 gap-y-1 text-sm sm:grid-cols-2">
          <p><span className="text-slate-500">Opening:</span> {a.opening.title}</p>
          <p><span className="text-slate-500">Source:</span> {meta.sources.find((s: any) => s.value === a.source)?.label ?? a.source}{a.consentAt ? ' · consent given' : ''}</p>
          <p><span className="text-slate-500">Phone:</span> {a.phone ?? '—'}</p>
          <p><span className="text-slate-500">E-mail:</span> {a.email ?? '—'}</p>
          <p><span className="text-slate-500">Experience:</span> {a.experienceYears != null ? `${a.experienceYears} years` : '—'}{a.currentRole ? ` · ${a.currentRole}` : ''}</p>
          <p><span className="text-slate-500">Applied:</span> {dt(a.createdAt)}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {a.hasCv && <button className="btn-secondary btn-sm" onClick={() => download(`/recruitment/applicants/${id}/cv`, a.cvFileName ?? 'cv.pdf', true)}><FileText className="h-4 w-4" /> Open CV</button>}
          {manage && <button className="btn-secondary btn-sm" onClick={() => setEditing(true)}>Edit details / CV text</button>}
        </div>
        {a.skills && <p className="text-sm"><span className="text-slate-500">Skills:</span> {a.skills}</p>}
        {a.coverNote && <p className="whitespace-pre-line rounded bg-slate-50 p-3 text-sm">{a.coverNote}</p>}

        <section className="rounded-lg border border-slate-200 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-semibold">Screening <span className="text-xs font-normal text-slate-500">— suggestions to help you read the CV; you decide</span></h3>
            {manage && <div className="flex gap-2">
              <button className="btn-secondary btn-sm" disabled={screen.isPending} onClick={() => screen.mutate(false)}>Re-check match</button>
              {meta.ai.cvScreening && <button className="btn-secondary btn-sm" disabled={screen.isPending} onClick={() => screen.mutate(true)}><Sparkles className="h-4 w-4" /> AI suggestion</button>}
            </div>}
          </div>
          {rule ? (
            <div className="mt-3 space-y-2 text-sm">
              <p className="flex items-center gap-2"><span className="text-slate-500">Rule match:</span><Badge status={fitTone[rule.fit]}>{label(rule.fit)}</Badge>{rule.score != null && <span>{rule.score}%</span>}</p>
              {rule.required?.length > 0 && <div className="flex flex-wrap gap-1">{rule.required.map((r: any) => <span key={r.requirement} className={cx('chip ring-1 ring-inset', r.match === 'YES' ? 'bg-emerald-50 text-emerald-700 ring-emerald-200' : r.match === 'PARTIAL' ? 'bg-amber-50 text-amber-700 ring-amber-200' : 'bg-rose-50 text-rose-700 ring-rose-200')}>{r.requirement}</span>)}</div>}
              {rule.reasons?.map((r: string) => <p key={r} className="text-slate-700">• {r}</p>)}
              {rule.flags?.map((r: string) => <p key={r} className="text-amber-700">⚑ {r}</p>)}
            </div>
          ) : <p className="mt-2 text-sm text-slate-500">Not checked yet.</p>}
          {ai && (
            <div className="mt-4 rounded bg-fuchsia-50 p-3 text-sm">
              <p className="flex items-center gap-2 font-medium"><Sparkles className="h-4 w-4" /> AI suggestion: <Badge status={fitTone[ai.fit]}>{label(ai.fit)}</Badge> {ai.score}/100 <span className="text-xs font-normal text-slate-500">{dt(ai.at)}</span></p>
              <p className="mt-1">{ai.summary}</p>
              {ai.strengths?.length > 0 && <p className="mt-1"><span className="font-medium">Strengths:</span> {ai.strengths.join('; ')}</p>}
              {ai.gaps?.length > 0 && <p><span className="font-medium">Gaps:</span> {ai.gaps.join('; ')}</p>}
              {ai.questions?.length > 0 && <div className="mt-1"><span className="font-medium">Questions to ask:</span><ul className="list-disc pl-5">{ai.questions.map((q: string) => <li key={q}>{q}</li>)}</ul></div>}
            </div>
          )}
          {!meta.ai.cvScreening && <p className="mt-3 text-xs text-slate-500">AI screening is off until the data-privacy review is completed (Super Administrator, Settings → Recruitment).</p>}
        </section>

        {a.stage === 'HIRED' && (
          <section className="rounded-lg border border-emerald-200 bg-emerald-50 p-4 text-sm">
            {a.hiredUserId ? <p>Staff account created. Find it in Users &amp; roles; the HR record is in Staff, leave &amp; payroll.</p> : can('users:manage')
              ? <div className="flex flex-wrap items-center justify-between gap-2"><p>Hired. Create the staff account: they get an activation link to set their password, and an HR record is started.</p><button className="btn-primary btn-sm" onClick={() => setAccount(true)}>Create staff account</button></div>
              : <p>Hired. An Admin creates the staff account from this page (Users &amp; roles permission).</p>}
          </section>
        )}

        {manage && !closed && (
          <section className="rounded-lg border border-slate-200 p-4">
            <h3 className="font-semibold">Move to a stage</h3>
            <div className="mt-2 grid gap-3 sm:grid-cols-[200px_1fr_auto] sm:items-end">
              <Select label="Stage" value={stage} onChange={(e) => setStage(e.target.value)} placeholder="Choose…" options={meta.stages.filter((s: any) => s.value !== a.stage).map((s: any) => ({ value: s.value, label: s.label }))} />
              <Input label={stage === 'REJECTED' || stage === 'WITHDRAWN' ? 'Reason (required)' : 'Note (optional)'} value={note} onChange={(e) => setNote(e.target.value)} />
              <button className="btn-primary" disabled={!stage || move.isPending || ((stage === 'REJECTED' || stage === 'WITHDRAWN') && !note.trim())} onClick={() => move.mutate(undefined)}>Save</button>
            </div>
            <p className="mt-2 text-xs text-slate-500">Every move is kept with your name and cannot be edited.</p>
          </section>
        )}

        <section>
          <div className="flex items-center justify-between"><h3 className="font-semibold">Interviews</h3>{manage && !closed && <button className="btn-secondary btn-sm" onClick={() => setScheduling(true)}><Plus className="h-4 w-4" /> Schedule</button>}</div>
          {!a.interviews.length ? <p className="mt-2 text-sm text-slate-500">No interviews yet.</p> : <div className="mt-2 space-y-3">{a.interviews.map((iv: any) => <Interview key={iv.id} iv={iv} a={a} meta={meta} manage={manage} />)}</div>}
        </section>

        <section>
          <h3 className="font-semibold">History</h3>
          <ul className="mt-2 space-y-1 text-sm">{a.stageChanges.map((s: any) => <li key={s.id} className="text-slate-700">{dt(s.createdAt)} — {s.fromStage ? `${label(s.fromStage)} → ` : ''}<span className="font-medium">{label(s.toStage)}</span>{s.byId ? ` by ${a.users[s.byId] ?? 'staff'}` : ' (careers page)'}{s.note ? ` · ${s.note}` : ''}</li>)}</ul>
        </section>
      </div>
      {scheduling && <ScheduleInterview a={a} meta={meta} onClose={() => setScheduling(false)} />}
      {editing && <EditApplicant a={a} onClose={() => setEditing(false)} />}
      {account && <CreateAccount a={a} onClose={() => setAccount(false)} />}
    </Modal>
  );
}

function CreateAccount({ a, onClose }: { a: any; onClose: () => void }) {
  const roles = useGet<any>('/admin/roles');
  const depts = useGet<any>('/admin/departments');
  const suggested = a.name.toLowerCase().split(' ').filter(Boolean).slice(0, 2).join('.').split('').filter((c: string) => /[a-z0-9.]/.test(c)).join('');
  const [f, setF] = useState({ username: suggested, email: a.email ?? '', role: 'faculty', departmentId: '', joiningDate: '' });
  const save = useMut(() => api(`/recruitment/applicants/${a.id}/create-account`, { body: { username: f.username, email: f.email || undefined, roles: [f.role], departmentId: f.departmentId || null, joiningDate: f.joiningDate || null } }), {
    success: (r: any) => (r.pendingRoles?.length ? 'Account created; the privileged role waits for approval' : 'Account created; activation link sent'), invalidate: ['/recruitment'], onSuccess: onClose,
  });
  const roleList: any[] = (roles.data?.items ?? roles.data ?? []).filter((r: any) => !['student', 'parent'].includes(r.key));
  const deptList: any[] = depts.data?.items ?? depts.data ?? [];
  return (
    <Modal open onClose={onClose} title={`Create staff account — ${a.name}`} size="lg" footer={<><button className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={save.isPending || f.username.length < 3 || !f.email} onClick={() => save.mutate(undefined)}>Create account</button></>}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Input label="Username" value={f.username} onChange={(e) => setF({ ...f, username: e.target.value.toLowerCase() })} />
        <Input label="E-mail (activation link)" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} />
        <Select label="Role" value={f.role} onChange={(e) => setF({ ...f, role: e.target.value })} options={roleList.map((r: any) => ({ value: r.key, label: r.name ?? r.key }))} />
        <Select label="Department" value={f.departmentId} onChange={(e) => setF({ ...f, departmentId: e.target.value })} placeholder="—" options={deptList.map((d: any) => ({ value: d.id, label: d.name }))} />
        <Input label="Joining date" type="date" value={f.joiningDate} onChange={(e) => setF({ ...f, joiningDate: e.target.value })} />
      </div>
      <p className="mt-3 text-xs text-slate-500">Name, phone and job title come from the application. No password is created; privileged roles need approval, as in Users &amp; roles.</p>
    </Modal>
  );
}

function EditApplicant({ a, onClose }: { a: any; onClose: () => void }) {
  const [f, setF] = useState({ name: a.name, email: a.email ?? '', phone: a.phone ?? '', experienceYears: a.experienceYears ?? '', currentRole: a.currentRole ?? '', skills: a.skills ?? '', cvText: a.cvText ?? '', notes: a.notes ?? '' });
  const save = useMut(() => api(`/recruitment/applicants/${a.id}`, { method: 'PUT', body: { ...f, experienceYears: f.experienceYears === '' ? null : Number(f.experienceYears), notes: f.notes || null } }), { success: 'Saved; match re-checked', invalidate: ['/recruitment'], onSuccess: onClose });
  const set = (k: keyof typeof f) => (e: any) => setF({ ...f, [k]: e.target.value });
  return (
    <Modal open onClose={onClose} title={`Edit ${a.name}`} size="lg" footer={<><button className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={save.isPending} onClick={() => save.mutate(undefined)}>Save</button></>}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Input label="Name" value={f.name} onChange={set('name')} /><Input label="Phone" value={f.phone} onChange={set('phone')} />
        <Input label="E-mail" value={f.email} onChange={set('email')} /><Input label="Years of experience" type="number" value={f.experienceYears} onChange={set('experienceYears')} />
        <div className="sm:col-span-2"><Input label="Current job title" value={f.currentRole} onChange={set('currentRole')} /></div>
        <div className="sm:col-span-2"><Textarea label="Skills" rows={2} value={f.skills} onChange={set('skills')} /></div>
        <div className="sm:col-span-2"><Textarea label="CV text (copy it from the CV file so it can be matched)" rows={8} value={f.cvText} onChange={set('cvText')} /></div>
        <div className="sm:col-span-2"><Textarea label="HR notes" rows={3} value={f.notes} onChange={set('notes')} /></div>
      </div>
    </Modal>
  );
}

function ScheduleInterview({ a, meta, onClose }: { a: any; meta: any; onClose: () => void }) {
  const tomorrow = new Date(Date.now() + 86400000); tomorrow.setHours(10, 30, 0, 0);
  const [f, setF] = useState({ scheduledAt: toLocalInput(tomorrow), durationMin: '30', mode: 'IN_PERSON', location: '', interviewers: [] as string[] });
  const save = useMut(() => api(`/recruitment/applicants/${a.id}/interviews`, { body: { ...f, scheduledAt: new Date(f.scheduledAt).toISOString(), durationMin: Number(f.durationMin) || 30, location: f.location || null } }), { success: 'Interview scheduled', invalidate: ['/recruitment'], onSuccess: onClose });
  return (
    <Modal open onClose={onClose} title={`Schedule an interview — ${a.name}`} size="lg" footer={<><button className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={save.isPending || !f.scheduledAt} onClick={() => save.mutate(undefined)}>Schedule</button></>}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Input label="Date and time" type="datetime-local" value={f.scheduledAt} onChange={(e) => setF({ ...f, scheduledAt: e.target.value })} />
        <Input label="Duration (minutes)" type="number" value={f.durationMin} onChange={(e) => setF({ ...f, durationMin: e.target.value })} />
        <Select label="Mode" value={f.mode} onChange={(e) => setF({ ...f, mode: e.target.value })} options={meta.modes} />
        <Input label={f.mode === 'VIDEO' ? 'Meeting link' : f.mode === 'PHONE' ? 'Notes (optional)' : 'Place'} value={f.location} onChange={(e) => setF({ ...f, location: e.target.value })} />
        <div className="sm:col-span-2"><label className="mb-1 block text-sm font-medium text-slate-700">Interviewers</label><div className="flex max-h-40 flex-wrap gap-2 overflow-y-auto rounded border border-slate-200 p-2">{meta.interviewers.map((u: any) => <label key={u.id} className="flex items-center gap-1 text-sm"><input type="checkbox" checked={f.interviewers.includes(u.id)} onChange={(e) => setF({ ...f, interviewers: e.target.checked ? [...f.interviewers, u.id].slice(0, 10) : f.interviewers.filter((x) => x !== u.id) })} />{u.name}</label>)}</div></div>
      </div>
      <p className="mt-3 text-xs text-slate-500">Scheduling moves the applicant to Interview (with your name in the history). Interviewers get a notification. Draft and send the invite next.</p>
    </Modal>
  );
}

function Interview({ iv, a, meta, manage }: { iv: any; a: any; meta: any; manage: boolean }) {
  const [draft, setDraft] = useState<{ subject: string; body: string; source: string } | null>(iv.inviteSubject && !iv.inviteSentAt ? { subject: iv.inviteSubject, body: iv.inviteBody, source: iv.inviteSource } : null);
  const [reviewed, setReviewed] = useState(false);
  const [fb, setFb] = useState({ status: iv.status, feedback: iv.feedback ?? '', rating: iv.rating ? String(iv.rating) : '', recommendation: iv.recommendation ?? '' });
  const make = useMut((ai: boolean) => api(`/recruitment/interviews/${iv.id}/invite-draft`, { body: { ai } }), { onSuccess: (r: any) => { setDraft(r); setReviewed(false); } });
  const send = useMut((channel: 'EMAIL' | 'MANUAL') => api(`/recruitment/interviews/${iv.id}/invite-send`, { body: { subject: draft!.subject, body: draft!.body, channel, reviewed } }), { success: (r: any) => (r.channel === 'EMAIL' ? 'Invite e-mailed' : 'Recorded as sent'), invalidate: ['/recruitment'], onSuccess: () => setDraft(null) });
  const saveFb = useMut(() => api(`/recruitment/interviews/${iv.id}`, { method: 'PUT', body: { status: fb.status, feedback: fb.feedback || null, rating: fb.rating ? Number(fb.rating) : null, recommendation: fb.recommendation || null } }), { success: 'Interview updated', invalidate: ['/recruitment'] });
  return (
    <div className="rounded-lg border border-slate-200 p-3 text-sm">
      <p className="flex flex-wrap items-center gap-2"><span className="font-medium">Round {iv.round}</span> · {dt(iv.scheduledAt)} · {iv.durationMin} min · {meta.modes.find((m: any) => m.value === iv.mode)?.label}{iv.location ? ` · ${iv.location}` : ''} <Badge status={iv.status === 'DONE' ? 'APPROVED' : iv.status === 'SCHEDULED' ? 'PENDING' : 'CANCELLED'}>{label(iv.status)}</Badge></p>
      {(iv.interviewers ?? []).length > 0 && <p className="text-xs text-slate-500">Interviewers: {iv.interviewers.map((u: string) => a.users[u] ?? meta.interviewers.find((x: any) => x.id === u)?.name ?? '—').join(', ')}</p>}
      {iv.inviteSentAt ? <p className="mt-1 text-xs text-emerald-700">Invite {iv.inviteChannel === 'EMAIL' ? 'e-mailed' : 'sent (recorded)'} {dt(iv.inviteSentAt)} by {a.users[iv.inviteSentById] ?? 'staff'}{iv.inviteSource === 'AI' ? ' · AI-worded, reviewed' : ''}</p> : manage && iv.status === 'SCHEDULED' && (
        <div className="mt-2 space-y-2">
          <div className="flex flex-wrap gap-2">
            <button className="btn-secondary btn-sm" disabled={make.isPending} onClick={() => make.mutate(false)}>Draft invite</button>
            {meta.ai.invites && <button className="btn-secondary btn-sm" disabled={make.isPending} onClick={() => make.mutate(true)}><Sparkles className="h-4 w-4" /> AI wording</button>}
          </div>
          {draft && (
            <div className="space-y-2 rounded bg-slate-50 p-3">
              <p className="text-xs text-slate-500">{draft.source === 'AI' ? 'Worded by AI from the job, date and place only — read and edit before sending.' : 'Template — read and edit before sending.'}</p>
              <Input label="Subject" value={draft.subject} onChange={(e) => { setDraft({ ...draft, subject: e.target.value }); setReviewed(false); }} />
              <Textarea label="Message" rows={10} value={draft.body} onChange={(e) => { setDraft({ ...draft, body: e.target.value }); setReviewed(false); }} />
              <label className="flex items-center gap-2"><input type="checkbox" checked={reviewed} onChange={(e) => setReviewed(e.target.checked)} /> I have read this invite and it is correct</label>
              <div className="flex flex-wrap gap-2">
                <button className="btn-primary btn-sm" disabled={!reviewed || send.isPending || !a.email || !meta.emailReady} onClick={() => send.mutate('EMAIL')} title={!a.email ? 'No e-mail address' : !meta.emailReady ? 'E-mail sending is not set up' : ''}>Send by e-mail{a.email ? ` to ${a.email}` : ''}</button>
                <button className="btn-secondary btn-sm" disabled={!reviewed || send.isPending} onClick={() => send.mutate('MANUAL')}>I sent it myself (WhatsApp/phone) — record it</button>
              </div>
            </div>
          )}
        </div>
      )}
      {manage && (
        <div className="mt-3 grid gap-2 sm:grid-cols-4 sm:items-end">
          <Select label="Status" value={fb.status} onChange={(e) => setFb({ ...fb, status: e.target.value })} options={meta.interviewStatuses.map((s: string) => ({ value: s, label: label(s) }))} />
          <Select label="Rating" value={fb.rating} onChange={(e) => setFb({ ...fb, rating: e.target.value })} placeholder="—" options={['1', '2', '3', '4', '5'].map((v) => ({ value: v, label: `${v} / 5` }))} />
          <Select label="Recommendation" value={fb.recommendation} onChange={(e) => setFb({ ...fb, recommendation: e.target.value })} placeholder="—" options={meta.recommendations.map((s: string) => ({ value: s, label: label(s) }))} />
          <button className="btn-secondary btn-sm" disabled={saveFb.isPending} onClick={() => saveFb.mutate(undefined)}>Save feedback</button>
          <div className="sm:col-span-4"><Textarea label="Feedback" rows={2} value={fb.feedback} onChange={(e) => setFb({ ...fb, feedback: e.target.value })} /></div>
        </div>
      )}
      {!manage && iv.feedback && <p className="mt-2 whitespace-pre-line">{iv.feedback}</p>}
    </div>
  );
}
