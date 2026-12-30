/** WhatsApp broadcasting hub: campaigns, education template library (vertical slides), templates, opt-outs. */
import { useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  BookOpenCheck, CheckCheck, Copy, Eye, Inbox, Library, MessageSquareReply, Plus, Radio, RefreshCw, Search, Send, ShieldOff, Sparkles, Trash2, Upload, Users, XCircle,
} from 'lucide-react';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { useGet, useMut } from '@/lib/hooks';
import { ago, d, dt, num } from '@/lib/format';
import { DataTable } from '@/components/DataTable';
import { Badge, cx, Empty, Input, Modal, PageHeader, Select, Spinner, Stat, Tabs, Textarea, useDebounced } from '@/components/ui';
import { ActiveBroadcasts, dailyLimitLabel, fillPreview, languageLabel, languageOptions, MediaField, PhonePreview, pct, SAMPLE_VARS, StatusBar, VerticalSlides, WaText } from '@/components/wa/WaKit';

type Tab = 'campaigns' | 'library' | 'templates' | 'optouts';

export default function Broadcasts() {
  const [sp, setSp] = useSearchParams();
  const tab = (sp.get('tab') as Tab) || 'campaigns';
  const ov = useGet<any>('/whatsapp/broadcasts/overview', { refetchInterval: 30_000 });
  const o = ov.data;
  const { can } = useAuth();
  const channel = useGet<any>('/whatsapp/meta/status').data;
  return (
    <div>
      <PageHeader
        title="WhatsApp broadcasts"
        subtitle="Send personalised campaigns to leads, students and uploaded lists through your connected WhatsApp number."
        actions={<>
          <Link to="/staff/whatsapp" className="btn-secondary"><Inbox className="h-4 w-4" /> Inbox</Link>
          <Link to="/staff/whatsapp/broadcasts/new" className="btn-primary"><Plus className="h-4 w-4" /> New broadcast</Link>
        </>}
      />
      <div className="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-5">
        <Stat label="Messages sent · 30d" value={num(o?.sent ?? 0)} hint={`${num(o?.campaigns ?? 0)} ${o?.campaigns === 1 ? 'campaign' : 'campaigns'}`} icon={<Send className="h-5 w-5" />} />
        <Stat label="Delivered" value={`${pct(o?.delivered ?? 0, o?.sent ?? 0)}%`} hint={`${num(o?.delivered ?? 0)} messages`} tone="green" icon={<CheckCheck className="h-5 w-5" />} />
        <Stat label="Read rate" value={`${pct(o?.read ?? 0, o?.delivered ?? 0)}%`} hint={`${num(o?.read ?? 0)} read`} tone="sky" icon={<Eye className="h-5 w-5" />} />
        <Stat label="Reply rate" value={`${pct(o?.replied ?? 0, o?.sent ?? 0)}%`} hint={`${num(o?.replied ?? 0)} replies`} tone="violet" icon={<MessageSquareReply className="h-5 w-5" />} />
        <Stat label="Opted out" value={num(o?.optOuts ?? 0)} hint={`${num(o?.failed ?? 0)} failed · 30d`} tone="rose" icon={<ShieldOff className="h-5 w-5" />} />
      </div>
      {channel && (
        <div className="mb-4 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-slate-200 bg-white px-4 py-2.5 text-sm">
          {channel.provider === 'META' ? (
            <>
              <Badge status={channel.health?.error ? 'FAILED' : 'ACTIVE'}>{channel.health?.error ? 'Meta connection problem' : 'Direct through Meta'}</Badge>
              {channel.health?.error ? <span className="text-rose-700">{channel.health.error}</span> : (
                <span className="text-slate-600">
                  {channel.health?.name} {channel.health?.phone}
                  {channel.health?.quality && <> · quality <b className={channel.health.quality === 'RED' ? 'text-rose-700' : channel.health.quality === 'YELLOW' ? 'text-amber-700' : 'text-emerald-700'}>{channel.health.quality.toLowerCase()}</b></>}
                  {channel.health?.dailyLimit && <> · {dailyLimitLabel(channel.health.dailyLimit)}</>}
                </span>
              )}
            </>
          ) : (
            <><Badge status="PENDING">Through Chatwoot</Badge><span className="text-slate-600">Connect Meta to send directly, submit templates and get exact delivery errors.</span>{can('settings:manage') && <Link className="link" to="/staff/settings/whatsapp">Connect Meta</Link>}</>
          )}
        </div>
      )}
      {o?.quota && (
        <div className="mb-4 flex flex-wrap items-center gap-3 rounded-lg border border-slate-200 bg-white px-4 py-2.5 text-sm">
          <span className="font-medium">Hourly limit</span>
          <div className="h-2 w-40 overflow-hidden rounded-full bg-slate-100"><div className={`h-full rounded-full ${o.quota.remaining ? 'bg-emerald-500' : 'bg-amber-500'}`} style={{ width: `${Math.min(100, (o.quota.used / o.quota.limit) * 100)}%` }} /></div>
          <span className="text-slate-600">{num(o.quota.used)} of {num(o.quota.limit)} messages used in the last hour</span>
          <span className="text-xs text-slate-500">{o.quota.remaining ? 'Messages over the limit wait in the queue and go out automatically in the next hour.' : <>Limit reached: queued messages continue automatically{o.quota.nextSlotAt ? ` from ${new Date(o.quota.nextSlotAt).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}` : ''}.</>}</span>
        </div>
      )}
      <ActiveBroadcasts />
      <Tabs<Tab>
        value={tab}
        onChange={(t) => setSp(t === 'campaigns' ? {} : { tab: t })}
        tabs={[
          { key: 'campaigns', label: <><Radio className="h-4 w-4" /> Campaigns</> },
          { key: 'library', label: <><Library className="h-4 w-4" /> Education template library</> },
          { key: 'templates', label: <><BookOpenCheck className="h-4 w-4" /> My templates</> },
          { key: 'optouts', label: <><ShieldOff className="h-4 w-4" /> Opt-outs</> },
        ]}
      />
      {tab === 'campaigns' && <Campaigns />}
      {tab === 'library' && <TemplateLibrary />}
      {tab === 'templates' && <MyTemplates />}
      {tab === 'optouts' && <OptOuts />}
    </div>
  );
}

