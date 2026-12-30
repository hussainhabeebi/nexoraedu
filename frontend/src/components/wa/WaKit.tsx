/** Shared WhatsApp UI: formatted text, phone preview, broadcast status bar, live progress strip, vertical template slides. */
import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { ChevronDown, ChevronUp, ExternalLink, FileText, Image as ImageIcon, Phone, Play, Radio, Reply, Upload, Video } from 'lucide-react';
import { api } from '@/lib/api';
import { useGet, useMut } from '@/lib/hooks';
import { num } from '@/lib/format';
import { cx, Spinner } from '../ui';

// ───────────── WhatsApp text formatting (no HTML injection: builds React nodes) ─────────────

const FMT = /(\*[^*\n]+\*|_[^_\n]+_|~[^~\n]+~|```[^`]+```)/g;
export function WaText({ text, className }: { text?: string | null; className?: string }) {
  if (!text) return null;
  const parts = text.split(FMT);
  return (
    <span className={cx('whitespace-pre-wrap break-words', className)}>
      {parts.map((p, i) => {
        if (/^\*[^*\n]+\*$/.test(p)) return <strong key={i}>{p.slice(1, -1)}</strong>;
        if (/^_[^_\n]+_$/.test(p)) return <em key={i}>{p.slice(1, -1)}</em>;
        if (/^~[^~\n]+~$/.test(p)) return <s key={i}>{p.slice(1, -1)}</s>;
        if (/^```[^`]+```$/.test(p)) return <code key={i} className="rounded bg-black/5 px-1 font-mono text-[0.85em]">{p.slice(3, -3)}</code>;
        return <Fragment key={i}>{p}</Fragment>;
      })}
    </span>
  );
}

/** Replace {{1}}… with params (or highlighted placeholders) and {{vars}} with sample values. */
export function fillPreview(body: string, params: string[] = [], vars: Record<string, string> = {}) {
  // {{variable}} or {{variable|text used when it is empty}}
  const sub = (s: string) => s.replace(/\{\{\s*(\w+)\s*(?:\|([^{}]*))?\}\}/g, (m, k, fallback) => vars[k] || fallback?.trim() || m);
  return body.replace(/\{\{\s*(\d+)\s*\}\}/g, (m, n) => (params[Number(n) - 1] ? sub(params[Number(n) - 1]) : m)).replace(/\{\{\s*[a-zA-Z]\w*\s*(?:\|[^{}]*)?\}\}/g, (m) => sub(m));
}

export const SAMPLE_VARS: Record<string, string> = {
  name: 'Asha Menon', firstName: 'Asha', phone: '+91 98000 00001', code: 'NXA-2026-00042', course: 'Full Stack Development', batch: 'FSD-JAN-26',
  owner: 'Priya (Counselor)', dueAmount: '12,500.00', dueDate: '15/01/2027', academy: 'Nexora Academy',
};

// ───────────── Phone preview ─────────────

export interface PreviewMessage {
  headerType?: string | null;
  header?: string | null;
  mediaUrl?: string | null;
  body: string;
  footer?: string | null;
  buttons?: { type?: string; text: string }[] | null;
}

