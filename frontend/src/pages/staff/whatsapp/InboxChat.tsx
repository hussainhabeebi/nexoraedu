/** Inbox column 3: conversation header, message thread and composer. */
import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { format, isToday, isYesterday } from 'date-fns';
import {
  AlarmClock, AlertCircle, ArrowLeft, Check, CheckCheck, CheckCircle2, ChevronDown, Clock, Download, FileText, Flag, Lock, MailOpen, Paperclip, PanelRightOpen,
  RotateCcw, Send, Smile, Sparkles, StickyNote, UserCheck, X, Zap,
} from 'lucide-react';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import { useGet, useMut } from '@/lib/hooks';
import { Avatar, cx, Modal, Select, Spinner } from '@/components/ui';
import { fillPreview, MediaField, WaBubble, WaText } from '@/components/wa/WaKit';

export const PRIORITIES = [
  { v: 'urgent', label: 'Urgent', c: 'text-rose-600' }, { v: 'high', label: 'High', c: 'text-orange-500' },
  { v: 'medium', label: 'Medium', c: 'text-amber-500' }, { v: 'low', label: 'Low', c: 'text-slate-400' },
];
const EMOJI = '😀 😊 🙂 😉 😍 🤩 🙏 👍 👏 🙌 💪 🤝 👋 🎉 🎓 📚 📝 ✅ ✔️ ❌ ⚠️ ⏰ 📅 📌 📞 💬 📍 💳 🧾 🏆 🌟 ✨ 🔥 🚀 💡 ❤️ 💙 😅 🤔 😇 😎 🥳 📢 🆕 ➡️ ⬇️ 👉'.split(' ');
const DAY = 864e5;

function dayLabel(d: Date) {
  if (isToday(d)) return 'Today';
  if (isYesterday(d)) return 'Yesterday';
  return format(d, 'EEEE, d MMM yyyy');
}

/** WhatsApp 24-hour customer-service window from the last inbound message. */
export function windowState(canReply: boolean | null | undefined, lastIncomingAt?: string | null) {
  const left = lastIncomingAt ? new Date(lastIncomingAt).getTime() + DAY - Date.now() : null;
  const open = canReply ?? (left != null ? left > 0 : false);
  return { open, left: open && left != null && left > 0 ? left : null };
}
function WindowChip({ open, left }: { open: boolean; left: number | null }) {
  if (!open) return <span className="chip whitespace-nowrap bg-rose-50 text-rose-700 ring-1 ring-inset ring-rose-200" title="Free-form replies are blocked by WhatsApp. Use an approved template."><Lock className="h-3 w-3" /> 24h window closed</span>;
  const h = left != null ? Math.floor(left / 3600_000) : null;
  const m = left != null ? Math.floor((left % 3600_000) / 60_000) : null;
  return <span className={cx('chip whitespace-nowrap ring-1 ring-inset', h != null && h < 2 ? 'bg-amber-50 text-amber-700 ring-amber-200' : 'bg-emerald-50 text-emerald-700 ring-emerald-200')} title="You can send free-form messages until the window closes."><Clock className="h-3 w-3" /> {h != null ? `Window closes in ${h}h ${m}m` : 'Reply window open'}</span>;
}

function Dropdown({ label, icon, children, align = 'right' }: { label: React.ReactNode; icon?: React.ReactNode; children: (close: () => void) => React.ReactNode; align?: 'left' | 'right' }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const h = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener('mousedown', h);
    return () => document.removeEventListener('mousedown', h);
  }, [open]);
  return (
    <div className="relative" ref={ref}>
      <button className="btn-ghost btn-sm gap-1" onClick={() => setOpen((v) => !v)} aria-expanded={open}>{icon}{label}<ChevronDown className="h-3 w-3 opacity-60" /></button>
      {open && <div className={cx('absolute z-30 mt-1 max-h-80 min-w-[200px] overflow-y-auto rounded-xl border border-slate-200 bg-white p-1 shadow-lg', align === 'right' ? 'right-0' : 'left-0')}>{children(() => setOpen(false))}</div>}
    </div>
  );
}
const MenuItem = ({ onClick, children, active }: { onClick: () => void; children: React.ReactNode; active?: boolean }) => (
  <button className={cx('flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm hover:bg-slate-50', active && 'bg-brand-50 text-brand-700')} onClick={onClick}>{children}</button>
);

