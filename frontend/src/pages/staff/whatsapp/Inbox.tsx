/**
 * WhatsApp inbox — 4-column workspace on the connected Chatwoot WhatsApp number.
 *   1. Folders: connection, Mine / Unassigned / All, status, labels, broadcasting
 *   2. Conversation list: search, sort, unread, labels, priority, CRM badges
 *   3. Chat thread + composer
 *   4. Contact & CRM context (opens on hover)
 * Working in the list or chat tucks the left menus (staff sidebar + folders) into icon rails that open on hover.
 */
import { useEffect, useMemo, useState } from 'react';
import { Link, useOutletContext, useSearchParams } from 'react-router-dom';
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { format, isToday, isYesterday } from 'date-fns';
import {
  AlarmClock, Archive, Check, CheckCircle2, CircleDot, Clock, ExternalLink, Flag, Inbox as InboxIcon, Library, MessageCircle, Megaphone, PanelRightOpen, Paperclip, Plus, Search, Settings2, StickyNote, User, Users, Wifi, WifiOff,
} from 'lucide-react';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { useGet } from '@/lib/hooks';
import { useHoverOpen } from '@/lib/useHoverOpen';
import type { StaffOutletContext } from '@/components/StaffLayout';
import { Avatar, cx, Empty, PageLoader, Spinner, useDebounced } from '@/components/ui';
import { ActiveBroadcasts } from '@/components/wa/WaKit';
import InboxChat, { PRIORITIES } from './InboxChat';
import InboxContext from './InboxContext';
import ContactSheet from './ContactSheet';

type Assignee = 'mine' | 'unassigned' | 'all';
type Status = 'open' | 'pending' | 'snoozed' | 'resolved' | 'all';
const STATUSES: { k: Status; label: string; icon: any }[] = [
  { k: 'open', label: 'Open', icon: CircleDot }, { k: 'pending', label: 'Pending', icon: Clock }, { k: 'snoozed', label: 'Snoozed', icon: AlarmClock },
  { k: 'resolved', label: 'Resolved', icon: CheckCircle2 }, { k: 'all', label: 'All', icon: Archive },
];
const SORTS = [
  { v: 'last_activity_at_desc', label: 'Latest activity' }, { v: 'created_at_desc', label: 'Newest first' },
  { v: 'priority_desc', label: 'Priority' }, { v: 'waiting_since_asc', label: 'Waiting longest' },
];

const LIST_MIN = 260, LIST_MAX = 480, LIST_DEFAULT = 330;

const shortTime = (v?: string | null) => {
  if (!v) return '';
  const d = new Date(v);
  return isToday(d) ? format(d, 'h:mm a') : isYesterday(d) ? 'Yesterday' : format(d, 'dd/MM/yy');
};

