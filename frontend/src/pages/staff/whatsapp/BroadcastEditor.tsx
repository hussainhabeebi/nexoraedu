/** Broadcast composer: Audience → Message → Schedule & review, with a live WhatsApp phone preview. */
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { ArrowLeft, ArrowRight, CalendarClock, Check, FileSpreadsheet, FlaskConical, GraduationCap, Image as ImageIcon, Info, Rocket, Save, Send, Type, UserPlus, Users } from 'lucide-react';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { parseCsv } from '@/lib/csv';
import { useBatches, useCourses, useGet, useMasters, useMut, useStaff } from '@/lib/hooks';
import { num, toLocalInput } from '@/lib/format';
import { Badge, cx, Input, Modal, PageHeader, PageLoader, Select, Spinner, Textarea, useDebounced } from '@/components/ui';
import { fillPreview, fmtMinutes, MediaField, PhonePreview, SAMPLE_VARS, sendMinutes, useHourlyLimit } from '@/components/wa/WaKit';

const LEAD_STATUSES = ['NEW', 'CONTACTED', 'INTERESTED', 'COUNSELLED', 'APPLICATION', 'ADMITTED', 'NOT_INTERESTED', 'LOST'];
const STUDENT_STATUSES = ['ADMITTED', 'ACTIVE', 'ON_HOLD', 'COMPLETED', 'WITHDRAWN'];

interface Form {
  name: string;
  description: string;
  audience: { leads?: any; students?: any; manual?: { phone: string; name?: string; vars?: Record<string, string> }[] };
  messageType: 'TEMPLATE' | 'TEXT';
  content: string;
  templateName: string;
  templateLanguage: string;
  templateCategory: string;
  templateParams: string[];
  headerParam: string;
  buttonParams: Record<string, string>;
  mediaType: string | null;
  mediaUrl: string;
  ratePerMinute: number;
}
const EMPTY: Form = {
  name: '', description: '', audience: {}, messageType: 'TEMPLATE', content: '', templateName: '', templateLanguage: 'en', templateCategory: 'MARKETING', templateParams: [], headerParam: '', buttonParams: {}, mediaType: null, mediaUrl: '', ratePerMinute: 30,
};

function Chips({ options, value, onChange }: { options: { value: string; label: string }[]; value: string[]; onChange: (v: string[]) => void }) {
  return (
    <div className="flex flex-wrap gap-1.5">
      {options.map((o) => {
        const on = value.includes(o.value);
        return (
          <button type="button" key={o.value} onClick={() => onChange(on ? value.filter((x) => x !== o.value) : [...value, o.value])} className={cx('chip ring-1 ring-inset transition', on ? 'bg-brand-600 text-white ring-brand-600' : 'bg-white text-slate-600 ring-slate-200 hover:bg-slate-50')}>
            {on && <Check className="h-3 w-3" />}{o.label}
          </button>
        );
      })}
    </div>
  );
}
const label = (s: string) => s.replace(/_/g, ' ').toLowerCase().replace(/^\w/, (c) => c.toUpperCase());

function SourceCard({ icon, title, hint, on, onToggle, children }: { icon: ReactNode; title: string; hint: string; on: boolean; onToggle: () => void; children: ReactNode }) {
  return (
    <div className={cx('rounded-xl border transition', on ? 'border-brand-300 bg-white shadow-card' : 'border-slate-200 bg-slate-50/60')}>
      <button type="button" className="flex w-full items-center gap-3 p-4 text-left" onClick={onToggle} aria-expanded={on}>
        <div className={cx('rounded-lg p-2', on ? 'bg-brand-50 text-brand-700' : 'bg-white text-slate-400')}>{icon}</div>
        <div className="flex-1"><p className="font-semibold">{title}</p><p className="text-xs text-slate-500">{hint}</p></div>
        <span className={cx('relative h-6 w-11 rounded-full transition', on ? 'bg-brand-600' : 'bg-slate-300')}><span className={cx('absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all', on ? 'left-[22px]' : 'left-0.5')} /></span>
      </button>
      {on && <div className="space-y-4 border-t border-slate-100 p-4">{children}</div>}
    </div>
  );
}