function Attachment({ a, mine, onMedia }: { a: any; mine: boolean; onMedia?: () => void }) {
  if (a.type === 'image') return <a href={a.url} target="_blank" rel="noreferrer" className="mb-1 block overflow-hidden rounded-md"><img src={a.thumb || a.url} alt={a.name} className="max-h-64 w-full object-cover" onLoad={onMedia} /></a>;
  if (a.type === 'video') return <video src={a.url} controls className="mb-1 max-h-64 w-full rounded-md bg-black" preload="metadata" onLoadedMetadata={onMedia} />;
  if (a.type === 'audio') return <audio src={a.url} controls className="mb-1 w-64 max-w-full" preload="metadata" />;
  if (a.type === 'location') return <a href={a.url} target="_blank" rel="noreferrer" className="mb-1 block text-xs underline">📍 Shared location</a>;
  return (
    <a href={a.url} target="_blank" rel="noreferrer" className={cx('mb-1 flex items-center gap-2 rounded-md p-2 text-xs', mine ? 'bg-emerald-100/70' : 'bg-slate-100')}>
      <FileText className="h-6 w-6 shrink-0 text-rose-500" /><span className="min-w-0 flex-1 truncate font-medium">{a.name}</span><Download className="h-4 w-4 shrink-0 text-slate-500" />
    </a>
  );
}

function Ticks({ m }: { m: any }) {
  if (m.status === 'failed') return <span title={m.error || 'Not delivered'}><AlertCircle className="h-3.5 w-3.5 text-rose-600" /></span>;
  if (m.status === 'read') return <CheckCheck className="h-3.5 w-3.5 text-sky-500" aria-label="Read" />;
  if (m.status === 'delivered') return <CheckCheck className="h-3.5 w-3.5" aria-label="Delivered" />;
  if (m.status === 'progress') return <Clock className="h-3 w-3" aria-label="Sending" />;
  return <Check className="h-3.5 w-3.5" aria-label="Sent" />;
}