// ───────────── Campaigns ─────────────

const STATUSES = ['', 'DRAFT', 'SCHEDULED', 'SENDING', 'PAUSED', 'COMPLETED', 'CANCELLED'];

function Campaigns() {
  const nav = useNavigate();
  const [status, setStatus] = useState('');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const dq = useDebounced(q, 300);
  const list = useGet<any>(`/whatsapp/broadcasts?page=${page}&pageSize=20${status ? `&status=${status}` : ''}${dq ? `&q=${encodeURIComponent(dq)}` : ''}`, {
    refetchInterval: (query: any) => (query.state.data?.items?.some((b: any) => ['SENDING', 'SCHEDULED'].includes(b.status)) ? 5000 : false),
  });
  const dup = useMut((id: string) => api(`/whatsapp/broadcasts/${id}/duplicate`, { body: {} }), { success: 'Copied as a new draft', invalidate: ['/whatsapp/broadcasts'], onSuccess: (b: any) => nav(`/staff/whatsapp/broadcasts/${b.id}/edit`) });
  const del = useMut((id: string) => api(`/whatsapp/broadcasts/${id}`, { method: 'DELETE' }), { success: 'Draft deleted', invalidate: ['/whatsapp/broadcasts'] });

  return (
    <DataTable
      rows={list.data?.items ?? []}
      loading={list.isLoading}
      total={list.data?.total}
      page={page}
      onPage={setPage}
      onRowClick={(b: any) => nav(b.status === 'DRAFT' ? `/staff/whatsapp/broadcasts/${b.id}/edit` : `/staff/whatsapp/broadcasts/${b.id}`)}
      toolbar={
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative w-64"><Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" /><input className="input pl-9" placeholder="Search campaigns" value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} /></div>
          <div className="flex flex-wrap gap-1">
            {STATUSES.map((s) => <button key={s} className={cx('chip ring-1 ring-inset', status === s ? 'bg-brand-600 text-white ring-brand-600' : 'bg-white text-slate-600 ring-slate-200 hover:bg-slate-50')} onClick={() => { setStatus(s); setPage(1); }}>{s ? s[0] + s.slice(1).toLowerCase() : 'All'}</button>)}
          </div>
        </div>
      }
      empty={<Empty icon={<Radio className="h-6 w-6" />} title="No broadcasts yet" hint="Create your first campaign, or start from a ready-made education template." action={<div className="flex gap-2"><Link className="btn-primary" to="/staff/whatsapp/broadcasts/new">New broadcast</Link><Link className="btn-secondary" to="/staff/whatsapp/broadcasts?tab=library">Browse templates</Link></div>} />}
      columns={[
        {
          key: 'name', header: 'Campaign', cell: (b: any) => (
            <div className="min-w-[220px]">
              <p className="font-medium text-slate-900">{b.name}</p>
              <p className="text-xs text-slate-500">{b.code} · {b.messageType === 'TEMPLATE' ? <>Template <span className="font-mono">{b.templateName}</span></> : 'Free text'}{b.mediaUrl && ' · with media'}</p>
            </div>
          ),
        },
        { key: 'status', header: 'Status', cell: (b: any) => <div><Badge status={b.status} />{b.pausedReason && <p className="mt-1 max-w-[180px] truncate text-[11px] text-amber-700" title={b.pausedReason}>{b.pausedReason}</p>}</div> },
        {
          key: 'progress', header: 'Delivery', className: 'min-w-[240px]', cell: (b: any) => (
            <div>
              <StatusBar s={b.stats} height="h-2" />
              <p className="mt-1 text-[11px] text-slate-500">
                {b.stats.total ? <>{num(b.stats.total)} recipients · <b className="text-emerald-700">{pct(b.stats.delivered, b.stats.sent)}%</b> delivered · <b className="text-sky-700">{pct(b.stats.read, b.stats.delivered)}%</b> read · <b className="text-violet-700">{num(b.stats.replied)}</b> replies{b.stats.failed > 0 && <> · <b className="text-rose-700">{num(b.stats.failed)}</b> failed</>}</> : 'Audience is resolved at launch'}
              </p>
            </div>
          ),
        },
        { key: 'when', header: 'When', cell: (b: any) => <span className="text-xs text-slate-600">{b.status === 'SCHEDULED' ? <>Scheduled<br />{dt(b.scheduledAt)}</> : b.startedAt ? <>Started<br />{dt(b.startedAt)}</> : <>Created<br />{ago(b.createdAt)}</>}</span> },
        { key: 'by', header: 'Created by', cell: (b: any) => <span className="text-xs">{b.createdByName}</span> },
        {
          key: 'actions', header: '', cell: (b: any) => (
            <div className="flex justify-end gap-1" onClick={(e) => e.stopPropagation()}>
              <button className="btn-ghost btn-sm" title="Duplicate" onClick={() => dup.mutate(b.id)}><Copy className="h-4 w-4" /></button>
              {b.status === 'DRAFT' && <button className="btn-ghost btn-sm text-rose-600" title="Delete draft" onClick={() => confirm(`Delete draft "${b.name}"?`) && del.mutate(b.id)}><Trash2 className="h-4 w-4" /></button>}
            </div>
          ),
        },
      ]}
    />
  );
}

