import AssistantPanel from './AssistantPanel';
import { Suspense, useEffect, useRef, useState } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Award, BarChart3, Contact, Bell, Building2, Headset, Landmark, CalendarCheck, IdCard, BookMarked, Briefcase, BookOpen, CalendarDays, CheckSquare, ClipboardCheck, FileCheck2, FileText, GraduationCap, KeyRound, LayoutDashboard, Layers, ListChecks,
  LogOut, Megaphone, Menu, MessageCircle, PhoneCall, Search, Settings, ShieldCheck, UserPlus, Users, Wallet, X, FileQuestion, QrCode, AlertTriangle, NotebookPen, ClipboardList, FlaskConical, Video, MessageSquareText, FileSpreadsheet, ClipboardPen, LineChart,
  PanelLeftClose, PanelLeftOpen,
} from 'lucide-react';
import { useAuth } from '@/lib/auth';
import { api } from '@/lib/api';
import { ago } from '@/lib/format';
import { useHoverOpen } from '@/lib/useHoverOpen';
import Logo, { LogoMark } from './Logo';
import { Avatar, cx, PageLoader } from './ui';
import { prefetchPages } from '@/lib/prefetch';

type Item = { to: string; label: string; icon: any; perm?: string[] };
const GROUPS: { title: string; items: Item[] }[] = [
  { title: '', items: [{ to: '/staff/dashboard', label: 'Dashboard', icon: LayoutDashboard }, { to: '/staff/approvals', label: 'Approvals', icon: CheckSquare, perm: ['approvals:act', 'leads:create', 'finance:collect', 'exams:manage', 'students:manage', 'academics:manage'] }] },
  {
    title: 'Admissions',
    items: [
      { to: '/staff/leads', label: 'Leads', icon: UserPlus, perm: ['leads:read'] },
      { to: '/staff/sales', label: 'Sales workspace', icon: Headset, perm: ['leads:read'] },
      { to: '/staff/follow-ups', label: 'Follow-ups', icon: PhoneCall, perm: ['leads:read'] },
      { to: '/staff/applications', label: 'Applications', icon: FileText, perm: ['leads:read', 'students:manage'] },
      { to: '/staff/whatsapp', label: 'WhatsApp inbox', icon: MessageCircle, perm: ['whatsapp:send'] },
      { to: '/staff/whatsapp/broadcasts', label: 'WhatsApp broadcasts', icon: Megaphone, perm: ['whatsapp:broadcast'] },
    ],
  },
  {
    title: 'Students',
    items: [
      { to: '/staff/students', label: 'Students', icon: GraduationCap, perm: ['students:read', 'students:read_batch', 'students:read_own'] },
      { to: '/staff/documents', label: 'Document verification', icon: FileCheck2, perm: ['documents:verify'] },
    ],
  },
  { title: 'Finance', items: [{ to: '/staff/finance', label: 'Fees & payments', icon: Wallet, perm: ['finance:read'] }, { to: '/staff/finance-desk', label: 'Follow-up, loans & expenses', icon: Landmark, perm: ['finance:read'] }] },
  {
    title: 'Academics',
    items: [
      { to: '/staff/courses', label: 'Courses', icon: BookOpen, perm: ['academics:read', 'masters:manage'] },
      { to: '/staff/batches', label: 'Batches', icon: Layers, perm: ['academics:read'] },
      { to: '/staff/timetable', label: 'Timetable & attendance', icon: CalendarDays, perm: ['academics:read', 'attendance:mark'] },
      { to: '/staff/attendance-report', label: 'Attendance report', icon: AlertTriangle, perm: ['academics:read', 'attendance:mark'] },
      { to: '/staff/lesson-plans', label: 'Lesson plans', icon: NotebookPen, perm: ['academics:read', 'attendance:mark'] },
      { to: '/staff/daily-update', label: 'Daily update', icon: ClipboardList, perm: ['attendance:mark', 'academics:manage', 'academics:read'] },
      { to: '/staff/practicals', label: 'Practicals', icon: FlaskConical, perm: ['academics:read', 'attendance:mark'] },
      { to: '/staff/assignments', label: 'Assignments & projects', icon: ClipboardPen, perm: ['academics:read', 'materials:manage'] },
      { to: '/staff/recordings', label: 'Recordings & activities', icon: Video, perm: ['academics:read', 'attendance:mark'] },
      { to: '/staff/remarks', label: 'Student remarks', icon: MessageSquareText, perm: ['attendance:mark', 'academics:manage'] },
      { to: '/staff/internal-marks', label: 'Internal marks', icon: FileSpreadsheet, perm: ['academics:read', 'attendance:mark'] },
      { to: '/staff/teaching-report', label: 'Teaching report', icon: LineChart, perm: ['academics:manage', 'users:manage', 'audit:read'] },
      { to: '/staff/check-in', label: 'Check-in', icon: QrCode },
    ],
  },
  {
    title: 'HR',
    items: [
      { to: '/staff/my-hr', label: 'My leave & attendance', icon: CalendarCheck },
      { to: '/staff/policies', label: 'Policies & handbook', icon: BookMarked },
      { to: '/staff/hr', label: 'Staff, leave & payroll', icon: IdCard, perm: ['hr:read', 'hr:manage', 'payroll:read', 'payroll:manage'] },
      { to: '/staff/recruitment', label: 'Recruitment', icon: Briefcase, perm: ['hr:read', 'hr:manage'] },
      { to: '/staff/id-cards', label: 'ID cards & receipts', icon: Contact, perm: ['students:manage', 'hr:manage', 'finance:read'] },
    ],
  },
  {
    title: 'Examinations',
    items: [
      { to: '/staff/exams', label: 'Exams', icon: ClipboardCheck, perm: ['exams:read'] },
      { to: '/staff/question-bank', label: 'Question bank', icon: FileQuestion, perm: ['exams:read'] },
      { to: '/staff/evaluation', label: 'Evaluation', icon: ListChecks, perm: ['exams:manage'] },
      { to: '/staff/certificates', label: 'Certificates', icon: Award, perm: ['exams:read'] },
    ],
  },
  {
    title: 'Insights & admin',
    items: [
      { to: '/staff/administration', label: 'Administration', icon: Building2, perm: ['users:manage', 'academics:manage', 'audit:read'] },
      { to: '/staff/reports', label: 'Reports', icon: BarChart3, perm: ['reports:read'] },
      { to: '/staff/users', label: 'Users & roles', icon: Users, perm: ['users:read'] },
      { to: '/staff/settings', label: 'Settings', icon: Settings, perm: ['settings:manage', 'masters:manage', 'notifications:manage'] },
      { to: '/staff/audit', label: 'Audit logs', icon: ShieldCheck, perm: ['audit:read'] },
    ],
  },
];