export default function InboxChat({ conv, overview, onShowDetails, onOpenContact, onBack, onChanged }: {
  conv: any; overview: any; onShowDetails: () => void; onOpenContact: () => void; onBack: () => void; onChanged: () => void;
}) {
  const qc = useQueryClient();
  const path = `/whatsapp/conversations/${conv.id}/messages`;
  const msgs = useQuery<any>({ queryKey: [path], queryFn: () => api(path), refetchInterval: 5000, retry: false });
  const [older, setOlder] = useState<any[]>([]);
  const [noMore, setNoMore] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);

  const all = useMemo(() => {
    const map = new Map<number, any>();
    [...older, ...(msgs.data?.items ?? [])].forEach((m) => map.set(m.id, m));
    return [...map.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id - b.id);
  }, [older, msgs.data]);
  const lastIncomingAt = useMemo(() => [...all].reverse().find((m) => m.type === 'incoming')?.createdAt ?? msgs.data?.lastIncomingAt, [all, msgs.data]);
  const win = windowState(conv.canReply, lastIncomingAt);

  // Stick to the bottom on new messages (and when images finish loading) unless the agent scrolled up to read history.
  const stick = () => {
    const el = scroller.current;
    if (el && atBottom.current) el.scrollTop = el.scrollHeight;
  };
  useEffect(stick, [all.length]);
  // Mark as read when opened.
  useEffect(() => {
    if (conv.unread > 0) api(`/whatsapp/conversations/${conv.id}/read`, { body: {} }).then(onChanged).catch(() => undefined);
  }, [conv.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const loadOlder = async () => {
    const first = all[0];
    if (!first) return;
    setLoadingOlder(true);
    const el = scroller.current;
    const prevH = el?.scrollHeight ?? 0;
    try {
      const r = await api(`${path}?before=${first.id}`);
      if (!r.items.length) setNoMore(true);
      setOlder((o) => [...r.items, ...o]);
      requestAnimationFrame(() => el && (el.scrollTop = el.scrollHeight - prevH));
    } finally {
      setLoadingOlder(false);
    }
  };

  const post = (p: string, body: any, success?: string) => api(`/whatsapp/conversations/${conv.id}/${p}`, { body }).then(() => { if (success) toast.success(success); onChanged(); }).catch((e) => toast.error(e.message));
  const me = overview?.me;
  const groups = useMemo(() => {
    const out: { day: string; items: any[] }[] = [];
    for (const m of all) {
      const d = dayLabel(new Date(m.createdAt));
      if (out[out.length - 1]?.day !== d) out.push({ day: d, items: [] });
      out[out.length - 1].items.push(m);
    }
    return out;
  }, [all]);
  const name = conv.contact.name || conv.contact.phone || 'Unknown';

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex flex-wrap items-center gap-x-2 gap-y-1.5 border-b border-slate-200 bg-white px-3 py-2">
        <button className="btn-ghost p-1.5 lg:hidden" onClick={onBack} aria-label="Back to conversations"><ArrowLeft className="h-4 w-4" /></button>
        <button className="shrink-0 rounded-full focus-visible:ring-2 focus-visible:ring-brand-500" onClick={onOpenContact} aria-label={`Open contact details for ${name}`}><Avatar name={name} src={conv.contact.thumbnail} size="sm" /></button>
        <div className="min-w-[180px] flex-1">
          <button className="block max-w-full truncate text-left font-semibold leading-tight hover:text-brand-700 hover:underline" onClick={onOpenContact} title="Open contact details">{name}</button>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 whitespace-nowrap text-xs text-slate-500">
            <span className="font-mono">{conv.contact.phone}</span>
            <WindowChip {...win} />
          </div>
        </div>
        <div className="ml-auto flex flex-wrap items-center gap-0.5">
          <Dropdown label={<span className="hidden max-w-[110px] truncate 2xl:inline">{conv.assignee?.name ?? 'Unassigned'}</span>} icon={<UserCheck className="h-4 w-4" />}>
            {(close) => <>
              {me && <MenuItem onClick={() => { close(); post('assign', { self: true }, 'Assigned to you'); }}><UserCheck className="h-4 w-4 text-brand-600" /> Assign to me</MenuItem>}
              <MenuItem onClick={() => { close(); post('assign', { assigneeId: null }, 'Unassigned'); }}><X className="h-4 w-4" /> Unassign</MenuItem>
              <div className="my-1 border-t border-slate-100" />
              {(overview?.agents ?? []).map((a: any) => <MenuItem key={a.id} active={conv.assignee?.id === a.id} onClick={() => { close(); post('assign', { assigneeId: a.id }, `Assigned to ${a.name}`); }}><span className={cx('h-2 w-2 rounded-full', a.availability === 'online' ? 'bg-emerald-500' : a.availability === 'busy' ? 'bg-amber-500' : 'bg-slate-300')} />{a.name}</MenuItem>)}
            </>}
          </Dropdown>
          <Dropdown label="" icon={<Flag className={cx('h-4 w-4', PRIORITIES.find((p) => p.v === conv.priority)?.c)} />}>
            {(close) => <>
              {PRIORITIES.map((p) => <MenuItem key={p.v} active={conv.priority === p.v} onClick={() => { close(); post('priority', { priority: p.v }, `Priority: ${p.label}`); }}><Flag className={cx('h-4 w-4', p.c)} /> {p.label}</MenuItem>)}
              <MenuItem onClick={() => { close(); post('priority', { priority: null }); }}><X className="h-4 w-4" /> No priority</MenuItem>
            </>}
          </Dropdown>
          {conv.status !== 'resolved' && (
            <Dropdown label="" icon={<AlarmClock className="h-4 w-4" />}>
              {(close) => {
                const snooze = (d: Date, l: string) => { close(); post('status', { status: 'snoozed', snoozedUntil: d.toISOString() }, `Snoozed until ${l}`); };
                const tomorrow = new Date(); tomorrow.setDate(tomorrow.getDate() + 1); tomorrow.setHours(9, 0, 0, 0);
                const week = new Date(); week.setDate(week.getDate() + ((8 - week.getDay()) % 7 || 7)); week.setHours(9, 0, 0, 0);
                return <>
                  <p className="px-3 py-1.5 text-xs font-semibold uppercase text-slate-400">Snooze until</p>
                  <MenuItem onClick={() => snooze(new Date(Date.now() + 3600_000), 'in 1 hour')}>In 1 hour</MenuItem>
                  <MenuItem onClick={() => snooze(new Date(Date.now() + 4 * 3600_000), 'in 4 hours')}>In 4 hours</MenuItem>
                  <MenuItem onClick={() => snooze(tomorrow, 'tomorrow 9 AM')}>Tomorrow, 9 AM</MenuItem>
                  <MenuItem onClick={() => snooze(week, 'next Monday')}>Next Monday, 9 AM</MenuItem>
                </>;
              }}
            </Dropdown>
          )}
          <button className="btn-ghost btn-sm" title="Mark as unread" onClick={() => post('unread', {}, 'Marked as unread')}><MailOpen className="h-4 w-4" /></button>
          {conv.status !== 'resolved'
            ? <button className="btn-success btn-sm" onClick={() => post('status', { status: 'resolved' }, 'Conversation resolved')}><CheckCircle2 className="h-4 w-4" /> <span className="hidden sm:inline">Resolve</span></button>
            : <button className="btn-secondary btn-sm" onClick={() => post('status', { status: 'open' }, 'Conversation reopened')}><RotateCcw className="h-4 w-4" /> Reopen</button>}
          {/* On wide screens the details open by hovering the right edge instead. */}
          <button className="btn-ghost btn-sm xl:hidden" onClick={onShowDetails} title="Show contact details"><PanelRightOpen className="h-4 w-4" /></button>
        </div>
      </header>

      <div ref={scroller} onScroll={(e) => { const el = e.currentTarget; atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80; }}
        className="min-h-0 flex-1 overflow-y-auto bg-[#efeae2] px-3 py-4 sm:px-6" style={{ backgroundImage: 'radial-gradient(rgba(0,0,0,.04) 1px, transparent 1px)', backgroundSize: '16px 16px' }}>
        {msgs.isLoading && <Spinner className="mx-auto" />}
        {msgs.error && <p className="mx-auto max-w-md rounded-lg bg-white/90 p-3 text-sm text-rose-700">{(msgs.error as Error).message}</p>}
        {msgs.data?.hasMore && !noMore && all.length > 0 && (
          <div className="mb-3 text-center"><button className="rounded-full bg-white/90 px-3 py-1 text-xs font-medium text-slate-600 shadow-sm hover:bg-white" onClick={loadOlder} disabled={loadingOlder}>{loadingOlder ? 'Loading…' : 'Load earlier messages'}</button></div>
        )}
        {groups.map((g) => (
          <Fragment key={g.day}>
            <p className="sticky top-0 z-10 mx-auto my-3 w-fit rounded-md bg-white/90 px-2.5 py-0.5 text-[11px] font-medium text-slate-500 shadow-sm">{g.day}</p>
            <div className="space-y-1.5">
              {g.items.map((m) => {
                if (m.type === 'activity') return <p key={m.id} className="mx-auto w-fit max-w-[80%] rounded-md bg-slate-200/70 px-2.5 py-1 text-center text-[11px] text-slate-600">{m.content}</p>;
                const mine = m.type !== 'incoming';
                return (
                  <div key={m.id} className={cx('flex', mine ? 'justify-end' : 'justify-start')}>
                    <div className={cx('max-w-[78%] rounded-lg px-2.5 py-1.5 text-sm shadow-sm', m.private ? 'bg-amber-100 ring-1 ring-amber-200' : mine ? 'rounded-tr-none bg-[#d9fdd3]' : 'rounded-tl-none bg-white', m.status === 'failed' && 'ring-1 ring-rose-300')}>
                      {m.private && <p className="mb-0.5 flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wide text-amber-700"><StickyNote className="h-3 w-3" /> Private note · {m.sender?.name}</p>}
                      {m.isTemplate && <p className="mb-0.5 flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wide text-emerald-700"><Sparkles className="h-3 w-3" /> Template</p>}
                      {m.attachments?.map((a: any) => <Attachment key={a.id ?? a.url} a={a} mine={mine} onMedia={stick} />)}
                      {m.content && <WaText text={m.content} />}
                      <p className="mt-0.5 flex items-center justify-end gap-1 text-[10px] text-slate-500">
                        {mine && !m.private && m.sender?.name && <span className="max-w-[120px] truncate">{m.sender.name} ·</span>}
                        {format(new Date(m.createdAt), 'h:mm a')}
                        {mine && !m.private && <Ticks m={m} />}
                      </p>
                      {m.status === 'failed' && m.error && <p className="mt-0.5 text-[11px] text-rose-700">{m.error}</p>}
                    </div>
                  </div>
                );
              })}
            </div>
          </Fragment>
        ))}
        {msgs.data && !all.length && <p className="mx-auto mt-16 w-fit rounded-lg bg-white/90 px-4 py-2 text-sm text-slate-600">No messages yet.</p>}
      </div>

      <Composer conv={conv} windowOpen={win.open} onSent={() => { atBottom.current = true; qc.invalidateQueries({ queryKey: [path] }); onChanged(); }} />
    </div>
  );
}