// ───────────── Education template library (vertical slides) ─────────────

function TemplateLibrary() {
  const nav = useNavigate();
  const { can } = useAuth();
  const lib = useGet<{ groups: string[]; items: any[] }>('/whatsapp/templates/library');
  const [group, setGroup] = useState('');
  const [view, setView] = useState<'slides' | 'grid'>('slides');
  const [adding, setAdding] = useState<{ t: any; language: string; body: string; footer: string } | null>(null);
  const imp = useMut((a: { t: any; language: string; body: string; footer: string }) => api(`/whatsapp/templates/library/${a.t.key}/import`, { body: { language: a.language, body: a.body, footer: a.footer } }), {
    success: (t: any) => `"${t.name}" added in ${languageLabel(t.language)}. Submit it to WhatsApp under My templates`,
    invalidate: ['/whatsapp/templates'],
    onSuccess: () => setAdding(null),
  });
  const items = useMemo(() => (lib.data?.items ?? []).filter((t) => !group || t.group === group), [lib.data, group]);
  if (lib.isLoading) return <Spinner className="mx-auto my-10" />;

  const useIt = (t: any, mode: 'TEMPLATE' | 'TEXT') => nav(`/staff/whatsapp/broadcasts/new?library=${t.key}&mode=${mode}`);
  const add = (t: any) => setAdding({ t, language: languageOptions(undefined, t.versions.map((v: any) => v.language))[0]?.value ?? '', body: t.body, footer: t.footer ?? '' });
  const actions = (t: any, dark: boolean) => (
    <div className={cx('flex w-full flex-col gap-2', dark ? 'max-w-[260px]' : 'mt-3')}>
      {t.imported && (
        <span className={cx('chip justify-center', t.imported.status === 'APPROVED' ? 'bg-emerald-500/15 text-emerald-300' : 'bg-amber-500/15 text-amber-200', !dark && (t.imported.status === 'APPROVED' ? '!text-emerald-700' : '!text-amber-700'))}>
          {t.imported.status === 'APPROVED' ? '✓ Approved' : `In My templates · ${t.imported.status.toLowerCase()}`} · {t.versions.map((v: any) => v.language).join(', ')}
        </span>
      )}
      {can('whatsapp:broadcast') && (
        <button className={dark ? 'btn bg-white text-slate-900 hover:bg-slate-100' : 'btn-secondary btn-sm'} disabled={imp.isPending} onClick={() => add(t)}>
          <Upload className="h-4 w-4" /> {t.imported ? 'Add another language' : 'Add to My templates'}
        </button>
      )}
      <button className={dark ? 'btn bg-emerald-500 text-white hover:bg-emerald-600' : 'btn-success btn-sm'} onClick={() => useIt(t, t.imported?.status === 'APPROVED' ? 'TEMPLATE' : 'TEXT')}>
        <Send className="h-4 w-4" /> {t.imported?.status === 'APPROVED' ? 'Broadcast this template' : 'Use as free-text message'}
      </button>
      {dark && <p className="text-center text-[11px] leading-snug text-white/50">{t.category} · {t.headerType !== 'NONE' ? `${t.headerType.toLowerCase()} header · ` : ''}{t.paramCount} variable{t.paramCount === 1 ? '' : 's'}</p>}
    </div>
  );
  const msg = (t: any) => ({ headerType: t.headerType, header: t.header, body: fillPreview(t.body, t.params, SAMPLE_VARS), footer: t.footer, buttons: t.buttons });

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-1.5">
          {['', ...(lib.data?.groups ?? [])].map((g) => (
            <button key={g} onClick={() => setGroup(g)} className={cx('chip ring-1 ring-inset', group === g ? 'bg-brand-600 text-white ring-brand-600' : 'bg-white text-slate-600 ring-slate-200 hover:bg-slate-50')}>
              {g || 'All'} <span className="opacity-70">{g ? lib.data!.items.filter((t) => t.group === g).length : lib.data?.items.length}</span>
            </button>
          ))}
        </div>
        <div className="flex rounded-lg border border-slate-200 bg-white p-0.5 text-sm">
          {(['slides', 'grid'] as const).map((v) => <button key={v} className={cx('rounded-md px-3 py-1 font-medium', view === v ? 'bg-slate-900 text-white' : 'text-slate-600')} onClick={() => setView(v)}>{v === 'slides' ? 'Vertical slides' : 'Grid'}</button>)}
        </div>
      </div>
      <div className="mb-4 flex items-start gap-2 rounded-lg border border-sky-200 bg-sky-50 px-4 py-3 text-sm text-sky-900">
        <Sparkles className="mt-0.5 h-4 w-4 shrink-0" />
        <p>
          Templates are pre-written for academies, in WhatsApp’s format. <b>Add to My templates</b>, then choose <b>Submit to WhatsApp</b> there. Once Meta approves it, you can broadcast it to anyone.
          You can also use any template right away as a free-text message, which only reaches contacts who messaged you in the last 24 hours.
        </p>
      </div>
      {view === 'slides' ? (
        <VerticalSlides
          key={group}
          slides={items.map((t) => ({
            key: t.key, title: t.title, kicker: `${t.group} · ${t.category.toLowerCase()}`, description: t.useCase, theme: t.theme, message: msg(t),
            badges: <><span className="chip bg-white/10 text-white/80 font-mono">{t.name}</span>{t.headerType !== 'NONE' && <span className="chip bg-white/10 text-white/80">{t.headerType.toLowerCase()} header</span>}</>,
            actions: actions(t, true),
          }))}
        />
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {items.map((t) => (
            <div key={t.key} className="card flex flex-col overflow-hidden">
              <div className="h-1.5" style={{ background: `linear-gradient(90deg, ${t.theme.from}, ${t.theme.to})` }} />
              <div className="flex flex-1 flex-col p-4">
                <div className="flex items-start justify-between gap-2"><div><p className="text-xs text-slate-500">{t.group}</p><p className="font-semibold">{t.theme.emoji} {t.title}</p></div><Badge status={t.category === 'UTILITY' ? 'VERIFIED' : 'SCHEDULED'}>{t.category.toLowerCase()}</Badge></div>
                <p className="mt-1 text-xs text-slate-500">{t.useCase}</p>
                <div className="mt-3 flex-1 rounded-lg bg-[#efeae2] p-3 text-sm"><div className="rounded-lg bg-white p-2.5 shadow-sm"><WaText text={msg(t).body} /></div></div>
                {actions(t, false)}
              </div>
            </div>
          ))}
        </div>
      )}
      <Modal open={!!adding} onClose={() => setAdding(null)} title={`Add “${adding?.t.title}”`} size="lg" footer={<><button className="btn-secondary" onClick={() => setAdding(null)}>Cancel</button><button className="btn-primary" disabled={imp.isPending || !adding?.language || !adding.body.trim()} onClick={() => adding && imp.mutate(adding)}>Add to My templates</button></>}>
        {adding && (
          <div className="grid gap-6 md:grid-cols-[1fr_280px]">
            <div className="space-y-4">
              <Select label="Language" required value={adding.language} onChange={(e) => setAdding({ ...adding, language: e.target.value })} options={languageOptions(undefined, adding.t.versions.map((v: any) => v.language))} />
              {!adding.language.startsWith('en') && <p className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800">Translate the text below into {languageLabel(adding.language)}. WhatsApp rejects a template whose text is in another language.</p>}
              <Textarea label="Message" required rows={9} maxLength={1024} value={adding.body} onChange={(e) => setAdding({ ...adding, body: e.target.value })} hint="Keep every variable, such as {{1}} and {{2}}." />
              <Input label="Footer" maxLength={60} value={adding.footer} onChange={(e) => setAdding({ ...adding, footer: e.target.value })} />
            </div>
            <PhonePreview m={{ ...msg(adding.t), body: fillPreview(adding.body, adding.t.params, SAMPLE_VARS), footer: adding.footer }} theme={adding.t.theme} />
          </div>
        )}
      </Modal>
    </div>
  );
}