function MediaHeader({ type, url, theme }: { type: string; url?: string | null; theme?: { from: string; to: string; emoji: string } }) {
  if (type === 'IMAGE' && url) return <img src={url} alt="" className="aspect-[1.91/1] w-full rounded-md object-cover" />;
  const Icon = type === 'VIDEO' ? Video : type === 'DOCUMENT' ? FileText : ImageIcon;
  if (type === 'DOCUMENT')
    return (
      <div className="flex items-center gap-2 rounded-md bg-slate-100 p-2.5 text-xs text-slate-600">
        <FileText className="h-6 w-6 text-rose-500" />
        <span className="truncate">{url ? decodeURIComponent(url.split('/').pop() || 'document.pdf') : 'document.pdf'}</span>
      </div>
    );
  return (
    <div className="relative flex aspect-[1.91/1] w-full items-center justify-center overflow-hidden rounded-md text-white" style={{ background: theme ? `linear-gradient(135deg, ${theme.from}, ${theme.to})` : 'linear-gradient(135deg,#94a3b8,#64748b)' }}>
      {theme ? <span className="text-5xl drop-shadow">{theme.emoji}</span> : <Icon className="h-8 w-8 opacity-80" />}
      {type === 'VIDEO' && <span className="absolute flex h-10 w-10 items-center justify-center rounded-full bg-black/40"><Play className="h-5 w-5 fill-white" /></span>}
      {!url && <span className="absolute bottom-1.5 right-2 rounded bg-black/30 px-1.5 text-[10px] uppercase tracking-wide">{type.toLowerCase()} header</span>}
    </div>
  );
}