export default function Inbox() {
  const { can } = useAuth();
  const qc = useQueryClient();
  const [sp, setSp] = useSearchParams();
  const cfg = useGet<any>('/whatsapp/config');
  const ov = useGet<any>(cfg.data?.enabled ? '/whatsapp/overview' : null, { staleTime: 60_000, retry: false });
  const [assignee, setAssignee] = useState<Assignee>('all');
  const [status, setStatus] = useState<Status>('open');
  const [label, setLabel] = useState('');
  const [sort, setSort] = useState('last_activity_at_desc');
  const [q, setQ] = useState('');
  const dq = useDebounced(q.trim(), 400);
  const { menusHidden, setMenusHidden } = useOutletContext<StaffOutletContext>();
  const folders = useHoverOpen<HTMLDivElement>();
  const details = useHoverOpen<HTMLElement>();
  const rail = menusHidden && !folders.open;
  // Not for dropdowns: moving the page under an open native select would misplace its options.
  const tuckMenus = (e: React.MouseEvent) => { if (!(e.target as Element).closest('select')) setMenusHidden(true); };
  const [drawer, setDrawer] = useState(false);
  const [sheet, setSheet] = useState(false);
  // Drag the list's right edge to resize it (remembered in this browser; double-click resets).
  const [listW, setListW] = useState(() => { try { return Math.min(LIST_MAX, Math.max(LIST_MIN, Number(localStorage.getItem('nx.inbox.listW')) || LIST_DEFAULT)); } catch { return LIST_DEFAULT; } });
  const saveListW = (w: number) => { setListW(w); try { localStorage.setItem('nx.inbox.listW', String(w)); } catch { /* private mode */ } };
  const startResize = (e: React.PointerEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const x0 = e.clientX, w0 = listW;
    let w = w0;
    const move = (ev: PointerEvent) => { w = Math.min(LIST_MAX, Math.max(LIST_MIN, w0 + ev.clientX - x0)); setListW(w); };
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); document.body.style.removeProperty('cursor'); document.body.style.removeProperty('user-select'); saveListW(w); };
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };
  const [newLabel, setNewLabel] = useState<string | null>(null);
  const activeId = Number(sp.get('c')) || null;
  const setActive = (id: number | null) => setSp(id ? { c: String(id) } : {}, { replace: false });

  const base = `/whatsapp/conversations?status=${status}&assignee=${assignee}&sort=${sort}${label ? `&label=${encodeURIComponent(label)}` : ''}${dq ? `&q=${encodeURIComponent(dq)}` : ''}`;
  const list = useInfiniteQuery({
    queryKey: [base],
    enabled: !!cfg.data?.enabled,
    initialPageParam: 1,
    queryFn: ({ pageParam }) => api<any>(`${base}&page=${pageParam}`),
    getNextPageParam: (last, pages) => (last.hasMore ? pages.length + 1 : undefined),
    refetchInterval: 10_000,
    retry: false,
  });
  const items: any[] = useMemo(() => {
    const seen = new Set<number>();
    return (list.data?.pages ?? []).flatMap((p) => p.items).filter((c) => !seen.has(c.id) && seen.add(c.id));
  }, [list.data]);
  const counts = list.data?.pages[0]?.counts ?? {};
  const agentLinked = list.data?.pages[0]?.agentLinked ?? true;
  // Deep link (?c=) to a conversation that isn't in the current folder.
  const direct = useGet<any>(activeId && !items.some((c) => c.id === activeId) && !list.isLoading ? `/whatsapp/conversations/${activeId}` : null, { retry: false });
  const active = items.find((c) => c.id === activeId) ?? direct.data ?? null;
  // Laptop screens: opening a chat (also from a link) tucks the menus away so the chat keeps a readable width.
  useEffect(() => { if (activeId && window.matchMedia('(min-width: 1024px) and (max-width: 1439px)').matches) setMenusHidden(true); }, [activeId, setMenusHidden]);
  const refresh = () => qc.invalidateQueries({ predicate: (x) => String(x.queryKey[0]).startsWith('/whatsapp/conversations') || String(x.queryKey[0]).startsWith('/whatsapp/overview') });

  if (cfg.isLoading) return <PageLoader />;
  if (!cfg.data?.enabled)
    return (
      <div className="card"><Empty icon={<Settings2 className="h-6 w-6" />} title="Connect your WhatsApp number" hint="WhatsApp messaging runs through your Chatwoot WhatsApp inbox (app.aiingo.com). Add the account ID, inbox ID and API access token to start." action={can('settings:manage') && <Link to="/staff/settings/whatsapp" className="btn-primary">Open WhatsApp settings</Link>} /></div>
    );

  const o = ov.data;
  const labels: any[] = o?.labels ?? [];
  const folderTitle = `${assignee === 'mine' ? 'Mine' : assignee === 'unassigned' ? 'Unassigned' : 'All conversations'}${label ? ` · #${label}` : ''}`;
  const createLabel = () => api('/whatsapp/labels', { body: { title: newLabel, color: ['#4f46e5', '#0ea5e9', '#22c55e', '#f59e0b', '#ef4444', '#a855f7', '#14b8a6'][labels.length % 7] } })
    .then(() => { toast.success('Label created'); setNewLabel(null); qc.invalidateQueries({ queryKey: ['/whatsapp/overview'] }); })
    .catch((e) => toast.error(e.message));

  const Folder = ({ on, onClick, icon: Icon, children, count, color }: { on: boolean; onClick: () => void; icon?: any; children: React.ReactNode; count?: number; color?: string }) => (
    <button onClick={onClick} className={cx('flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-sm transition', on ? 'bg-brand-50 font-semibold text-brand-800' : 'text-slate-600 hover:bg-slate-100')}>
      {color ? <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: color }} /> : Icon && <Icon className="h-4 w-4 shrink-0" />}
      <span className="fold min-w-0 flex-1 truncate text-left transition-opacity">{children}</span>
      {count != null && count > 0 && <span className="fold rounded-full bg-slate-200/80 px-1.5 text-[11px] font-medium text-slate-600">{count}</span>}
    </button>
  );

  return (
    <div className="-mx-4 -my-6 sm:-mx-6 lg:-mx-8">
      <div className={cx(
        'grid h-[calc(100dvh-4rem)] min-h-[560px] overflow-hidden border-slate-200 bg-white transition-[grid-template-columns] duration-200 lg:grid-cols-[var(--list-w)_minmax(0,1fr)]',
        menusHidden
          ? active ? 'xl:grid-cols-[56px_var(--list-w)_minmax(0,1fr)_40px]' : 'xl:grid-cols-[56px_var(--list-w)_minmax(0,1fr)]'
          : active ? 'xl:grid-cols-[230px_var(--list-w)_minmax(0,1fr)_40px]' : 'xl:grid-cols-[230px_var(--list-w)_minmax(0,1fr)]',
      )} style={{ '--list-w': `${listW}px` } as React.CSSProperties}>
        {/* ── Column 1: folders ── */}
        <div ref={folders.ref} {...folders.handlers} className="relative z-10 hidden min-h-0 xl:block">
        <div className={cx('absolute inset-y-0 left-0 overflow-hidden border-r border-slate-200 bg-slate-50 transition-[width] duration-200', rail ? 'w-14' : 'w-[230px]', menusHidden && folders.open && 'shadow-xl')}>
        <nav className={cx('flex h-full w-[229px] flex-col overflow-y-auto', rail && '[&_.fold]:opacity-0')} aria-label="Inbox folders">
          <div className="border-b border-slate-200 p-3">
            <div className="flex items-center gap-2">
              <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-[#25d366] text-white"><MessageCircle className="h-5 w-5" /></div>
              <div className="fold min-w-0">
                <p className="fold truncate text-sm font-semibold">{o?.inbox?.name ?? 'WhatsApp'}</p>
                <p className="fold truncate font-mono text-[11px] text-slate-500">{o?.inbox?.phone ?? `Inbox #${cfg.data.inboxId}`}</p>
              </div>
            </div>
            {o && (o.inbox.connected
              ? <p className="fold mt-2 flex items-center gap-1.5 text-[11px] font-medium text-emerald-700"><Wifi className="h-3 w-3" /> Connected via Chatwoot</p>
              : <p className="fold mt-2 flex items-center gap-1.5 text-[11px] font-medium text-rose-700" title={o.inbox.error}><WifiOff className="h-3 w-3" /> Not reachable</p>)}
          </div>
          <div className="space-y-4 p-2.5">
            <div>
              <p className="fold px-2.5 pb-1 text-[11px] font-semibold uppercase tracking-wide text-slate-400">Conversations</p>
              <Folder on={assignee === 'mine'} onClick={() => setAssignee('mine')} icon={User}>Mine</Folder>
              <Folder on={assignee === 'unassigned'} onClick={() => setAssignee('unassigned')} icon={Users} count={counts.unassigned_count}>Unassigned</Folder>
              <Folder on={assignee === 'all'} onClick={() => setAssignee('all')} icon={InboxIcon} count={counts.all_count}>All</Folder>
            </div>
            <div>
              <p className="fold px-2.5 pb-1 text-[11px] font-semibold uppercase tracking-wide text-slate-400">Status</p>
              {STATUSES.map((s) => <Folder key={s.k} on={status === s.k} onClick={() => setStatus(s.k)} icon={s.icon}>{s.label}</Folder>)}
            </div>
            <div>
              <div className="flex items-center justify-between px-2.5 pb-1">
                <p className="fold text-[11px] font-semibold uppercase tracking-wide text-slate-400">Labels</p>
                <button className="text-slate-400 hover:text-brand-600" onClick={() => setNewLabel('')} aria-label="New label"><Plus className="h-3.5 w-3.5" /></button>
              </div>
              {newLabel !== null && (
                <form className="mb-1 flex gap-1 px-1" onSubmit={(e) => { e.preventDefault(); if (newLabel.trim()) createLabel(); }}>
                  <input className="input py-1 text-xs" placeholder="e.g. hot-lead" autoFocus value={newLabel} onChange={(e) => setNewLabel(e.target.value.toLowerCase().replace(/[^\w-]/g, '-'))} onBlur={() => !newLabel && setNewLabel(null)} />
                  <button className="btn-primary btn-sm px-2"><Check className="h-3.5 w-3.5" /></button>
                </form>
              )}
              <Folder on={!label} onClick={() => setLabel('')} icon={Flag}>Any label</Folder>
              {labels.map((l) => <Folder key={l.id} on={label === l.title} onClick={() => setLabel(label === l.title ? '' : l.title)} color={l.color}>{l.title}</Folder>)}
            </div>
            {o?.canBroadcast && (
              <div>
                <p className="fold px-2.5 pb-1 text-[11px] font-semibold uppercase tracking-wide text-slate-400">Broadcasting</p>
                <div className="fold px-1"><ActiveBroadcasts compact /></div>
                <Link to="/staff/whatsapp/broadcasts/new" className="mt-1 flex items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-sm text-slate-600 hover:bg-slate-100"><Plus className="h-4 w-4" /> <span className="fold">New broadcast</span></Link>
                <Link to="/staff/whatsapp/broadcasts" className="flex items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-sm text-slate-600 hover:bg-slate-100"><Megaphone className="h-4 w-4" /> <span className="fold">Campaigns</span></Link>
                <Link to="/staff/whatsapp/broadcasts?tab=library" className="flex items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-sm text-slate-600 hover:bg-slate-100"><Library className="h-4 w-4" /> <span className="fold">Template library</span></Link>
              </div>
            )}
          </div>
          <div className="mt-auto space-y-0.5 border-t border-slate-200 p-2.5">
            {can('settings:manage') && <Link to="/staff/settings/whatsapp" className="flex items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-sm text-slate-600 hover:bg-slate-100"><Settings2 className="h-4 w-4" /> <span className="fold">WhatsApp settings</span></Link>}
            {o?.chatwootUrl && <a href={o.chatwootUrl} target="_blank" rel="noreferrer" className="flex items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-sm text-slate-600 hover:bg-slate-100"><ExternalLink className="h-4 w-4" /> <span className="fold">Open Chatwoot</span></a>}
          </div>
        </nav>
        </div>
        </div>

        {/* ── Column 2: conversation list ── */}
        <aside className={cx('relative min-h-0 flex-col border-r border-slate-200', active ? 'hidden lg:flex' : 'flex')} onClick={tuckMenus} aria-label="Conversations">
          <div role="separator" aria-orientation="vertical" aria-label="Resize conversation list" title="Drag to resize · double-click to reset" onPointerDown={startResize} onClick={(e) => e.stopPropagation()} onDoubleClick={() => saveListW(LIST_DEFAULT)} className="absolute -right-1 top-0 z-20 hidden h-full w-2 cursor-col-resize transition-colors hover:bg-brand-300/50 active:bg-brand-400/50 lg:block" />
          <div className="space-y-2 border-b border-slate-200 p-3">
            <div className="flex items-center justify-between gap-2">
              <h1 className="truncate text-base font-bold">{folderTitle}</h1>
              <select className="rounded-md border-0 bg-transparent py-0 pl-1 pr-6 text-xs text-slate-500 focus:ring-0" value={sort} onChange={(e) => setSort(e.target.value)} aria-label="Sort">{SORTS.map((s) => <option key={s.v} value={s.v}>{s.label}</option>)}</select>
            </div>
            <div className="relative"><Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" /><input className="input pl-9" placeholder="Search name, number or message" value={q} onChange={(e) => setQ(e.target.value)} /></div>
            {/* Compact folder switcher when column 1 is hidden */}
            <div className="flex gap-1.5 xl:hidden">
              <select className="input flex-1 py-1.5 text-xs" value={assignee} onChange={(e) => setAssignee(e.target.value as Assignee)}><option value="all">All</option><option value="mine">Mine</option><option value="unassigned">Unassigned</option></select>
              <select className="input flex-1 py-1.5 text-xs" value={status} onChange={(e) => setStatus(e.target.value as Status)}>{STATUSES.map((s) => <option key={s.k} value={s.k}>{s.label}</option>)}</select>
              <select className="input flex-1 py-1.5 text-xs" value={label} onChange={(e) => setLabel(e.target.value)}><option value="">Any label</option>{labels.map((l) => <option key={l.id} value={l.title}>{l.title}</option>)}</select>
            </div>
            <div className="flex gap-1 overflow-x-auto text-xs xl:hidden">
              {o?.canBroadcast && <Link to="/staff/whatsapp/broadcasts" className="chip shrink-0 bg-emerald-50 text-emerald-700"><Megaphone className="h-3 w-3" /> Broadcasts</Link>}
            </div>
          </div>
          <ul className="min-h-0 flex-1 divide-y divide-slate-100 overflow-y-auto">
            {list.isLoading && <li className="p-6"><Spinner className="mx-auto" /></li>}
            {list.error && <li className="p-4 text-sm text-rose-700">{(list.error as Error).message}</li>}
            {assignee === 'mine' && !agentLinked && <li className="p-4 text-sm text-amber-800"><b>Mine</b> needs a Chatwoot agent with the same email as your Nexora login. Ask an admin to invite you in Chatwoot.</li>}
            {items.map((c) => {
              const nm = c.contact.name || c.contact.phone || 'Unknown';
              const unread = c.unread > 0;
              const prio = PRIORITIES.find((p) => p.v === c.priority);
              const lm = c.lastMessage;
              return (
                <li key={c.id}>
                  <button className={cx('relative flex w-full gap-3 px-3 py-3 text-left transition hover:bg-slate-50', activeId === c.id && 'bg-brand-50/70 hover:bg-brand-50')} onClick={() => setActive(c.id)} aria-current={activeId === c.id ? 'true' : undefined}>
                    {activeId === c.id && <span className="absolute inset-y-0 left-0 w-0.5 bg-brand-600" />}
                    <div className="relative shrink-0">
                      <Avatar name={nm} src={c.contact.thumbnail} size="md" />
                      <span className="absolute -bottom-0.5 -right-0.5 flex h-4 w-4 items-center justify-center rounded-full bg-[#25d366] ring-2 ring-white"><MessageCircle className="h-2.5 w-2.5 text-white" /></span>
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-baseline justify-between gap-2">
                        <p className={cx('truncate text-sm', unread ? 'font-bold text-slate-900' : 'font-medium text-slate-800')}>{nm}</p>
                        <span className={cx('shrink-0 text-[11px]', unread ? 'font-semibold text-emerald-600' : 'text-slate-400')}>{shortTime(c.lastActivityAt)}</span>
                      </div>
                      <div className="flex items-center gap-2">
                        <p className={cx('flex min-w-0 flex-1 items-center gap-1 truncate text-xs', unread ? 'text-slate-800' : 'text-slate-500')}>
                          {lm?.private && <StickyNote className="h-3 w-3 shrink-0 text-amber-500" />}
                          {lm?.type === 'outgoing' && !lm.private && <Check className={cx('h-3 w-3 shrink-0', lm.status === 'read' ? 'text-sky-500' : 'text-slate-400')} />}
                          {lm?.attachment && <Paperclip className="h-3 w-3 shrink-0" />}
                          <span className="truncate">{lm?.content || (lm?.attachment ? lm.attachment : '—')}</span>
                        </p>
                        {unread && <span className="flex h-5 min-w-[20px] shrink-0 items-center justify-center rounded-full bg-[#25d366] px-1 text-[11px] font-bold text-white">{c.unread}</span>}
                      </div>
                      <div className="mt-1.5 flex flex-wrap items-center gap-1">
                        {c.student && <span className="chip bg-emerald-50 px-1.5 py-0 text-[10px] text-emerald-700 ring-1 ring-inset ring-emerald-200">Student</span>}
                        {c.lead && !c.student && <span className="chip bg-indigo-50 px-1.5 py-0 text-[10px] text-indigo-700 ring-1 ring-inset ring-indigo-200">Lead · {c.lead.status.toLowerCase().replace(/_/g, ' ')}</span>}
                        {prio && <span className={cx('inline-flex items-center gap-0.5 text-[10px] font-medium', prio.c)}><Flag className="h-3 w-3" />{prio.label}</span>}
                        {c.labels.slice(0, 2).map((l: string) => { const def = labels.find((x) => x.title === l); return <span key={l} className="chip bg-slate-100 px-1.5 py-0 text-[10px] text-slate-600"><span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: def?.color ?? '#94a3b8' }} />{l}</span>; })}
                        {c.labels.length > 2 && <span className="text-[10px] text-slate-400">+{c.labels.length - 2}</span>}
                        {c.assignee && <span className="ml-auto flex h-5 w-5 items-center justify-center rounded-full bg-slate-200 text-[9px] font-bold text-slate-600" title={`Assigned to ${c.assignee.name}`}>{c.assignee.name.split(' ').map((w: string) => w[0]).slice(0, 2).join('')}</span>}
                      </div>
                    </div>
                  </button>
                </li>
              );
            })}
            {list.data && !items.length && <li><Empty title={dq ? 'No matching conversations' : 'Nothing here'} hint={dq ? 'Try another name or number.' : 'New WhatsApp messages appear here automatically. Unknown numbers become leads.'} /></li>}
            {list.hasNextPage && <li className="p-3 text-center"><button className="btn-ghost btn-sm" onClick={() => list.fetchNextPage()} disabled={list.isFetchingNextPage}>{list.isFetchingNextPage ? 'Loading…' : 'Load more'}</button></li>}
          </ul>
        </aside>

        {/* ── Column 3: chat ── */}
        <section className={cx('min-h-0 min-w-0', !active && 'hidden lg:block')} onClick={tuckMenus}>
          {active ? (
            <InboxChat key={active.id} conv={active} overview={o} onShowDetails={() => setDrawer(true)} onOpenContact={() => setSheet(true)} onBack={() => setActive(null)} onChanged={refresh} />
          ) : (
            <div className="flex h-full flex-col items-center justify-center bg-slate-50 p-8 text-center">
              <div className="mb-4 flex h-16 w-16 items-center justify-center rounded-2xl bg-[#25d366]/10 text-[#128c7e]"><MessageCircle className="h-8 w-8" /></div>
              <p className="font-display text-lg font-bold">Your WhatsApp workspace</p>
              <p className="mt-1 max-w-sm text-sm text-slate-500">Pick a conversation to reply, add private notes, send templates and see the contact’s lead or student record alongside.</p>
              {o?.canBroadcast && <Link to="/staff/whatsapp/broadcasts/new" className="btn-primary mt-5"><Megaphone className="h-4 w-4" /> Start a broadcast</Link>}
            </div>
          )}
        </section>

        {/* ── Column 4: context ── */}
        {active && (
          <aside ref={details.ref} {...details.handlers} className="relative z-10 hidden min-h-0 border-l border-slate-200 bg-slate-50 xl:block" aria-label="Contact details">
            <button className="flex h-full w-full flex-col items-center gap-3 pt-5 text-slate-500" aria-label="Show contact details" aria-expanded={details.open}>
              <PanelRightOpen className="h-4 w-4" />
              <span className="text-xs font-medium [writing-mode:vertical-rl]">Contact details</span>
            </button>
            {/* Stays mounted while closed so a half-filled form is still there on the next hover. */}
            <div className={cx('absolute inset-y-0 right-0 w-80 border-l border-slate-200 bg-white shadow-xl transition-[opacity,visibility] duration-150', details.open ? 'visible opacity-100' : 'invisible opacity-0')}>
              <InboxContext convId={active.id} overview={o} onOpenConversation={setActive} />
            </div>
          </aside>
        )}
      </div>

      {/* Details drawer for screens narrower than 4 columns */}
      {active && drawer && (
        <div className="fixed inset-0 z-40 flex justify-end bg-slate-900/30 xl:hidden" onMouseDown={(e) => e.target === e.currentTarget && setDrawer(false)}>
          <div className="h-full w-[min(360px,92vw)] animate-fade-in bg-white shadow-xl"><InboxContext convId={active.id} overview={o} onOpenConversation={(id) => { setDrawer(false); setActive(id); }} onClose={() => setDrawer(false)} /></div>
        </div>
      )}
      {active && sheet && <ContactSheet convId={active.id} overview={o} onClose={() => setSheet(false)} onOpenConversation={setActive} />}
    </div>
  );
}