// ───────────── Composer ─────────────

function Composer({ conv, windowOpen, onSent }: { conv: any; windowOpen: boolean; onSent: () => void }) {
  const [mode, setMode] = useState<'reply' | 'note'>('reply');
  const [text, setText] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  const [emoji, setEmoji] = useState(false);
  const [cannedOpen, setCannedOpen] = useState(false);
  const [cannedIdx, setCannedIdx] = useState(0);
  const [tplOpen, setTplOpen] = useState(false);
  const ta = useRef<HTMLTextAreaElement>(null);
  const canned = useGet<{ items: any[] }>('/whatsapp/canned-responses', { staleTime: 60_000, retry: false });
  const firstName = (conv.contact.name || '').split(' ')[0];

  useEffect(() => { setText(''); setFiles([]); setMode('reply'); }, [conv.id]);
  useEffect(() => {
    const el = ta.current;
    if (el) { el.style.height = 'auto'; el.style.height = `${Math.min(el.scrollHeight, 180)}px`; }
  }, [text]);

  const slash = text.startsWith('/') && !text.includes(' ') ? text.slice(1).toLowerCase() : null;
  const cannedList = (canned.data?.items ?? []).filter((c) => slash === null || c.shortCode.toLowerCase().includes(slash) || c.content.toLowerCase().includes(slash)).slice(0, 8);
  const showCanned = (slash !== null || cannedOpen) && cannedList.length > 0;
  const pickCanned = (c: any) => { setText(c.content.replace(/\{\{\s*(contact\.)?(first_?name|name)\s*\}\}/gi, firstName)); setCannedOpen(false); ta.current?.focus(); };

  const blocked = mode === 'reply' && !windowOpen;
  const send = useMut(async () => {
    if (files.length) {
      const fd = new FormData();
      fd.append('content', text);
      fd.append('private', String(mode === 'note'));
      files.forEach((f) => fd.append('attachments', f));
      return api(`/whatsapp/conversations/${conv.id}/messages`, { body: fd });
    }
    return api(`/whatsapp/conversations/${conv.id}/messages`, { body: { content: text, private: mode === 'note' } });
  }, { onSuccess: () => { setText(''); setFiles([]); onSent(); } });
  const submit = () => { if ((text.trim() || files.length) && !blocked && !send.isPending) send.mutate(undefined); };

  return (
    <div className={cx('border-t border-slate-200 p-2.5', mode === 'note' ? 'bg-amber-50' : 'bg-white')}>
      {blocked && (
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">
          <span className="flex items-center gap-1.5"><Lock className="h-3.5 w-3.5" /> The 24-hour window is closed. WhatsApp only allows an approved template until the contact replies.</span>
          <button className="btn-sm btn bg-rose-600 text-white hover:bg-rose-700" onClick={() => setTplOpen(true)}><Sparkles className="h-3.5 w-3.5" /> Send template</button>
        </div>
      )}
      <div className="mb-1.5 flex items-center gap-1">
        {(['reply', 'note'] as const).map((m) => (
          <button key={m} onClick={() => setMode(m)} className={cx('rounded-md px-2.5 py-1 text-xs font-semibold', mode === m ? (m === 'note' ? 'bg-amber-200 text-amber-900' : 'bg-slate-900 text-white') : 'text-slate-500 hover:bg-slate-100')}>
            {m === 'reply' ? 'Reply' : <span className="inline-flex items-center gap-1"><StickyNote className="h-3 w-3" /> Private note</span>}
          </button>
        ))}
        <span className="ml-auto hidden text-[11px] text-slate-400 sm:inline">Enter to send · Shift+Enter new line · / for quick replies</span>
      </div>
      {!!files.length && (
        <div className="mb-2 flex flex-wrap gap-2">
          {files.map((f, i) => (
            <span key={i} className="flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white py-1 pl-1 pr-2 text-xs">
              {f.type.startsWith('image/') ? <img src={URL.createObjectURL(f)} alt="" className="h-8 w-8 rounded object-cover" /> : <FileText className="h-6 w-6 text-slate-400" />}
              <span className="max-w-[140px] truncate">{f.name}</span><span className="text-slate-400">{(f.size / 1024 / 1024).toFixed(1)} MB</span>
              <button onClick={() => setFiles(files.filter((_, j) => j !== i))} aria-label={`Remove ${f.name}`}><X className="h-3.5 w-3.5 text-slate-400 hover:text-rose-600" /></button>
            </span>
          ))}
        </div>
      )}
      <div className="relative">
        {showCanned && (
          <div className="absolute bottom-full left-0 z-20 mb-1 w-full max-w-md overflow-hidden rounded-xl border border-slate-200 bg-white shadow-lg" role="listbox">
            <p className="border-b border-slate-100 px-3 py-1.5 text-[11px] font-semibold uppercase text-slate-400">Quick replies</p>
            {cannedList.map((c, i) => (
              <button key={c.id} role="option" aria-selected={i === cannedIdx} className={cx('block w-full px-3 py-2 text-left hover:bg-slate-50', i === cannedIdx && 'bg-brand-50')} onMouseDown={(e) => { e.preventDefault(); pickCanned(c); }}>
                <span className="font-mono text-xs font-semibold text-brand-700">/{c.shortCode}</span>
                <span className="block truncate text-xs text-slate-600">{c.content}</span>
              </button>
            ))}
          </div>
        )}
        {emoji && (
          <div className="absolute bottom-full left-0 z-20 mb-1 grid w-72 grid-cols-8 gap-0.5 rounded-xl border border-slate-200 bg-white p-2 shadow-lg">
            {EMOJI.map((e) => <button key={e} className="rounded p-1 text-lg hover:bg-slate-100" onClick={() => { setText((t) => t + e); setEmoji(false); ta.current?.focus(); }}>{e}</button>)}
          </div>
        )}
        <div className={cx('flex items-end gap-1 rounded-xl border bg-white p-1', mode === 'note' ? 'border-amber-300' : 'border-slate-300', 'focus-within:border-brand-500 focus-within:ring-1 focus-within:ring-brand-500')}>
          <button className="btn-ghost h-9 w-9 p-0" onClick={() => setEmoji((v) => !v)} aria-label="Emoji"><Smile className="h-5 w-5" /></button>
          <label className="btn-ghost h-9 w-9 cursor-pointer p-0" aria-label="Attach files">
            <Paperclip className="h-5 w-5" />
            <input type="file" multiple className="sr-only" accept="image/*,video/mp4,audio/*,application/pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt" onChange={(e) => { const fs = Array.from(e.target.files ?? []); if (fs.some((f) => f.size > 16 * 1024 * 1024)) toast.error('Files must be 16 MB or smaller.'); setFiles((x) => [...x, ...fs.filter((f) => f.size <= 16 * 1024 * 1024)].slice(0, 5)); e.target.value = ''; }} />
          </label>
          <button className="btn-ghost h-9 w-9 p-0" onClick={() => { setCannedOpen((v) => !v); setCannedIdx(0); }} aria-label="Quick replies" title="Quick replies"><Zap className="h-5 w-5" /></button>
          <textarea
            ref={ta}
            rows={1}
            className="max-h-[180px] min-h-[36px] flex-1 resize-none border-0 bg-transparent px-1 py-2 text-sm focus:ring-0 disabled:cursor-not-allowed"
            placeholder={blocked ? 'Free-form replies are blocked — send a template or write a private note' : mode === 'note' ? 'Private note — only your team sees this' : 'Type a WhatsApp message…'}
            value={text}
            disabled={blocked}
            aria-label="Message"
            onChange={(e) => { setText(e.target.value); setCannedIdx(0); }}
            onKeyDown={(e) => {
              if (showCanned && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) { e.preventDefault(); setCannedIdx((i) => (i + (e.key === 'ArrowDown' ? 1 : cannedList.length - 1)) % cannedList.length); return; }
              if (showCanned && (e.key === 'Enter' || e.key === 'Tab')) { e.preventDefault(); pickCanned(cannedList[cannedIdx]); return; }
              if (e.key === 'Escape') { setCannedOpen(false); setEmoji(false); }
              if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submit(); }
            }}
          />
          <button className="btn-ghost h-9 px-2 text-xs font-semibold text-emerald-700" onClick={() => setTplOpen(true)} title="Send an approved WhatsApp template"><Sparkles className="h-4 w-4" /> <span className="hidden sm:inline">Template</span></button>
          <button className={cx('h-9 w-9 rounded-lg p-0', mode === 'note' ? 'btn bg-amber-500 text-white hover:bg-amber-600' : 'btn-success')} disabled={blocked || send.isPending || (!text.trim() && !files.length)} onClick={submit} aria-label={mode === 'note' ? 'Add note' : 'Send'}>
            {send.isPending ? <Spinner className="h-4 w-4 text-white" /> : <Send className="h-4 w-4" />}
          </button>
        </div>
      </div>
      <TemplateSender open={tplOpen} onClose={() => setTplOpen(false)} conv={conv} onSent={onSent} />
    </div>
  );
}