// ───────────── My templates ─────────────

const EMPTY_TPL = { name: '', language: 'en', category: 'MARKETING', headerType: 'NONE', header: '', headerMediaUrl: '', body: '', footer: '', isActive: true };

function MyTemplates() {
  const detect = useMut<void, any>(() => api('/whatsapp/meta/detect', { body: {} }), { invalidate: ['/whatsapp/meta'] });
  const [guide, setGuide] = useState<any>(null);
  const { can } = useAuth();
  const list = useGet<{ items: any[]; previous: any[]; number: { name: string | null; phone: string | null } | null }>('/whatsapp/templates?all=1');
  const copy = useMut((ids: string[]) => api('/whatsapp/templates/copy', { body: { ids } }), { success: (r: any) => (r.copied ? `${r.copied} template(s) copied as drafts` : 'Already added for this number'), invalidate: ['/whatsapp/templates'] });
  const [edit, setEdit] = useState<any>(null);
  const [preview, setPreview] = useState<any>(null);
  const sync = useMut(() => api('/whatsapp/templates/sync', { body: {} }), { success: (r: any) => `Found ${r.found} template(s) on WhatsApp · ${r.created} new, ${r.updated} updated${r.removed ? `, ${r.removed} no longer on WhatsApp` : ''}`, invalidate: ['/whatsapp/templates'] });
  const save = useMut((t: any) => api(t.id ? `/whatsapp/templates/${t.id}` : '/whatsapp/templates', { method: t.id ? 'PUT' : 'POST', body: { ...t, id: undefined, createdAt: undefined, updatedAt: undefined, paramCount: undefined, status: undefined, account: undefined, source: undefined, buttons: undefined, libraryKey: undefined, metaId: undefined, paramNames: undefined, quality: undefined, rejectedReason: undefined } }), { invalidate: ['/whatsapp/templates'], onSuccess: () => setEdit(null) });
  const del = useMut((id: string) => api(`/whatsapp/templates/${id}`, { method: 'DELETE' }), { success: 'Template removed', invalidate: ['/whatsapp/templates'] });
  const submit = useMut((id: string) => api(`/whatsapp/templates/${id}/submit`, { body: {} }), { success: (t: any) => (t.status === 'APPROVED' ? 'Approved by WhatsApp' : 'Sent to WhatsApp for approval'), invalidate: ['/whatsapp/templates'] });
  const manage = can('whatsapp:broadcast') || can('settings:manage');
  const have = new Set(list.data?.items.map((t) => `${t.name}|${t.language}`));
  const previous = (list.data?.previous ?? []).filter((t) => !have.has(`${t.name}|${t.language}`));
  const direct = useGet<any>('/whatsapp/meta/status', { enabled: can('whatsapp:broadcast') }).data?.canSubmit;

  const submittable = (t: any) => !!t && (direct || t.source !== 'SYNCED') && (!t.metaId || t.status === 'REJECTED' || t.status === 'PAUSED') && t.status !== 'DISABLED';
  /** Send to Meta for approval; while Meta is not connected, explain how to get there. */
  const send = (t: any) => (direct ? submit.mutate(t.id) : setGuide(t));

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center justify-end gap-2">
        <p className="mr-auto text-sm text-slate-600">Templates for {list.data?.number ? <b>{[list.data.number.name, list.data.number.phone].filter(Boolean).join(' · ')}</b> : 'the connected WhatsApp number'}. Each WhatsApp account needs its own approved templates.</p>
        {manage && <button className="btn-secondary" onClick={() => sync.mutate(undefined)} disabled={sync.isPending}><RefreshCw className={cx('h-4 w-4', sync.isPending && 'animate-spin')} /> Sync from WhatsApp</button>}
        {manage && <button className="btn-primary" onClick={() => setEdit({ ...EMPTY_TPL })}><Plus className="h-4 w-4" /> Add template</button>}
      </div>
      <DataTable
        rows={list.data?.items ?? []}
        loading={list.isLoading}
        onRowClick={setPreview}
        empty={<Empty icon={<BookOpenCheck className="h-6 w-6" />} title="No templates for this number yet" hint="Sync the approved templates from your WhatsApp inbox, or add some from the education library." />}
        columns={[
          { key: 'name', header: 'Template', cell: (t: any) => <div><p className="font-mono text-sm font-medium">{t.name}</p><p className="text-xs text-slate-500">{languageLabel(t.language)} ({t.language}) · {t.category.toLowerCase()}{t.headerType !== 'NONE' && ` · ${t.headerType.toLowerCase()} header`}</p></div> },
          { key: 'body', header: 'Body', cell: (t: any) => <p className="max-w-md truncate text-xs text-slate-600">{t.body}</p> },
          { key: 'params', header: 'Variables', cell: (t: any) => <span className="text-xs">{t.paramCount}</span> },
          { key: 'status', header: 'Status', cell: (t: any) => <div><Badge status={t.status === 'APPROVED' ? 'APPROVED' : ['REJECTED', 'DISABLED', 'DELETED'].includes(t.status) ? 'REJECTED' : 'PENDING'}>{t.status === 'DELETED' ? 'not on WhatsApp' : t.status.toLowerCase().replace(/_/g, ' ')}</Badge>{t.rejectedReason && <p className="mt-1 max-w-[180px] text-[11px] text-rose-700">{t.rejectedReason.replace(/_/g, ' ').toLowerCase()}</p>}{['YELLOW', 'RED'].includes(t.quality) && <p className="mt-1 text-[11px] text-amber-700">{t.quality === 'RED' ? 'low' : 'medium'} quality</p>}{!t.isActive && <p className="mt-1 text-[11px] text-slate-500">not usable for broadcasts</p>}</div> },
          { key: 'source', header: 'Source', cell: (t: any) => <span className="chip bg-slate-100 text-slate-600">{t.source === 'SYNCED' ? 'WhatsApp' : t.source === 'LIBRARY' ? 'Library' : 'Manual'}</span> },
          {
            key: 'a', header: '', cell: (t: any) => manage && (
              <div className="flex justify-end gap-1" onClick={(e) => e.stopPropagation()}>
                {submittable(t) && <button className="btn-secondary btn-sm whitespace-nowrap" disabled={submit.isPending} onClick={() => send(t)}>{submit.isPending && submit.variables === t.id ? <Spinner className="h-4 w-4" /> : <Upload className="h-4 w-4" />} {t.metaId ? 'Submit again' : 'Submit to WhatsApp'}</button>}
                <button className="btn-ghost btn-sm" onClick={() => setEdit({ ...t, header: t.header ?? '', footer: t.footer ?? '', headerMediaUrl: t.headerMediaUrl ?? '' })}>Edit</button>
                <button className="btn-ghost btn-sm text-rose-600" onClick={() => confirm(`Remove "${t.name}" from Nexora? (It stays in WhatsApp.)`) && del.mutate(t.id)}><Trash2 className="h-4 w-4" /></button>
              </div>
            ),
          },
        ]}
      />
      {!!previous.length && (
        <details className="card mt-5 p-4">
          <summary className="cursor-pointer text-sm font-semibold">Templates from an earlier number ({previous.length})</summary>
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm text-slate-600">These cannot be sent from the connected number. Copy the ones you need, then get them approved for this number.</p>
            {manage && previous.length > 1 && <button className="btn-secondary btn-sm" disabled={copy.isPending} onClick={() => copy.mutate(previous.slice(0, 100).map((t) => t.id))}><Copy className="h-4 w-4" /> Copy all as drafts</button>}
          </div>
          <ul className="mt-3 divide-y divide-slate-100">
            {previous.map((t) => (
              <li key={t.id} className="flex items-center gap-3 py-2">
                <button className="min-w-0 flex-1 text-left" onClick={() => setPreview(t)}><p className="font-mono text-sm font-medium">{t.name} <span className="font-sans text-xs font-normal text-slate-500">{languageLabel(t.language)} ({t.language})</span></p><p className="truncate text-xs text-slate-600">{t.body}</p></button>
                {manage && <button className="btn-secondary btn-sm whitespace-nowrap" disabled={copy.isPending} onClick={() => copy.mutate([t.id])}>Copy as draft</button>}
                {manage && <button className="btn-ghost btn-sm text-rose-600" aria-label={`Remove ${t.name}`} onClick={() => confirm(`Remove "${t.name}" from Nexora? (It stays in WhatsApp.)`) && del.mutate(t.id)}><Trash2 className="h-4 w-4" /></button>}
              </li>
            ))}
          </ul>
        </details>
      )}
      <Modal open={!!guide} onClose={() => setGuide(null)} title="Get this template approved" size="lg" footer={<button className="btn-secondary" onClick={() => setGuide(null)}>Close</button>}>
        {guide && (
          <div className="space-y-4 text-sm text-slate-700">
            <p>The template is saved as a draft. It was <b>not</b> sent to Meta, because Meta is not connected to Nexora yet. You can continue in one of these ways:</p>
            {can('settings:manage') && (
              <div className="rounded-lg border border-brand-200 bg-brand-50/50 p-4">
                <p className="font-semibold text-slate-900">Use the connection already in Chatwoot (easiest)</p>
                <p className="mt-1">Nexora reads your WhatsApp connection from Chatwoot, checks it with Meta and sends this template for approval.</p>
                <button className="btn-primary btn-sm mt-3" disabled={detect.isPending} onClick={() => detect.mutate(undefined, { onSuccess: () => { submit.mutate(guide.id); setGuide(null); } })}>{detect.isPending && <Spinner className="h-4 w-4 text-white" />} Detect and submit</button>
                {detect.error && <p className="mt-2 text-rose-700">{detect.error.message}</p>}
              </div>
            )}
            <div className="rounded-lg border border-slate-200 p-4">
              <p className="font-semibold text-slate-900">Connect Meta once, then submit from here</p>
              <p className="mt-1">{can('settings:manage') ? <>Fill in the Meta form in <Link className="link" to="/staff/settings/whatsapp">Settings → WhatsApp</Link>.</> : 'Ask an administrator to fill in the Meta form in Settings → WhatsApp.'} The “Submit to WhatsApp” button then sends the template to Meta.</p>
            </div>
            <div className="rounded-lg border border-slate-200 p-4">
              <p className="font-semibold text-slate-900">Or create it in WhatsApp Manager</p>
              <ol className="mt-1 list-decimal space-y-1 pl-5">
                <li>Open <a className="link" href="https://business.facebook.com/wa/manage/message-templates/" target="_blank" rel="noreferrer">WhatsApp Manager</a> and choose <b>Create Template</b>.</li>
                <li>Use the name <span className="font-mono">{guide.name}</span>, the language <b>{languageLabel(guide.language)}</b> and the category <b>{guide.category.toLowerCase()}</b>{guide.headerType !== 'NONE' && <>, with {guide.headerType === 'TEXT' ? <>the header “{guide.header}”</> : <>a header of type {guide.headerType.toLowerCase()}</>}</>}.</li>
                <li>Paste this text:</li>
              </ol>
              <div className="mt-2 flex items-start gap-2"><pre className="flex-1 whitespace-pre-wrap rounded-lg bg-slate-50 p-3 font-sans">{guide.body}</pre><button className="btn-ghost btn-sm" aria-label="Copy text" onClick={() => navigator.clipboard.writeText(guide.body).then(() => toast.success('Text copied'))}><Copy className="h-4 w-4" /></button></div>
              {guide.footer && <p className="mt-2">Footer: {guide.footer}</p>}
              <p className="mt-2">After Meta approves it, come back and choose <b>Sync from WhatsApp</b>.</p>
            </div>
          </div>
        )}
      </Modal>
      <Modal open={!!preview} onClose={() => setPreview(null)} title={<span className="font-mono">{preview?.name}</span>} size="sm">
        {preview && <PhonePreview m={{ headerType: preview.headerType, header: preview.header, mediaUrl: preview.headerMediaUrl, body: preview.body, footer: preview.footer, buttons: preview.buttons }} />}
      </Modal>
      <Modal open={!!edit} onClose={() => setEdit(null)} title={edit?.id ? 'Edit template' : 'Add template'} size="xl" footer={<><button className="btn-secondary" onClick={() => setEdit(null)}>Cancel</button><button className={submittable(edit) ? 'btn-secondary' : 'btn-primary'} disabled={save.isPending || submit.isPending} onClick={() => save.mutate(edit, { onSuccess: () => toast.success('Template saved') })}>{submittable(edit) ? 'Save draft' : 'Save'}</button>
        {submittable(edit) && <button className="btn-primary" disabled={save.isPending || submit.isPending} onClick={() => save.mutate(edit, { onSuccess: send })}><Upload className="h-4 w-4" /> Submit to WhatsApp</button>}</>}>
        {edit && (
          <div className="grid gap-6 md:grid-cols-[1fr_280px]">
            <div className="space-y-4">
              <p className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800">{direct ? '“Submit to WhatsApp” sends this to Meta for approval. For a template that is already approved, use “Sync from WhatsApp” instead of typing it here.' : 'Meta is not connected yet, so this is saved as a draft and you will see how to get it approved.'}</p>
              <div className="grid gap-4 sm:grid-cols-3">
                <Input label="Template name" required value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, '_') })} className="sm:col-span-2" />
                <Select label="Language" required value={edit.language} disabled={!!edit.metaId || edit.source === 'SYNCED'} onChange={(e) => setEdit({ ...edit, language: e.target.value })} options={languageOptions(edit.language)} hint={edit.metaId || edit.source === 'SYNCED' ? 'Set on WhatsApp. Add a new template for another language.' : 'WhatsApp treats each language as a separate template.'} />
                <Select label="Category" value={edit.category} onChange={(e) => setEdit({ ...edit, category: e.target.value })} options={['MARKETING', 'UTILITY', 'AUTHENTICATION'].map((v) => ({ value: v, label: v.toLowerCase() }))} />
                <Select label="Header" value={edit.headerType} onChange={(e) => setEdit({ ...edit, headerType: e.target.value })} options={['NONE', 'TEXT', 'IMAGE', 'VIDEO', 'DOCUMENT'].map((v) => ({ value: v, label: v === 'NONE' ? 'No header' : v.toLowerCase() }))} />
              </div>
              {edit.headerType === 'TEXT' && <Input label="Header text" maxLength={60} value={edit.header} onChange={(e) => setEdit({ ...edit, header: e.target.value })} />}
              {['IMAGE', 'VIDEO', 'DOCUMENT'].includes(edit.headerType) && <MediaField type={edit.headerType} value={edit.headerMediaUrl} onChange={(url) => setEdit({ ...edit, headerMediaUrl: url })} label="Default header media" hint="Used when a broadcast doesn't set its own." />}
              <Textarea label="Body" required rows={6} maxLength={1024} value={edit.body} onChange={(e) => setEdit({ ...edit, body: e.target.value })} hint="Use {{1}}, {{2}}… for variables. WhatsApp formatting: *bold* _italic_ ~strike~" />
              <Input label="Footer" maxLength={60} value={edit.footer} onChange={(e) => setEdit({ ...edit, footer: e.target.value })} />
            </div>
            <PhonePreview m={{ headerType: edit.headerType, header: edit.header, mediaUrl: edit.headerMediaUrl, body: edit.body || 'Your message…', footer: edit.footer }} />
          </div>
        )}
      </Modal>
    </div>
  );
}