export default function BroadcastEditor() {
  const { id } = useParams();
  const [sp] = useSearchParams();
  const nav = useNavigate();
  const { can, user } = useAuth();
  const hourly = useHourlyLimit();
  const direct = useGet<any>('/whatsapp/meta/status').data?.provider === 'META';
  const existing = useGet<any>(id ? `/whatsapp/broadcasts/${id}` : null);
  const templates = useGet<{ items: any[] }>('/whatsapp/templates');
  const library = useGet<{ items: any[] }>(sp.get('library') ? '/whatsapp/templates/library' : null);
  const vars = useGet<{ items: { key: string; label: string }[] }>('/whatsapp/broadcasts/variables');
  const courses = useCourses();
  const sources = useMasters('lead_source');
  const counselors = useStaff('counselor');
  const [f, setF] = useState<Form>(EMPTY);
  const [step, setStep] = useState(0);
  const [loaded, setLoaded] = useState(!id && !sp.get('library'));
  const [csvCols, setCsvCols] = useState<string[]>([]);
  const [paste, setPaste] = useState('');
  const [schedule, setSchedule] = useState<{ mode: 'now' | 'later'; at: string }>({ mode: 'now', at: toLocalInput(new Date(Date.now() + 3600_000)) });
  const [confirm, setConfirm] = useState(false);
  const [testPhone, setTestPhone] = useState('');
  const batches = useBatches(f.audience.students?.courseIds?.length === 1 ? f.audience.students.courseIds[0] : undefined);

  // Load an existing draft, or prefill from the education library.
  useEffect(() => {
    if (id && existing.data && !loaded) {
      const b = existing.data;
      if (b.status !== 'DRAFT') return nav(`/staff/whatsapp/broadcasts/${id}`, { replace: true });
      setF({ ...EMPTY, ...b, description: b.description ?? '', templateName: b.templateName ?? '', templateLanguage: b.templateLanguage ?? 'en', templateCategory: b.templateCategory ?? 'MARKETING', templateParams: b.templateParams ?? [], headerParam: b.headerParam ?? '', buttonParams: b.buttonParams ?? {}, mediaUrl: b.mediaUrl ?? '', audience: b.audience ?? {} });
      if (b.audience?.manual?.length) setCsvCols([...new Set<string>(b.audience.manual.flatMap((m: any) => Object.keys(m.vars ?? {})))]);
      setLoaded(true);
    }
  }, [id, existing.data, loaded, nav]);
  useEffect(() => {
    const key = sp.get('library');
    if (!key || loaded || !library.data || !templates.data) return;
    const t = library.data.items.find((x) => x.key === key);
    if (t) {
      const approved = templates.data.items.find((x) => x.name === t.name);
      const media = ['IMAGE', 'VIDEO', 'DOCUMENT'].includes(t.headerType) ? t.headerType : null;
      if (sp.get('mode') === 'TEMPLATE' && approved)
        setF({ ...EMPTY, name: t.title, messageType: 'TEMPLATE', templateName: approved.name, templateLanguage: approved.language, templateCategory: approved.category, content: approved.body, templateParams: t.params, mediaType: media, mediaUrl: approved.headerMediaUrl ?? '' });
      else
        setF({ ...EMPTY, name: t.title, messageType: 'TEXT', content: fillPreview(t.body, t.params) + (t.footer ? `\n\n${t.footer}` : ''), mediaType: media === 'VIDEO' ? null : media });
    }
    setLoaded(true);
  }, [sp, loaded, library.data, templates.data]);

  const tpl = useMemo(() => templates.data?.items.find((t) => t.name === f.templateName && t.language === f.templateLanguage), [templates.data, f.templateName, f.templateLanguage]);
  const headerVar = tpl?.headerType === 'TEXT' && /\{\{/.test(tpl.header ?? '');
  // Buttons that need a value: links that end in a variable, and coupon codes.
  const dynButtons: { i: number; b: any }[] = (tpl?.buttons ?? []).map((b: any, i: number) => ({ i, b })).filter(({ b }: any) => b.type === 'COPY_CODE' || (b.type === 'URL' && /\{\{/.test(b.url ?? '')));
  const extrasMissing = f.messageType === 'TEMPLATE' && direct && ((headerVar && !f.headerParam.trim()) || dynButtons.some(({ i }) => !f.buttonParams[i]?.trim()));
  const aud = f.audience;
  const set = (p: Partial<Form>) => setF((x) => ({ ...x, ...p }));
  const setAud = (k: keyof Form['audience'], v: any) => setF((x) => ({ ...x, audience: { ...x.audience, [k]: v } }));

  // Live audience estimate
  const dAud = useDebounced(JSON.stringify({ audience: aud, templateParams: f.messageType === 'TEMPLATE' ? f.templateParams : [] }), 500);
  const hasAud = !!(aud.leads || aud.students || aud.manual?.length);
  const [est, setEst] = useState<any>(null);
  const [estLoading, setEstLoading] = useState(false);
  useEffect(() => {
    if (!hasAud) return setEst(null);
    let off = false;
    setEstLoading(true);
    api('/whatsapp/broadcasts/preview', { body: JSON.parse(dAud) })
      .then((r) => !off && setEst(r))
      .catch((e) => !off && setEst({ error: e.message }))
      .finally(() => !off && setEstLoading(false));
    return () => { off = true; };
  }, [dAud, hasAud]);

  const sampleVars = useMemo(() => ({ ...SAMPLE_VARS, ...(est?.sample?.[0]?.vars ?? {}) }), [est]);
  const previewMsg = useMemo(() => {
    if (f.messageType === 'TEMPLATE' && tpl)
      return { headerType: f.mediaType ?? tpl.headerType, header: tpl.header && fillPreview(tpl.header, [f.headerParam], sampleVars), mediaUrl: f.mediaUrl || tpl.headerMediaUrl, body: fillPreview(tpl.body, f.templateParams, sampleVars), footer: tpl.footer, buttons: tpl.buttons };
    return { headerType: f.mediaType ?? 'NONE', mediaUrl: f.mediaUrl, body: fillPreview(f.content || 'Your message appears here…', [], sampleVars) };
  }, [f, tpl, sampleVars]);

  const payload = () => ({
    ...f,
    content: f.messageType === 'TEMPLATE' ? tpl?.body ?? f.content : f.content,
    templateName: f.messageType === 'TEMPLATE' ? f.templateName : null,
    templateParams: f.messageType === 'TEMPLATE' ? f.templateParams : [],
    headerParam: f.messageType === 'TEMPLATE' && headerVar ? f.headerParam : null,
    buttonParams: f.messageType === 'TEMPLATE' ? Object.fromEntries(dynButtons.map((b) => [b.i, f.buttonParams[b.i] ?? ''])) : {},
    mediaType: f.mediaUrl ? f.mediaType ?? 'IMAGE' : null,
    mediaUrl: f.mediaUrl || null,
  });
  const save = useMut(async () => (id ? api(`/whatsapp/broadcasts/${id}`, { method: 'PUT', body: payload() }) : api('/whatsapp/broadcasts', { body: payload() })), {
    invalidate: ['/whatsapp/broadcasts'],
  });
  const saveDraft = async () => {
    const b = await save.mutateAsync(undefined);
    toast.success('Draft saved');
    if (!id) nav(`/staff/whatsapp/broadcasts/${b.id}/edit`, { replace: true });
    return b;
  };
  const testSend = useMut(async () => {
    const b = await save.mutateAsync(undefined);
    if (!id) nav(`/staff/whatsapp/broadcasts/${b.id}/edit`, { replace: true });
    return api(`/whatsapp/broadcasts/${b.id}/test`, { body: { phone: testPhone } });
  }, { success: 'Test message sent — check WhatsApp' });
  const launch = useMut(async () => {
    const b = await save.mutateAsync(undefined);
    return { b, r: await api(`/whatsapp/broadcasts/${b.id}/launch`, { body: { scheduledAt: schedule.mode === 'later' ? new Date(schedule.at).toISOString() : null } }) };
  }, {
    invalidate: ['/whatsapp/broadcasts'],
    success: ({ r }: any) => (r.status === 'SCHEDULED' ? `Scheduled for ${num(r.recipients)} recipients` : `Sending to ${num(r.recipients)} recipients`),
    onSuccess: ({ b }: any) => nav(`/staff/whatsapp/broadcasts/${b.id}`),
  });

  if (!can('whatsapp:broadcast')) return <PageLoader />;
  if ((id && existing.isLoading) || !loaded) return <PageLoader />;

  // Validation per step
  const missingParams = f.messageType === 'TEMPLATE' && tpl ? Array.from({ length: tpl.paramCount }, (_, i) => i).filter((i) => !f.templateParams[i]?.trim()) : [];
  const needsMedia = f.messageType === 'TEMPLATE' && tpl && ['IMAGE', 'VIDEO', 'DOCUMENT'].includes(tpl.headerType) && !f.mediaUrl && !tpl.headerMediaUrl;
  const errs = [
    !hasAud || !est?.total ? 'Choose an audience with at least one reachable recipient.' : null,
    f.messageType === 'TEMPLATE' && !tpl ? 'Choose an approved template.' : null,
    missingParams.length ? `Fill template variable ${missingParams.map((i) => `{{${i + 1}}}`).join(', ')}.` : null,
    needsMedia ? `This template needs a ${tpl.headerType.toLowerCase()} header.` : null,
    extrasMissing ? 'Fill the values for the template header and buttons.' : null,
    f.messageType === 'TEXT' && !f.content.trim() ? 'Write the message.' : null,
    f.name.trim().length < 3 ? 'Give the broadcast a name (3+ characters).' : null,
  ].filter(Boolean) as string[];
  const stepOk = [!!est?.total, f.messageType === 'TEMPLATE' ? !!tpl && !missingParams.length && !needsMedia && !extrasMissing : !!f.content.trim(), errs.length === 0];

  const VarChips = ({ onPick }: { onPick: (v: string) => void }) => (
    <div className="flex flex-wrap gap-1">
      {(vars.data?.items ?? []).concat(csvCols.map((c) => ({ key: c, label: `${c} (CSV)` }))).map((v) => (
        <button type="button" key={v.key} className="chip bg-slate-100 font-mono text-[11px] text-slate-700 hover:bg-brand-50 hover:text-brand-700" onClick={() => onPick(`{{${v.key}}}`)} title={v.label}>{`{{${v.key}}}`}</button>
      ))}
    </div>
  );

  const loadCsv = async (file: File) => {
    const rows = parseCsv(await file.text());
    if (!rows.length) return toast.error('The file has no rows.');
    const cols = Object.keys(rows[0]);
    const phoneCol = cols.find((c) => /phone|mobile|whatsapp|number|contact/.test(c));
    if (!phoneCol) return toast.error('Could not find a phone / mobile column.');
    const nameCol = cols.find((c) => /^(full_?)?name$|student|parent/.test(c));
    const extra = cols.filter((c) => c !== phoneCol && c !== nameCol);
    setCsvCols(extra);
    setAud('manual', rows.filter((r) => r[phoneCol]).slice(0, 10000).map((r) => ({ phone: r[phoneCol], name: nameCol ? r[nameCol] : undefined, vars: Object.fromEntries(extra.map((c) => [c, r[c] ?? ''])) })));
    toast.success(`${num(rows.length)} rows loaded from ${file.name}`);
  };
  const applyPaste = () => {
    const rows = paste.split(/\n+/).map((l) => l.split(/[,;\t]/).map((s) => s.trim())).filter((p) => p[0]);
    setAud('manual', [...(aud.manual ?? []), ...rows.map(([phone, name]) => ({ phone, name }))]);
    setPaste('');
  };

  const steps = ['Audience', 'Message', 'Schedule & review'];
  return (
    <div>
      <PageHeader
        back={<Link to="/staff/whatsapp/broadcasts" className="mb-2 inline-flex items-center gap-1 text-sm text-slate-500 hover:text-slate-800"><ArrowLeft className="h-4 w-4" /> Broadcasts</Link>}
        title={id ? 'Edit broadcast' : 'New broadcast'}
        subtitle={existing.data?.code}
        actions={<button className="btn-secondary" onClick={saveDraft} disabled={save.isPending || f.name.trim().length < 3}><Save className="h-4 w-4" /> Save draft</button>}
      />
      <ol className="mb-6 grid grid-cols-3 gap-2" aria-label="Steps">
        {steps.map((s, i) => (
          <li key={s}>
            <button className={cx('flex w-full items-center gap-2 rounded-xl border px-3 py-2.5 text-left text-sm transition', i === step ? 'border-brand-500 bg-brand-50 text-brand-800' : 'border-slate-200 bg-white text-slate-600 hover:border-slate-300')} onClick={() => setStep(i)} aria-current={i === step ? 'step' : undefined}>
              <span className={cx('flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-bold', stepOk[i] ? 'bg-emerald-500 text-white' : i === step ? 'bg-brand-600 text-white' : 'bg-slate-200 text-slate-600')}>{stepOk[i] ? <Check className="h-3.5 w-3.5" /> : i + 1}</span>
              <span className="font-medium">{s}</span>
            </button>
          </li>
        ))}
      </ol>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_340px]">
        <div className="min-w-0 space-y-4">
          {step === 0 && (
            <>
              <SourceCard icon={<UserPlus className="h-5 w-5" />} title="CRM leads" hint={can('leads:read_all') ? 'Filter all leads by stage, source, course and counselor' : 'Your own leads'} on={!!aud.leads} onToggle={() => setAud('leads', aud.leads ? undefined : { statuses: ['NEW', 'CONTACTED', 'INTERESTED', 'COUNSELLED'], sources: [], courseIds: [], ownerIds: [] })}>
                <div><p className="label">Stage</p><Chips options={LEAD_STATUSES.map((s) => ({ value: s, label: label(s) }))} value={aud.leads?.statuses ?? []} onChange={(v) => setAud('leads', { ...aud.leads, statuses: v })} /><p className="mt-1 text-xs text-slate-500">None selected = every stage except junk.</p></div>
                <div><p className="label">Source</p><Chips options={(sources.data?.items ?? []).map((s) => ({ value: s.code, label: s.label }))} value={aud.leads?.sources ?? []} onChange={(v) => setAud('leads', { ...aud.leads, sources: v })} /></div>
                <div><p className="label">Course of interest</p><Chips options={(courses.data?.items ?? []).map((c: any) => ({ value: c.id, label: c.name }))} value={aud.leads?.courseIds ?? []} onChange={(v) => setAud('leads', { ...aud.leads, courseIds: v })} /></div>
                {can('leads:read_all') && <div><p className="label">Counselor</p><Chips options={(counselors.data?.items ?? []).map((u: any) => ({ value: u.id, label: u.name }))} value={aud.leads?.ownerIds ?? []} onChange={(v) => setAud('leads', { ...aud.leads, ownerIds: v })} /></div>}
                <div className="grid gap-3 sm:grid-cols-2">
                  <Input type="date" label="Created from" value={aud.leads?.createdFrom?.slice(0, 10) ?? ''} onChange={(e) => setAud('leads', { ...aud.leads, createdFrom: e.target.value || null })} />
                  <Input type="date" label="Created to" value={aud.leads?.createdTo?.slice(0, 10) ?? ''} onChange={(e) => setAud('leads', { ...aud.leads, createdTo: e.target.value ? `${e.target.value}T23:59:59` : null })} />
                </div>
              </SourceCard>
              {(can('students:read')) && (
                <SourceCard icon={<GraduationCap className="h-5 w-5" />} title="Students" hint="By course, batch, status — or only those with fees due / overdue" on={!!aud.students} onToggle={() => setAud('students', aud.students ? undefined : { statuses: ['ADMITTED', 'ACTIVE'], courseIds: [], batchIds: [], feeStatus: 'ANY' })}>
                  <div><p className="label">Status</p><Chips options={STUDENT_STATUSES.map((s) => ({ value: s, label: label(s) }))} value={aud.students?.statuses ?? []} onChange={(v) => setAud('students', { ...aud.students, statuses: v })} /></div>
                  <div><p className="label">Course</p><Chips options={(courses.data?.items ?? []).map((c: any) => ({ value: c.id, label: c.name }))} value={aud.students?.courseIds ?? []} onChange={(v) => setAud('students', { ...aud.students, courseIds: v, batchIds: [] })} /></div>
                  <div><p className="label">Batch</p><Chips options={(batches.data?.items ?? []).filter((b: any) => !aud.students?.courseIds?.length || aud.students.courseIds.includes(b.courseId)).map((b: any) => ({ value: b.id, label: b.code ?? b.name }))} value={aud.students?.batchIds ?? []} onChange={(v) => setAud('students', { ...aud.students, batchIds: v })} /></div>
                  <div><p className="label">Fees</p><Chips options={[{ value: 'ANY', label: 'Everyone' }, { value: 'DUE', label: 'Has fee due' }, { value: 'OVERDUE', label: 'Fee overdue' }]} value={[aud.students?.feeStatus ?? 'ANY']} onChange={(v) => setAud('students', { ...aud.students, feeStatus: v[v.length - 1] ?? 'ANY' })} /></div>
                </SourceCard>
              )}
              <SourceCard icon={<FileSpreadsheet className="h-5 w-5" />} title="Upload a list" hint="CSV with a phone column — every other column becomes a {{variable}}" on={aud.manual !== undefined} onToggle={() => { setAud('manual', aud.manual === undefined ? [] : undefined); if (aud.manual !== undefined) setCsvCols([]); }}>
                <label className="flex cursor-pointer flex-col items-center gap-1 rounded-lg border-2 border-dashed border-slate-300 p-5 text-center hover:border-brand-400 hover:bg-brand-50/30">
                  <FileSpreadsheet className="h-6 w-6 text-slate-400" />
                  <span className="text-sm font-medium">Choose a CSV file</span>
                  <span className="text-xs text-slate-500">Columns like phone, name, city, fee… (up to 10,000 rows)</span>
                  <input type="file" accept=".csv,text/csv" className="sr-only" onChange={(e) => e.target.files?.[0] && loadCsv(e.target.files[0])} />
                </label>
                <div className="flex items-end gap-2">
                  <Textarea className="flex-1" label="…or paste numbers" rows={2} placeholder={'9876543210, Asha\n9123456780, Rahul'} value={paste} onChange={(e) => setPaste(e.target.value)} />
                  <button type="button" className="btn-secondary mb-0.5" disabled={!paste.trim()} onClick={applyPaste}>Add</button>
                </div>
                {!!aud.manual?.length && (
                  <div className="flex flex-wrap items-center gap-2 text-sm">
                    <span className="chip bg-emerald-50 text-emerald-700">{num(aud.manual.length)} rows</span>
                    {csvCols.map((c) => <span key={c} className="chip bg-slate-100 font-mono text-[11px]">{`{{${c}}}`}</span>)}
                    <button type="button" className="text-xs text-rose-600 hover:underline" onClick={() => { setAud('manual', []); setCsvCols([]); }}>Clear</button>
                  </div>
                )}
              </SourceCard>
            </>
          )}

          {step === 1 && (
            <div className="card space-y-5 p-5">
              <div className="grid gap-3 sm:grid-cols-2">
                {([
                  ['TEMPLATE', 'Approved template', 'Reaches every recipient. Required by WhatsApp for business-initiated messages.', <Check className="h-5 w-5" key="t" />],
                  ['TEXT', 'Free-text message', 'Only delivered to contacts who messaged you in the last 24 h. Good for replies to a campaign.', <Type className="h-5 w-5" key="x" />],
                ] as const).map(([v, t, h, icon]) => (
                  <button type="button" key={v} onClick={() => set({ messageType: v })} className={cx('flex gap-3 rounded-xl border p-4 text-left', f.messageType === v ? 'border-brand-500 bg-brand-50 ring-1 ring-brand-500' : 'border-slate-200 hover:border-slate-300')}>
                    <span className={cx('rounded-lg p-2', f.messageType === v ? 'bg-brand-600 text-white' : 'bg-slate-100 text-slate-500')}>{icon}</span>
                    <span><span className="block font-semibold">{t}</span><span className="text-xs text-slate-500">{h}</span></span>
                  </button>
                ))}
              </div>

              {f.messageType === 'TEMPLATE' ? (
                <>
                  <div className="flex items-end gap-2">
                    <Select className="flex-1" label="Template" required value={tpl ? `${tpl.name}|${tpl.language}` : ''} placeholder={templates.data?.items.length ? 'Choose an approved template' : 'No approved templates yet'}
                      options={(templates.data?.items ?? []).map((t) => ({ value: `${t.name}|${t.language}`, label: `${t.name} · ${t.language} · ${t.category.toLowerCase()}${t.headerType !== 'NONE' ? ` · ${t.headerType.toLowerCase()}` : ''}` }))}
                      onChange={(e) => {
                        const t = templates.data?.items.find((x) => `${x.name}|${x.language}` === e.target.value);
                        if (!t) return set({ templateName: '' });
                        const lib = library.data?.items.find((x) => x.name === t.name);
                        set({ templateName: t.name, templateLanguage: t.language, templateCategory: t.category, content: t.body, headerParam: '', buttonParams: {}, templateParams: Array.from({ length: t.paramCount }, (_, i) => f.templateParams[i] ?? lib?.params?.[i] ?? (i === 0 ? '{{firstName}}' : '')), mediaType: ['IMAGE', 'VIDEO', 'DOCUMENT'].includes(t.headerType) ? t.headerType : null, mediaUrl: '' });
                      }} />
                    <Link to="/staff/whatsapp/broadcasts?tab=library" className="btn-ghost mb-0.5 text-sm">Library</Link>
                  </div>
                  {tpl && (
                    <>
                      <div className="rounded-lg bg-slate-50 p-3 text-sm"><p className="mb-1 text-xs font-semibold uppercase text-slate-500">Template body</p><p className="whitespace-pre-wrap font-mono text-xs text-slate-700">{tpl.body}</p></div>
                      {['IMAGE', 'VIDEO', 'DOCUMENT'].includes(tpl.headerType) && <MediaField type={tpl.headerType} value={f.mediaUrl} onChange={(url) => set({ mediaUrl: url, mediaType: tpl.headerType })} label="Header media" hint={tpl.headerMediaUrl ? 'Leave empty to use the template’s default media.' : 'Required for this template.'} />}
                      {tpl.paramCount > 0 && (
                        <div className="space-y-3">
                          <p className="label mb-0">Variables</p>
                          {Array.from({ length: tpl.paramCount }, (_, i) => (
                            <div key={i} className="grid gap-2 sm:grid-cols-[60px_1fr] sm:items-start">
                              <span className="mt-2 font-mono text-sm text-slate-500">{`{{${i + 1}}}`}</span>
                              <div>
                                <input className={cx('input', !f.templateParams[i]?.trim() && 'border-amber-400')} value={f.templateParams[i] ?? ''} placeholder="Text or a variable like {{firstName}}" onChange={(e) => { const p = [...f.templateParams]; p[i] = e.target.value; set({ templateParams: p }); }} />
                                <div className="mt-1.5"><VarChips onPick={(v) => { const p = [...f.templateParams]; p[i] = (p[i] ?? '') + v; set({ templateParams: p }); }} /></div>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                      {direct && headerVar && <Input label="Header variable" required value={f.headerParam} onChange={(e) => set({ headerParam: e.target.value })} hint={`Header: ${tpl.header}`} />}
                      {direct && dynButtons.map(({ i, b }) => <Input key={i} label={b.type === 'COPY_CODE' ? 'Coupon code' : `Link ending for “${b.text}”`} required value={f.buttonParams[i] ?? ''} onChange={(e) => set({ buttonParams: { ...f.buttonParams, [i]: e.target.value } })} hint={b.type === 'COPY_CODE' ? 'Copied when the person taps the button.' : `Replaces the variable in ${b.url}`} />)}
                      {direct && est?.missing > 0 && !missingParams.length && <p className="flex gap-2 rounded-lg bg-amber-50 p-3 text-xs text-amber-800"><Info className="h-4 w-4 shrink-0" /><span><b>{num(est.missing)} contact(s)</b> have an empty value for one of these variables and will not get the message. Add a fallback, for example <code className="font-mono">{'{{course|our courses}}'}</code>.</span></p>}
                    </>
                  )}
                  {!templates.data?.items.length && <p className="rounded-lg bg-amber-50 p-3 text-sm text-amber-800">No approved templates yet. Sync them from WhatsApp, or add one from the <Link className="link" to="/staff/whatsapp/broadcasts?tab=library">education template library</Link>.</p>}
                </>
              ) : (
                <>
                  <div>
                    <Textarea label="Message" required rows={8} maxLength={4096} value={f.content} onChange={(e) => set({ content: e.target.value })} hint={`${f.content.length}/4096 · *bold* _italic_ ~strike~`} />
                    <div className="mt-2"><VarChips onPick={(v) => set({ content: f.content + v })} /></div>
                  </div>
                  <div>
                    <p className="label">Attachment</p>
                    <div className="mb-2 flex gap-1.5">{[null, 'IMAGE', 'DOCUMENT'].map((t) => <button type="button" key={String(t)} onClick={() => set({ mediaType: t, mediaUrl: t ? f.mediaUrl : '' })} className={cx('chip ring-1 ring-inset', f.mediaType === t ? 'bg-brand-600 text-white ring-brand-600' : 'bg-white ring-slate-200')}>{t === null ? 'None' : t === 'IMAGE' ? <><ImageIcon className="h-3 w-3" /> Image</> : 'PDF'}</button>)}</div>
                    {f.mediaType && <MediaField type={f.mediaType} value={f.mediaUrl} onChange={(url) => set({ mediaUrl: url })} label="Media" />}
                  </div>
                  <p className="flex gap-2 rounded-lg bg-amber-50 p-3 text-xs text-amber-800"><Info className="h-4 w-4 shrink-0" />WhatsApp only delivers free-text messages inside the 24-hour customer-service window. Messages to other contacts fail and show up under “Failed” in the report.</p>
                </>
              )}
            </div>
          )}

          {step === 2 && (
            <div className="space-y-4">
              <div className="card space-y-4 p-5">
                <Input label="Broadcast name" required value={f.name} onChange={(e) => set({ name: e.target.value })} placeholder="e.g. January batch — admissions open" />
                <Textarea label="Internal note" rows={2} value={f.description} onChange={(e) => set({ description: e.target.value })} />
                <div className="grid gap-4 sm:grid-cols-2">
                  <div>
                    <p className="label">When</p>
                    <div className="flex gap-2">
                      <button type="button" className={cx('btn flex-1 border', schedule.mode === 'now' ? 'border-brand-500 bg-brand-50 text-brand-800' : 'border-slate-300 bg-white')} onClick={() => setSchedule({ ...schedule, mode: 'now' })}><Send className="h-4 w-4" /> Send now</button>
                      <button type="button" className={cx('btn flex-1 border', schedule.mode === 'later' ? 'border-brand-500 bg-brand-50 text-brand-800' : 'border-slate-300 bg-white')} onClick={() => setSchedule({ ...schedule, mode: 'later' })}><CalendarClock className="h-4 w-4" /> Schedule</button>
                    </div>
                    {schedule.mode === 'later' && <input type="datetime-local" className="input mt-2" value={schedule.at} min={toLocalInput(new Date())} onChange={(e) => setSchedule({ ...schedule, at: e.target.value })} />}
                  </div>
                  <Select label="Sending speed" value={String(f.ratePerMinute)} onChange={(e) => set({ ratePerMinute: Number(e.target.value) })} hint={est?.total ? `≈ ${fmtMinutes(sendMinutes(est.total, f.ratePerMinute, hourly))} for ${num(est.total)} recipients${est.total > hourly ? ` (max ${hourly} per hour)` : ''}` : `Slower sending protects your number’s quality rating. Max ${hourly} messages per hour.`}
                    options={[10, 20, 30, 60, 120, 240].map((n) => ({ value: String(n), label: `${n} messages / minute` }))} />
                </div>
              </div>
              <div className="card p-5">
                <p className="mb-3 font-semibold">Summary</p>
                <dl className="grid gap-3 text-sm sm:grid-cols-3">
                  <div><dt className="text-xs text-slate-500">Recipients</dt><dd className="text-xl font-bold">{num(est?.total ?? 0)}</dd></div>
                  <div><dt className="text-xs text-slate-500">Message</dt><dd className="font-medium">{f.messageType === 'TEMPLATE' ? <span className="font-mono">{f.templateName || '—'}</span> : 'Free text'}{f.mediaUrl && <Badge className="ml-1">{(f.mediaType ?? 'media').toLowerCase()}</Badge>}</dd></div>
                  <div><dt className="text-xs text-slate-500">Delivery</dt><dd className="font-medium">{schedule.mode === 'now' ? 'Immediately' : new Date(schedule.at).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}</dd></div>
                </dl>
                {errs.length > 0 && <ul className="mt-4 space-y-1 rounded-lg bg-rose-50 p-3 text-sm text-rose-700">{errs.map((e) => <li key={e}>• {e}</li>)}</ul>}
              </div>
              <div className="card flex flex-wrap items-end gap-2 p-5">
                <Input className="flex-1" label="Send a test first" placeholder="Your WhatsApp number" value={testPhone} onChange={(e) => setTestPhone(e.target.value)} hint={f.messageType === 'TEMPLATE' && direct ? 'Variables are filled with sample values; the template is sent exactly as approved.' : 'Variables are filled with sample values; the message is marked [TEST].'} />
                <button className="btn-secondary mb-5" disabled={testPhone.length < 7 || testSend.isPending || f.name.trim().length < 3} onClick={() => testSend.mutate(undefined)}>{testSend.isPending ? <Spinner className="h-4 w-4" /> : <FlaskConical className="h-4 w-4" />} Send test</button>
              </div>
            </div>
          )}

          <div className="flex justify-between">
            <button className="btn-secondary" disabled={step === 0} onClick={() => setStep(step - 1)}><ArrowLeft className="h-4 w-4" /> Back</button>
            {step < 2 ? (
              <button className="btn-primary" onClick={() => setStep(step + 1)}>Next <ArrowRight className="h-4 w-4" /></button>
            ) : (
              <button className="btn-success" disabled={errs.length > 0 || launch.isPending} onClick={() => setConfirm(true)}><Rocket className="h-4 w-4" /> {schedule.mode === 'now' ? 'Launch broadcast' : 'Schedule broadcast'}</button>
            )}
          </div>
        </div>

        {/* Sticky side panel: audience estimate + live preview */}
        <aside className="space-y-4 lg:sticky lg:top-20 lg:self-start">
          <div className="card p-4">
            <div className="flex items-center justify-between"><p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Audience</p>{estLoading && <Spinner className="h-4 w-4" />}</div>
            {est?.error ? <p className="mt-2 text-sm text-rose-700">{est.error}</p> : (
              <>
                <p className="mt-1 flex items-baseline gap-2"><span className="text-3xl font-bold">{num(est?.total ?? 0)}</span><span className="text-sm text-slate-500">reachable recipients</span></p>
                {est && (
                  <div className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-xs text-slate-600">
                    {est.breakdown.leads > 0 && <span><Users className="mr-1 inline h-3 w-3" />{num(est.breakdown.leads)} leads</span>}
                    {est.breakdown.students > 0 && <span><GraduationCap className="mr-1 inline h-3 w-3" />{num(est.breakdown.students)} students</span>}
                    {est.breakdown.manual > 0 && <span><FileSpreadsheet className="mr-1 inline h-3 w-3" />{num(est.breakdown.manual)} uploaded</span>}
                    {est.breakdown.duplicates > 0 && <span className="text-amber-700">−{num(est.breakdown.duplicates)} duplicates</span>}
                    {est.breakdown.optedOut > 0 && <span className="text-rose-700">−{num(est.breakdown.optedOut)} opted out</span>}
                    {est.breakdown.invalid > 0 && <span className="text-rose-700">−{num(est.breakdown.invalid)} invalid numbers</span>}
                  </div>
                )}
                {!hasAud && <p className="mt-1 text-xs text-slate-500">Turn on leads, students or an uploaded list.</p>}
                {!!est?.sample?.length && step === 0 && (
                  <ul className="mt-3 divide-y divide-slate-100 border-t border-slate-100 text-xs">
                    {est.sample.map((s: any) => <li key={s.phone} className="flex justify-between gap-2 py-1.5"><span className="truncate">{s.name}</span><span className="shrink-0 font-mono text-slate-500">{s.phone}</span></li>)}
                  </ul>
                )}
              </>
            )}
          </div>
          <div>
            <p className="mb-2 text-center text-xs text-slate-500">Preview for <b>{sampleVars.name}</b></p>
            <PhonePreview m={previewMsg} />
          </div>
        </aside>
      </div>

      <Modal open={confirm} onClose={() => setConfirm(false)} title={schedule.mode === 'now' ? 'Launch this broadcast?' : 'Schedule this broadcast?'} size="sm"
        footer={<><button className="btn-secondary" onClick={() => setConfirm(false)}>Cancel</button><button className="btn-success" disabled={launch.isPending} onClick={() => launch.mutate(undefined)}>{launch.isPending ? <Spinner className="h-4 w-4 text-white" /> : <Rocket className="h-4 w-4" />} Confirm</button></>}>
        <p className="text-sm text-slate-600">
          <b>{num(est?.total ?? 0)}</b> people will receive “{f.name}” from your WhatsApp number{schedule.mode === 'later' ? <> on <b>{new Date(schedule.at).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}</b></> : ' starting now'}, at up to {f.ratePerMinute} messages a minute.
          {(est?.total ?? 0) > hourly && <> At most <b>{hourly} messages go out per hour</b>: the first {hourly} go out in the first hour, and the remaining <b>{num((est?.total ?? 0) - hourly)}</b> are sent automatically over the next hours (about {fmtMinutes(sendMinutes(est?.total ?? 0, f.ratePerMinute, hourly))} in total).</>}
          The audience is captured at launch. You can pause or cancel at any time from the report. Sent by <b>{user?.name}</b>.
        </p>
      </Modal>
    </div>
  );
}