/** Send an approved template (with media header and variables) into the open conversation. */
function TemplateSender({ open, onClose, conv, onSent }: { open: boolean; onClose: () => void; conv: any; onSent: () => void }) {
  const list = useGet<{ items: any[] }>(open ? '/whatsapp/templates' : null);
  const [key, setKey] = useState('');
  const [params, setParams] = useState<string[]>([]);
  const [media, setMedia] = useState('');
  const t = list.data?.items.find((x) => `${x.name}|${x.language}` === key);
  const firstName = (conv.contact.name || '').split(' ')[0];
  useEffect(() => { if (t) { setParams(Array.from({ length: t.paramCount }, (_, i) => (i === 0 ? firstName : ''))); setMedia(t.headerMediaUrl ?? ''); } }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  const body = t ? fillPreview(t.body, params) : '';
  const needsMedia = t && ['IMAGE', 'VIDEO', 'DOCUMENT'].includes(t.headerType);
  const send = useMut(() => api(`/whatsapp/conversations/${conv.id}/messages`, {
    body: { content: body, template: { name: t.name, language: t.language, category: t.category, params, ...(needsMedia && media && { media: { type: t.headerType, url: media } }) } },
  }), { success: 'Template sent', onSuccess: () => { onClose(); setKey(''); onSent(); } });
  const ready = t && params.every((p) => p.trim()) && (!needsMedia || media);
  return (
    <Modal open={open} onClose={onClose} title="Send a WhatsApp template" size="lg" footer={<><button className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-success" disabled={!ready || send.isPending} onClick={() => send.mutate(undefined)}><Send className="h-4 w-4" /> Send template</button></>}>
      <div className="grid gap-5 md:grid-cols-[1fr_260px]">
        <div className="space-y-3">
          <Select label="Approved template" value={key} onChange={(e) => setKey(e.target.value)} placeholder={list.isLoading ? 'Loading…' : list.data?.items.length ? 'Choose…' : 'No approved templates'} options={(list.data?.items ?? []).map((x) => ({ value: `${x.name}|${x.language}`, label: `${x.name} · ${x.language}` }))} />
          {needsMedia && <MediaField type={t.headerType} value={media} onChange={setMedia} label="Header media" />}
          {params.map((p, i) => <label key={i} className="block"><span className="label">{`{{${i + 1}}}`}</span><input className="input" value={p} onChange={(e) => { const n = [...params]; n[i] = e.target.value; setParams(n); }} /></label>)}
          {!list.data?.items.length && !list.isLoading && <p className="text-sm text-slate-500">Sync templates from WhatsApp under <Link className="link" to="/staff/whatsapp/broadcasts?tab=templates">Broadcasts → My templates</Link>.</p>}
        </div>
        <div className="rounded-xl bg-[#efeae2] p-3">{t ? <WaBubble m={{ headerType: t.headerType, header: t.header, mediaUrl: media, body, footer: t.footer, buttons: t.buttons }} /> : <p className="p-6 text-center text-xs text-slate-500">Preview</p>}</div>
      </div>
    </Modal>
  );
}