export function NotificationBell({ base }: { base: string }) {
  const [open, setOpen] = useState(false);
  const qc = useQueryClient();
  const nav = useNavigate();
  const { data } = useQuery({ queryKey: ['notifications'], queryFn: () => api<{ items: any[]; unread: number }>('/notifications'), refetchInterval: 60_000 });
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const h = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && setOpen(false);
    document.addEventListener('mousedown', h);
    return () => document.removeEventListener('mousedown', h);
  }, []);
  const markAll = async () => {
    await api('/notifications/read', { body: {} });
    qc.invalidateQueries({ queryKey: ['notifications'] });
  };
  return (
    <div className="relative" ref={ref}>
      <button className="btn-ghost relative p-2" onClick={() => setOpen((v) => !v)} aria-label={`Notifications${data?.unread ? `, ${data.unread} unread` : ''}`}>
        <Bell className="h-5 w-5" />
        {!!data?.unread && <span className="absolute right-1 top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-rose-500 px-1 text-[10px] font-bold text-white">{data.unread > 9 ? '9+' : data.unread}</span>}
      </button>
      {open && (
        <div className="absolute right-0 z-50 mt-2 w-80 overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xl sm:w-96">
          <div className="flex items-center justify-between border-b border-slate-100 px-4 py-3">
            <span className="text-sm font-semibold">Notifications</span>
            {!!data?.unread && <button className="text-xs font-medium text-brand-700 hover:underline" onClick={markAll}>Mark all read</button>}
          </div>
          <ul className="max-h-96 divide-y divide-slate-100 overflow-y-auto">
            {!data?.items.length && <li className="px-4 py-8 text-center text-sm text-slate-500">You’re all caught up.</li>}
            {data?.items.map((n) => (
              <li key={n.id}>
                <button
                  className={cx('block w-full px-4 py-3 text-left hover:bg-slate-50', !n.readAt && 'bg-brand-50/40')}
                  onClick={async () => {
                    setOpen(false);
                    await api('/notifications/read', { body: { ids: [n.id] } });
                    qc.invalidateQueries({ queryKey: ['notifications'] });
                    if (n.link) nav(n.link.startsWith('/staff') || n.link.startsWith('/student') ? n.link : `${base}${n.link}`);
                  }}
                >
                  <p className="text-sm font-medium text-slate-900">{n.title}</p>
                  <p className="line-clamp-2 text-xs text-slate-600">{n.body}</p>
                  <p className="mt-1 text-[11px] text-slate-400">{ago(n.createdAt)}</p>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

/** Lets a full-width page (the WhatsApp inbox) tuck the left menus away while someone is working in it. */
export type StaffOutletContext = { menusHidden: boolean; setMenusHidden: (v: boolean) => void };

export default function StaffLayout() {
  const { user, can, logout } = useAuth();
  const [open, setOpen] = useState(false);
  const [menu, setMenu] = useState(false);
  const [q, setQ] = useState('');
  const nav = useNavigate();
  const loc = useLocation();
  useEffect(() => setOpen(false), [loc.pathname]);
  useEffect(() => prefetchPages(), []);
  const isInbox = loc.pathname.replace(/\/$/, '') === '/staff/whatsapp';
  const [hidden, setMenusHidden] = useState(false);
  useEffect(() => { if (!isInbox) setMenusHidden(false); }, [isInbox]);
  const menusHidden = isInbox && hidden;
  // "Collapse menu" keeps the menu as icons on every page (remembered in this browser); the inbox can also tuck it away.
  const [mini, setMini] = useState(() => { try { return localStorage.getItem('nx.sidebar.mini') === '1'; } catch { return false; } });
  const toggleMini = () => { const v = !mini; setMini(v); try { localStorage.setItem('nx.sidebar.mini', v ? '1' : '0'); } catch { /* private mode */ } };
  const collapsed = mini || menusHidden;
  const side = useHoverOpen<HTMLElement>();
  const rail = collapsed && !side.open;

  const groups = GROUPS.map((g) => ({ ...g, items: g.items.filter((i) => !i.perm || can(...i.perm)) })).filter((g) => g.items.length);
  const sidebar = (rail = false) => (
    <nav className="flex h-full flex-col gap-5 overflow-y-auto px-3 py-4" aria-label="Staff">
      {groups.map((g) => (
        <div key={g.title}>
          {g.title && <p className={cx('mb-1 px-3 text-[11px] font-semibold uppercase tracking-wider text-slate-400 transition-opacity', rail && 'opacity-0')}>{g.title}</p>}
          {g.items.map((i) => (
            <NavLink key={i.to} to={i.to} end={i.to === '/staff/whatsapp'} className={({ isActive }) => cx('flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition', isActive ? 'bg-brand-50 text-brand-700' : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900')}>
              <i.icon className="h-4 w-4 shrink-0" /> <span className={cx('transition-opacity', rail && 'opacity-0')}>{i.label}</span>
            </NavLink>
          ))}
        </div>
      ))}
    </nav>
  );

  const search = (e: React.FormEvent) => {
    e.preventDefault();
    if (!q.trim()) return;
    nav(can('students:read') && (/^nxa/i.test(q) || !can('leads:read')) ? `/staff/students?q=${encodeURIComponent(q)}` : `/staff/leads?q=${encodeURIComponent(q)}`);
  };

  return (
    <div className={cx('min-h-screen transition-[padding] duration-200', collapsed ? 'lg:pl-[60px]' : 'lg:pl-64')}>
      {/* When tucked away only the icons show; the contents keep their full width so nothing moves as it slides open. */}
      <aside ref={side.ref} {...side.handlers} className={cx('fixed inset-y-0 left-0 z-30 hidden overflow-hidden border-r border-slate-200 bg-white transition-[width] duration-200 lg:block', rail ? 'w-[60px]' : 'w-64', collapsed && side.open && 'shadow-xl')}>
        <div className="flex h-full w-[255px] flex-col">
          <div className={cx('flex h-16 shrink-0 items-center border-b border-slate-100', rail ? 'px-3.5' : 'px-5')}>
            <Link to="/staff" aria-label="Dashboard">{rail ? <LogoMark /> : <Logo />}</Link>
          </div>
          <div className="min-h-0 flex-1">{sidebar(rail)}</div>
          <button className="flex shrink-0 items-center gap-3 border-t border-slate-100 px-[22px] py-3 text-xs font-medium text-slate-500 hover:bg-slate-50 hover:text-slate-800" onClick={toggleMini} title={mini ? 'Keep menu open' : 'Collapse menu'} aria-label={mini ? 'Keep menu open' : 'Collapse menu'} aria-pressed={mini}>
            {mini ? <PanelLeftOpen className="h-4 w-4 shrink-0" /> : <PanelLeftClose className="h-4 w-4 shrink-0" />}
            <span className={cx('whitespace-nowrap transition-opacity', rail && 'opacity-0')}>{mini ? 'Keep menu open' : 'Collapse menu'}</span>
          </button>
        </div>
      </aside>
      {open && (
        <div className="fixed inset-0 z-40 lg:hidden">
          <div className="absolute inset-0 bg-slate-900/40" onClick={() => setOpen(false)} />
          <aside className="absolute inset-y-0 left-0 flex w-72 flex-col bg-white shadow-xl">
            <div className="flex h-16 items-center justify-between border-b border-slate-100 px-5">
              <Logo />
              <button className="btn-ghost p-2" onClick={() => setOpen(false)} aria-label="Close menu"><X className="h-5 w-5" /></button>
            </div>
            {sidebar()}
          </aside>
        </div>
      )}
      <header className="sticky top-0 z-20 flex h-16 items-center gap-3 border-b border-slate-200 bg-white/90 px-4 backdrop-blur sm:px-6">
        <button className="btn-ghost p-2 lg:hidden" onClick={() => setOpen(true)} aria-label="Open menu"><Menu className="h-5 w-5" /></button>
        {isInbox && <button className="btn-ghost hidden p-2 lg:inline-flex" onClick={() => setMenusHidden(!hidden)} aria-label={hidden ? 'Keep menus open' : 'Hide menus'} title={hidden ? 'Keep menus open' : 'Hide menus'} aria-expanded={!hidden}><Menu className="h-5 w-5" /></button>}
        <form onSubmit={search} className="relative max-w-md flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input className="input pl-9" placeholder="Search students, leads by name, phone, ID…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Quick search" />
        </form>
        <div className="ml-auto flex items-center gap-1">
          <NotificationBell base="" />
          <div className="relative">
            <button className="flex items-center gap-2 rounded-lg p-1.5 hover:bg-slate-100" onClick={() => setMenu((v) => !v)} aria-expanded={menu}>
              <Avatar name={user!.name} size="sm" />
              <span className="hidden text-left sm:block">
                <span className="block text-sm font-medium leading-tight">{user!.name}</span>
                <span className="block text-xs capitalize leading-tight text-slate-500">{user!.roles.map((r) => r.replace(/_/g, ' ')).join(', ')}</span>
              </span>
            </button>
            {menu && (
              <div className="absolute right-0 z-50 mt-2 w-52 rounded-xl border border-slate-200 bg-white p-1 shadow-xl" onMouseLeave={() => setMenu(false)}>
                <Link to="/change-password" className="flex items-center gap-2 rounded-lg px-3 py-2 text-sm hover:bg-slate-50"><KeyRound className="h-4 w-4" /> Change password</Link>
                <Link to="/security" className="flex items-center gap-2 rounded-lg px-3 py-2 text-sm hover:bg-slate-50"><KeyRound className="h-4 w-4" /> Security & sessions</Link>
                <button className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-sm text-rose-600 hover:bg-rose-50" onClick={async () => { await logout(); nav('/login'); }}><LogOut className="h-4 w-4" /> Sign out</button>
              </div>
            )}
          </div>
        </div>
      </header>
      {/* The WhatsApp inbox is a full-bleed workspace; every other page keeps the centred container. */}
      <main className={cx('animate-fade-in px-4 py-6 sm:px-6 lg:px-8', isInbox ? 'max-w-none' : 'mx-auto max-w-7xl')}>
        <Suspense fallback={<PageLoader />}><Outlet context={{ menusHidden, setMenusHidden } satisfies StaffOutletContext} /></Suspense>
        <AssistantPanel />
      </main>
    </div>
  );
}