/** A WhatsApp message bubble as the recipient will see it. */
export function WaBubble({ m, theme, time = '10:24' }: { m: PreviewMessage; theme?: { from: string; to: string; emoji: string }; time?: string }) {
  const media = m.headerType && ['IMAGE', 'VIDEO', 'DOCUMENT'].includes(m.headerType);
  return (
    <div className="w-full max-w-[290px]">
      <div className="rounded-lg rounded-tl-none bg-white p-1.5 text-[13px] leading-snug text-slate-800 shadow-sm">
        {media && <div className="mb-1.5"><MediaHeader type={m.headerType!} url={m.mediaUrl} theme={theme} /></div>}
        <div className="px-1.5 pb-0.5">
          {m.headerType === 'TEXT' && m.header && <p className="mb-1 font-semibold">{m.header}</p>}
          <WaText text={m.body} />
          {m.footer && <p className="mt-1.5 text-[11px] text-slate-400">{m.footer}</p>}
          <p className="mt-0.5 text-right text-[10px] text-slate-400">{time}</p>
        </div>
      </div>
      {!!m.buttons?.length && (
        <div className="mt-0.5 space-y-0.5">
          {m.buttons.map((b, i) => (
            <div key={i} className="flex items-center justify-center gap-1.5 rounded-lg bg-white py-2 text-[13px] font-medium text-sky-600 shadow-sm">
              {b.type === 'URL' ? <ExternalLink className="h-3.5 w-3.5" /> : b.type === 'PHONE_NUMBER' ? <Phone className="h-3.5 w-3.5" /> : <Reply className="h-3.5 w-3.5" />}
              {b.text}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** 9:16 phone frame with WhatsApp chrome. */
export function PhoneFrame({ children, title = 'Nexora Academy', subtitle = 'Business account', className }: { children: ReactNode; title?: string; subtitle?: string; className?: string }) {
  return (
    <div className={cx('mx-auto flex aspect-[9/16] w-full max-w-[320px] flex-col overflow-hidden rounded-[2rem] border-[6px] border-slate-900 bg-slate-900 shadow-xl', className)}>
      <div className="flex items-center gap-2 bg-[#075e54] px-3 pb-2 pt-3 text-white">
        <div className="flex h-7 w-7 items-center justify-center rounded-full bg-white/20 text-xs font-bold">N</div>
        <div className="min-w-0 leading-tight">
          <p className="truncate text-[13px] font-semibold">{title}</p>
          <p className="text-[10px] opacity-80">{subtitle}</p>
        </div>
      </div>
      <div className="flex-1 overflow-y-auto bg-[#efeae2] p-3" style={{ backgroundImage: 'radial-gradient(rgba(0,0,0,.05) 1px, transparent 1px)', backgroundSize: '14px 14px' }}>
        <p className="mx-auto mb-3 w-fit rounded-md bg-white/80 px-2 py-0.5 text-[10px] uppercase tracking-wide text-slate-500">Today</p>
        {children}
      </div>
    </div>
  );
}

export const PhonePreview = ({ m, theme, className }: { m: PreviewMessage; theme?: { from: string; to: string; emoji: string }; className?: string }) => (
  <PhoneFrame className={className}>
    <WaBubble m={m} theme={theme} />
  </PhoneFrame>
);

// ───────────── Broadcast status bar ─────────────

export interface BStats {
  total: number; sent: number; delivered: number; read: number; replied: number; failed: number; skipped: number; pending: number;
}
/** Languages offered for templates (WhatsApp's codes). English, English (US) and English (UK) are different languages to WhatsApp. */
export const WA_LANGUAGES: [string, string][] = [
  ['en', 'English'], ['en_US', 'English (US)'], ['en_GB', 'English (UK)'], ['ml', 'Malayalam'], ['hi', 'Hindi'], ['ta', 'Tamil'], ['te', 'Telugu'], ['kn', 'Kannada'],
  ['mr', 'Marathi'], ['gu', 'Gujarati'], ['bn', 'Bengali'], ['pa', 'Punjabi'], ['ur', 'Urdu'], ['ar', 'Arabic'],
];
export const languageLabel = (code: string) => WA_LANGUAGES.find(([c]) => c === code)?.[1] ?? code;
/** Options for a language select; keeps a language that is already set but not in the list. */
export const languageOptions = (current?: string, exclude: string[] = []) =>
  [...WA_LANGUAGES.map(([c]) => c), ...(current && !WA_LANGUAGES.some(([c]) => c === current) ? [current] : [])]
    .filter((c) => !exclude.includes(c)).map((c) => ({ value: c, label: languageLabel(c) === c ? c : `${languageLabel(c)} (${c})` }));

export const pct = (n: number, d: number) => (d > 0 ? Math.round((n / d) * 1000) / 10 : 0);

/** Segmented bar: read ▸ delivered ▸ sent ▸ failed ▸ skipped ▸ pending — the whole audience in one glance. */
export function StatusBar({ s, height = 'h-2.5', legend = false, className }: { s?: BStats | null; height?: string; legend?: boolean; className?: string }) {
  if (!s || !s.total)
    return <div className={cx('w-full rounded-full bg-slate-100', height, className)} aria-label="No recipients yet" />;
  const seg = [
    { k: 'Read', n: s.read, c: 'bg-sky-500' },
    { k: 'Delivered', n: s.delivered - s.read, c: 'bg-emerald-500' },
    { k: 'Sent', n: s.sent - s.delivered, c: 'bg-emerald-300' },
    { k: 'Failed', n: s.failed, c: 'bg-rose-500' },
    { k: 'Skipped', n: s.skipped, c: 'bg-slate-300' },
    { k: 'Pending', n: s.pending, c: 'bg-slate-100' },
  ];
  return (
    <div className={className}>
      <div className={cx('flex w-full overflow-hidden rounded-full bg-slate-100', height)} role="img" aria-label={seg.map((x) => `${x.k} ${x.n}`).join(', ')}>
        {seg.map((x) => x.n > 0 && <div key={x.k} className={cx(x.c, 'transition-all duration-700')} style={{ width: `${(x.n / s.total) * 100}%` }} title={`${x.k}: ${num(x.n)}`} />)}
      </div>
      {legend && (
        <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-600">
          {seg.map((x) => (
            <span key={x.k} className="inline-flex items-center gap-1.5">
              <span className={cx('h-2.5 w-2.5 rounded-sm ring-1 ring-inset ring-black/5', x.c)} />
              {x.k} <b className="font-semibold text-slate-800">{num(x.n)}</b>
            </span>
          ))}
          {s.replied > 0 && <span className="inline-flex items-center gap-1.5"><Reply className="h-3 w-3 text-violet-600" />Replied <b className="font-semibold text-slate-800">{num(s.replied)}</b></span>}
        </div>
      )}
    </div>
  );
}

export const progressOf = (s?: BStats | null) => (s && s.total ? Math.round(((s.total - s.pending) / s.total) * 100) : 0);
/** Default for the hourly cap (all campaigns together) until the API has answered; the rest is sent automatically later. */
const HOURLY_LIMIT = 250;
export function useHourlyLimit() {
  return useGet<{ hourlyLimit: number }>('/whatsapp/broadcasts/variables', { retry: false }).data?.hourlyLimit ?? HOURLY_LIMIT;
}
/** TIER_1K → "up to 1K people a day" */
export const dailyLimitLabel = (t: string) => (/UNLIMITED/.test(t) ? 'no daily limit' : `up to ${t.replace('TIER_', '')} people a day`);

/** Minutes to send n messages at `rate`/min under the hourly cap (assuming the hour starts empty). */
export function sendMinutes(n: number, rate: number, hourly = HOURLY_LIMIT) {
  if (n <= 0) return 0;
  const fullHours = Math.ceil(n / hourly) - 1;
  return fullHours * 60 + Math.ceil((n - fullHours * hourly) / Math.max(1, rate));
}
export const fmtMinutes = (min: number) => (min < 60 ? `${min} min` : `${Math.floor(min / 60)} h${min % 60 ? ` ${min % 60} min` : ''}`);

export function eta(s: BStats | undefined, rate: number, hourly = HOURLY_LIMIT) {
  if (!s?.pending) return null;
  return `~${fmtMinutes(sendMinutes(s.pending, rate, hourly))} left`;
}

/** Live strip of broadcasts that are sending, paused or scheduled. Polls every 5 s while anything is active. */
export function ActiveBroadcasts({ compact = false }: { compact?: boolean }) {
  const hourly = useHourlyLimit();
  const q = useGet<{ items: any[] }>('/whatsapp/broadcasts?pageSize=50', { refetchInterval: (query: any) => (query.state.data?.items?.some((b: any) => ['SENDING', 'SCHEDULED', 'PAUSED'].includes(b.status)) ? 5000 : 30_000), retry: false });
  const live = (q.data?.items ?? []).filter((b) => ['SENDING', 'PAUSED', 'SCHEDULED'].includes(b.status));
  if (!live.length) return null;
  if (compact)
    return (
      <div className="space-y-2">
        {live.slice(0, 3).map((b) => (
          <Link key={b.id} to={`/staff/whatsapp/broadcasts/${b.id}`} className="block rounded-lg border border-slate-200 bg-white p-2 hover:border-brand-300">
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="truncate font-medium text-slate-700">{b.name}</span>
              <span className={cx('shrink-0 font-semibold', b.status === 'SENDING' ? 'text-emerald-600' : b.status === 'PAUSED' ? 'text-amber-600' : 'text-indigo-600')}>{b.status === 'SENDING' ? `${progressOf(b.stats)}%` : b.status.toLowerCase()}</span>
            </div>
            <StatusBar s={b.stats} height="h-1.5" className="mt-1.5" />
          </Link>
        ))}
      </div>
    );
  return (
    <div className="mb-5 overflow-hidden rounded-xl border border-emerald-200 bg-gradient-to-r from-emerald-50 to-white">
      {live.map((b) => (
        <Link key={b.id} to={`/staff/whatsapp/broadcasts/${b.id}`} className="flex flex-col gap-2 border-b border-emerald-100 px-4 py-3 last:border-0 hover:bg-emerald-50/60 sm:flex-row sm:items-center sm:gap-4">
          <div className="flex min-w-0 items-center gap-2 sm:w-64">
            <span className={cx('relative flex h-2.5 w-2.5 shrink-0')}>
              {b.status === 'SENDING' && <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-75" />}
              <span className={cx('relative inline-flex h-2.5 w-2.5 rounded-full', b.status === 'SENDING' ? 'bg-emerald-500' : b.status === 'PAUSED' ? 'bg-amber-500' : 'bg-indigo-500')} />
            </span>
            <Radio className="h-4 w-4 shrink-0 text-emerald-700" />
            <span className="truncate text-sm font-semibold text-slate-800">{b.name}</span>
          </div>
          <StatusBar s={b.stats} className="flex-1" />
          <div className="flex shrink-0 items-center gap-3 text-xs text-slate-600 sm:w-72 sm:justify-end">
            {b.status === 'SCHEDULED' ? (
              <span>Scheduled {new Date(b.scheduledAt).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}</span>
            ) : (
              <>
                <span><b className="text-slate-800">{num(b.stats.total - b.stats.pending)}</b> / {num(b.stats.total)} processed</span>
                <span className="font-semibold text-slate-800">{progressOf(b.stats)}%</span>
                <span className={b.status === 'PAUSED' ? 'font-medium text-amber-700' : ''}>{b.status === 'PAUSED' ? 'Paused' : eta(b.stats, b.ratePerMinute, hourly)}</span>
              </>
            )}
          </div>
        </Link>
      ))}
    </div>
  );
}

// ───────────── Vertical slides (template gallery) ─────────────

export interface Slide {
  key: string;
  title: string;
  kicker?: string;
  description?: string;
  message: PreviewMessage;
  theme?: { from: string; to: string; emoji: string };
  badges?: ReactNode;
  actions?: ReactNode;
}

/**
 * Story-style vertical slide viewer: one 9:16 phone preview per slide, snap scrolling,
 * ↑/↓ buttons, keyboard arrows and a dot rail. Works with touch swipes too.
 */
export function VerticalSlides({ slides, height = 'h-[min(78vh,720px)]', start = 0 }: { slides: Slide[]; height?: string; start?: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const [idx, setIdx] = useState(start);
  const go = (i: number) => {
    const el = ref.current;
    if (!el) return;
    const n = Math.max(0, Math.min(slides.length - 1, i));
    el.scrollTo({ top: n * el.clientHeight, behavior: 'smooth' });
  };
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const onScroll = () => setIdx(Math.round(el.scrollTop / Math.max(1, el.clientHeight)));
    el.addEventListener('scroll', onScroll, { passive: true });
    return () => el.removeEventListener('scroll', onScroll);
  }, []);
  useEffect(() => {
    if (ref.current) ref.current.scrollTop = 0;
    setIdx(0);
  }, [slides.length]);
  if (!slides.length) return null;
  return (
    <div className={cx('relative overflow-hidden rounded-2xl bg-slate-950', height)} onKeyDown={(e) => { if (e.key === 'ArrowDown') { e.preventDefault(); go(idx + 1); } if (e.key === 'ArrowUp') { e.preventDefault(); go(idx - 1); } }} tabIndex={0} aria-roledescription="carousel" aria-label="Template slides">
      <div ref={ref} className="h-full snap-y snap-mandatory overflow-y-auto overscroll-contain [scrollbar-width:none]">
        {slides.map((s, i) => (
          <section key={s.key} className="relative grid h-full snap-start snap-always place-items-center px-4 py-6 lg:grid-cols-[1fr_minmax(0,340px)_1fr] lg:gap-8" aria-roledescription="slide" aria-label={`${i + 1} of ${slides.length}: ${s.title}`}>
            <div className="pointer-events-none absolute inset-0 opacity-40" style={{ background: s.theme ? `radial-gradient(60% 50% at 30% 30%, ${s.theme.from}, transparent), radial-gradient(50% 50% at 70% 80%, ${s.theme.to}, transparent)` : undefined }} />
            <div className="relative order-2 hidden max-w-sm self-center text-white lg:order-1 lg:block lg:justify-self-end">
              {s.kicker && <p className="text-xs font-semibold uppercase tracking-widest text-white/60">{s.kicker}</p>}
              <h3 className="mt-1 font-display text-2xl font-bold text-white">{s.title}</h3>
              {s.description && <p className="mt-2 text-sm text-white/70">{s.description}</p>}
              {s.badges && <div className="mt-3 flex flex-wrap gap-1.5">{s.badges}</div>}
            </div>
            <div className="relative order-1 h-full max-h-full w-full lg:order-2">
              <PhoneFrame className="h-full max-h-full w-auto">
                <WaBubble m={s.message} theme={s.theme} />
              </PhoneFrame>
            </div>
            <div className="relative order-3 flex flex-col items-center gap-2 lg:items-start lg:justify-self-start">
              <div className="text-center text-white lg:hidden">
                <p className="font-semibold">{s.title}</p>
                {s.kicker && <p className="text-xs text-white/60">{s.kicker}</p>}
              </div>
              {s.actions}
            </div>
          </section>
        ))}
      </div>
      <div className="absolute right-3 top-1/2 flex -translate-y-1/2 flex-col items-center gap-1.5">
        <button className="rounded-full bg-white/10 p-1.5 text-white hover:bg-white/20 disabled:opacity-30" onClick={() => go(idx - 1)} disabled={idx === 0} aria-label="Previous slide"><ChevronUp className="h-4 w-4" /></button>
        <div className="flex max-h-60 flex-col gap-1 overflow-hidden py-1">
          {slides.map((s, i) => <button key={s.key} onClick={() => go(i)} className={cx('w-1.5 rounded-full transition-all', i === idx ? 'h-5 bg-white' : 'h-1.5 bg-white/40 hover:bg-white/70')} aria-label={`Go to ${s.title}`} />)}
        </div>
        <button className="rounded-full bg-white/10 p-1.5 text-white hover:bg-white/20 disabled:opacity-30" onClick={() => go(idx + 1)} disabled={idx === slides.length - 1} aria-label="Next slide"><ChevronDown className="h-4 w-4" /></button>
        <span className="mt-1 text-[10px] font-medium text-white/60">{idx + 1}/{slides.length}</span>
      </div>
    </div>
  );
}

// ───────────── Media picker ─────────────

/** Upload an image/PDF (public URL WhatsApp can fetch) or paste a link. */
export function MediaField({ type, value, onChange, label = 'Media', hint }: { type: string; value?: string | null; onChange: (url: string) => void; label?: string; hint?: string }) {
  const up = useMut((f: File) => {
    const fd = new FormData();
    fd.append('file', f);
    return api('/whatsapp/media', { body: fd });
  }, { success: 'Media uploaded', onSuccess: (r: any) => onChange(r.url) });
  const accept = type === 'IMAGE' ? 'image/jpeg,image/png' : type === 'DOCUMENT' ? 'application/pdf' : '';
  return (
    <div>
      <label className="label">{label} <span className="font-normal text-slate-500">({type.toLowerCase()})</span></label>
      <div className="flex gap-2">
        <input className="input flex-1" placeholder="https://… public link" value={value ?? ''} onChange={(e) => onChange(e.target.value)} />
        {accept && (
          <label className={cx('btn-secondary cursor-pointer', up.isPending && 'pointer-events-none opacity-60')}>
            {up.isPending ? <Spinner className="h-4 w-4" /> : <Upload className="h-4 w-4" />} Upload
            <input type="file" accept={accept} className="sr-only" onChange={(e) => e.target.files?.[0] && up.mutate(e.target.files[0])} />
          </label>
        )}
      </div>
      {type === 'IMAGE' && value && <img src={value} alt="" className="mt-2 h-24 rounded-lg border border-slate-200 object-cover" />}
      <p className="mt-1 text-xs text-slate-500">{hint ?? ''} {type === 'VIDEO' ? 'Paste a public MP4 link (max 16 MB).' : 'JPG, PNG or PDF. The link must be publicly reachable by WhatsApp.'}</p>
    </div>
  );
}

