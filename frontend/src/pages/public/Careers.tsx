import { useState } from 'react';
import { Briefcase, CheckCircle2, MapPin } from 'lucide-react';
import { api } from '@/lib/api';
import { useGet } from '@/lib/hooks';
import { d, label } from '@/lib/format';
import { Empty, Input, PageLoader, Textarea } from '@/components/ui';

/** Public careers page (recruitment, client document §5): open jobs and an application form with a CV. */
export default function Careers() {
  const { data, isLoading } = useGet<any>('/public/careers');
  const [open, setOpen] = useState<string | null>(null);
  if (isLoading) return <PageLoader />;
  const items: any[] = data?.items ?? [];
  return (
    <div className="mx-auto max-w-4xl px-4 py-12 sm:px-6">
      <h1 className="text-3xl font-bold sm:text-4xl">Careers at Nexora Academy</h1>
      <p className="mt-2 text-slate-600">Teach, mentor and support students learning skills that shape tomorrow.</p>
      <div className="mt-8 space-y-4">
        {!data?.enabled || !items.length ? <Empty title="No openings right now" hint="Please check back later." /> : items.map((o) => (
          <div key={o.id} className="card p-5 sm:p-6">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 className="text-xl font-semibold">{o.title}</h2>
                <p className="mt-1 flex flex-wrap items-center gap-3 text-sm text-slate-500">
                  <span className="flex items-center gap-1"><Briefcase className="h-4 w-4" />{label(o.employmentType)}</span>
                  {o.location && <span className="flex items-center gap-1"><MapPin className="h-4 w-4" />{o.location}</span>}
                  {o.department && <span>{o.department}</span>}
                  {o.closesOn && <span>Apply by {d(o.closesOn)}</span>}
                </p>
              </div>
              <button className={open === o.id ? 'btn-secondary' : 'btn-primary'} onClick={() => setOpen(open === o.id ? null : o.id)}>{open === o.id ? 'Close' : 'Apply'}</button>
            </div>
            <p className="mt-4 whitespace-pre-line text-sm leading-relaxed text-slate-700">{o.description}</p>
            {(o.requirements?.length > 0 || o.minExperienceYears > 0) && (
              <div className="mt-4 text-sm">
                <p className="font-medium">What we look for</p>
                <ul className="mt-1 list-disc pl-5 text-slate-700">
                  {o.requirements.map((r: string) => <li key={r}>{r}</li>)}
                  {o.minExperienceYears > 0 && <li>At least {o.minExperienceYears} years of experience</li>}
                  {o.niceToHave?.map((r: string) => <li key={r}>{r} (an advantage)</li>)}
                </ul>
              </div>
            )}
            {open === o.id && <ApplyForm opening={o} />}
          </div>
        ))}
      </div>
    </div>
  );
}

function ApplyForm({ opening }: { opening: any }) {
  const [f, setF] = useState({ name: '', email: '', phone: '', experienceYears: '', currentRole: '', skills: '', cvText: '', coverNote: '', consent: false, website: '' });
  const [cv, setCv] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const set = (k: keyof typeof f) => (e: any) => setF({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value });
  if (done) return <div className="mt-6 flex items-start gap-3 rounded-lg bg-emerald-50 p-4 text-emerald-800"><CheckCircle2 className="h-5 w-5 shrink-0" /><p className="text-sm">{done}</p></div>;
  const submit = async () => {
    setErr(null);
    setBusy(true);
    try {
      const fd = new FormData();
      const { experienceYears, website, ...rest } = f;
      fd.append('data', JSON.stringify({ ...rest, experienceYears: experienceYears === '' ? null : Number(experienceYears), ...(website && { website }) }));
      if (cv) fd.append('cv', cv);
      const r = await api<{ message: string }>(`/public/careers/${opening.id}/apply`, { body: fd });
      setDone(r.message);
    } catch (e: any) {
      setErr(e?.message ?? 'Could not submit. Please try again.');
    } finally {
      setBusy(false);
    }
  };
  const ok = f.name.trim().length >= 2 && (f.email.trim() || f.phone.trim()) && (cv || f.cvText.trim() || f.skills.trim()) && f.consent;
  return (
    <div className="mt-6 space-y-4 border-t border-slate-100 pt-6">
      <h3 className="font-semibold">Apply for {opening.title}</h3>
      <div className="grid gap-4 sm:grid-cols-2">
        <Input label="Full name" required value={f.name} onChange={set('name')} />
        <Input label="Phone" value={f.phone} onChange={set('phone')} inputMode="tel" />
        <Input label="E-mail" type="email" value={f.email} onChange={set('email')} />
        <Input label="Years of experience" type="number" min={0} max={60} step="0.5" value={f.experienceYears} onChange={set('experienceYears')} />
        <Input label="Current job title" value={f.currentRole} onChange={set('currentRole')} />
        <label className="block text-sm"><span className="mb-1 block font-medium text-slate-700">CV (PDF, or a photo of it)</span><input type="file" accept="application/pdf,image/jpeg,image/png,image/webp" onChange={(e) => setCv(e.target.files?.[0] ?? null)} className="block w-full text-sm" /></label>
      </div>
      <Textarea label="Key skills" rows={2} value={f.skills} onChange={set('skills')} hint="For example: React, Tally, spoken English, classroom teaching" />
      <Textarea label="Paste your CV text (optional)" rows={5} value={f.cvText} onChange={set('cvText')} />
      <Textarea label="Why this role? (optional)" rows={3} value={f.coverNote} onChange={set('coverNote')} />
      <input className="hidden" tabIndex={-1} autoComplete="off" aria-hidden="true" value={f.website} onChange={set('website')} />
      <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-0.5 rounded text-brand-600" checked={f.consent} onChange={set('consent')} /><span>I agree that Nexora Academy may use these details and my CV to consider me for this job. Our HR team reviews every application; software may help match CVs to the job, but people make the decisions.</span></label>
      {err && <p className="rounded bg-rose-50 p-2 text-sm text-rose-700">{err}</p>}
      <button className="btn-primary" disabled={!ok || busy} onClick={submit}>{busy ? 'Sending…' : 'Submit application'}</button>
      {!ok && <p className="text-xs text-slate-500">Give your name, a phone number or e-mail, your CV (or skills), and tick the agreement.</p>}
    </div>
  );
}