// ───────────── Opt-outs ─────────────

function OptOuts() {
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const dq = useDebounced(q, 300);
  const list = useGet<any>(`/whatsapp/opt-outs?page=${page}${dq ? `&q=${encodeURIComponent(dq)}` : ''}`);
  const [add, setAdd] = useState<{ phone: string; name: string; reason: string } | null>(null);
  const create = useMut(() => api('/whatsapp/opt-outs', { body: add }), { success: 'Number opted out', invalidate: ['/whatsapp/opt-outs', '/whatsapp/broadcasts/overview'], onSuccess: () => setAdd(null) });
  const remove = useMut((phone: string) => api(`/whatsapp/opt-outs/${encodeURIComponent(phone)}`, { method: 'DELETE' }), { success: 'Number can receive broadcasts again', invalidate: ['/whatsapp/opt-outs', '/whatsapp/broadcasts/overview'] });
  return (
    <div>
      <p className="mb-3 text-sm text-slate-600">These numbers are skipped by every broadcast. Contacts are added automatically when they reply <b>STOP</b> and removed when they reply <b>START</b>. 1:1 chats in the inbox are not affected.</p>
      <DataTable
        rows={(list.data?.items ?? []).map((x: any) => ({ ...x, id: x.phone }))}
        loading={list.isLoading}
        total={list.data?.total}
        page={page}
        onPage={setPage}
        toolbar={<div className="flex flex-wrap gap-2"><div className="relative w-64"><Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" /><input className="input pl-9" placeholder="Search number or name" value={q} onChange={(e) => setQ(e.target.value)} /></div><button className="btn-secondary" onClick={() => setAdd({ phone: '', name: '', reason: '' })}><Plus className="h-4 w-4" /> Add number</button></div>}
        empty={<Empty icon={<Users className="h-6 w-6" />} title="No opt-outs" hint="Nobody has unsubscribed from your broadcasts." />}
        columns={[
          { key: 'phone', header: 'Phone', cell: (o: any) => <span className="font-mono text-sm">{o.phone}</span> },
          { key: 'name', header: 'Name', cell: (o: any) => o.name ?? '—' },
          { key: 'source', header: 'How', cell: (o: any) => <span className="chip bg-slate-100 text-slate-600">{o.source === 'KEYWORD' ? 'Replied STOP' : 'Added by staff'}</span> },
          { key: 'reason', header: 'Reason', cell: (o: any) => <span className="text-xs text-slate-600">{o.reason ?? '—'}</span> },
          { key: 'at', header: 'Since', cell: (o: any) => d(o.createdAt) },
          { key: 'a', header: '', cell: (o: any) => <button className="btn-ghost btn-sm" onClick={() => confirm(`Allow broadcasts to ${o.phone} again?`) && remove.mutate(o.phone)}><XCircle className="h-4 w-4" /> Remove</button> },
        ]}
      />
      <Modal open={!!add} onClose={() => setAdd(null)} title="Opt a number out" size="sm" footer={<><button className="btn-secondary" onClick={() => setAdd(null)}>Cancel</button><button className="btn-primary" disabled={!add?.phone || create.isPending} onClick={() => create.mutate(undefined)}>Opt out</button></>}>
        {add && <div className="space-y-3"><Input label="Phone" required value={add.phone} onChange={(e) => setAdd({ ...add, phone: e.target.value })} /><Input label="Name" value={add.name} onChange={(e) => setAdd({ ...add, name: e.target.value })} /><Input label="Reason" value={add.reason} onChange={(e) => setAdd({ ...add, reason: e.target.value })} /></div>}
      </Modal>
    </div>
  );
}
