/**
 * Contact sheet: the one place for a contact's details, opened by clicking the customer's name (or the
 * details button) in the chat header. Who this is (lead or student), lead stage, follow-up, broadcast
 * subscription, conversation assignment / priority / labels, broadcasts received and past conversations.
 * Uses the same data and API rules as the contact column (closing a lead needs a reason; Admitted only
 * comes from the admission approval).
 */
import { useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { BellOff, BellRing, CalendarPlus, Copy, ExternalLink, GraduationCap, Mail, MessageCircle, Pencil, Phone, UserPlus, X } from 'lucide-react';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { useCourses, useGet, useMasters, useMut } from '@/lib/hooks';
import { ago, d, dt, inr, toLocalInput } from '@/lib/format';
import { Avatar, Badge, cx, Spinner } from '@/components/ui';
import { PRIORITIES } from './InboxChat';

const STAGES: { v: string; label: string; icon: string; closes?: boolean; locked?: boolean }[] = [
  { v: 'NEW', label: 'New enquiry', icon: '🆕' },
  { v: 'CONTACTED', label: 'Contacted', icon: '📞' },
  { v: 'INTERESTED', label: 'Interested', icon: '👍' },
  { v: 'COUNSELLED', label: 'Counselled', icon: '🎓' },
  { v: 'APPLICATION', label: 'Application', icon: '📝' },
  { v: 'ADMITTED', label: 'Admitted', icon: '🎉', locked: true },
  { v: 'NOT_INTERESTED', label: 'Not interested', icon: '🙅', closes: true },
  { v: 'LOST', label: 'Lost', icon: '🥀', closes: true },
  { v: 'JUNK', label: 'Junk / spam', icon: '🚫', closes: true },
];

const Card = ({ title, right, children }: { title: string; right?: ReactNode; children: ReactNode }) => (
  <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
    <div className="mb-3 flex items-center justify-between gap-2"><h3 className="text-base font-bold text-slate-900">{title}</h3>{right}</div>
    {children}
  </section>
);
const Tile = ({ k, v, wide }: { k: string; v: ReactNode; wide?: boolean }) => (
  <div className={cx('rounded-xl border border-slate-200 px-3 py-2.5', wide && 'sm:col-span-2')}>
    <p className="text-xs text-slate-500">{k}</p>
    <p className="mt-0.5 font-semibold leading-snug text-slate-900">{v ?? '—'}</p>
  </div>
);

export default function ContactSheet({ convId, overview, onClose, onOpenConversation }: {
  convId: number; overview: any; onClose: () => void; onOpenConversation: (id: number) => void;
}) {
  const { can } = useAuth();
  const qc = useQueryClient();
  const ctx = useGet<any>(`/whatsapp/conversations/${convId}/context`, { retry: false });
  const refresh = () => qc.invalidateQueries({ predicate: (q) => String(q.queryKey[0]).startsWith('/whatsapp/conversations') });
  const courses = useCourses();
  const reasons = useMasters('lost_reason');
  const [closing, setClosing] = useState<{ status: string; reason: string } | null>(null);
  const [fu, setFu] = useState<{ dueAt: string; mode: string; note: string } | null>(null);
  const [newLead, setNewLead] = useState<{ name: string; courseId: string; notes: string } | null>(null);
  const [editName, setEditName] = useState<string | null>(null);

  useEffect(() => {
    const h = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', h);
    return () => document.removeEventListener('keydown', h);
  }, [onClose]);
  useEffect(() => { setClosing(null); setFu(null); setNewLead(null); setEditName(null); }, [convId]);
  const post = (path: string, body: any, ok?: string) => api(path, { body }).then(() => { if (ok) toast.success(ok); refresh(); }).catch((e) => toast.error(e.message));

  const c = ctx.data;
  const lead = c?.lead && !c.lead.restricted ? c.lead : null;
  const setStatus = useMut((b: { status: string; reason?: string }) => api(`/crm/leads/${lead!.id}/status`, { body: b }), {
    success: 'Status updated', onSuccess: () => { setClosing(null); refresh(); },
  });
  const addFu = useMut(() => api(`/crm/leads/${lead!.id}/follow-ups`, { body: { ...fu, dueAt: new Date(fu!.dueAt).toISOString() } }), {
    success: 'Follow-up scheduled', onSuccess: () => { setFu(null); refresh(); },
  });
  const createLead = useMut(() => api(`/whatsapp/conversations/${convId}/create-lead`, { body: newLead }), {
    success: (l: any) => `Lead ${l.code} created`, onSuccess: () => { setNewLead(null); refresh(); },
  });

  const saveName = useMut(() => api(`/whatsapp/conversations/${convId}/contact`, { method: 'PUT', body: { name: editName } }), {
    success: 'Contact updated', onSuccess: () => { setEditName(null); refresh(); },
  });
  const optToggle = useMut(() => (c.optOut
    ? api(`/whatsapp/opt-outs/${encodeURIComponent(c.phone)}`, { method: 'DELETE' })
    : api('/whatsapp/opt-outs', { body: { phone: c.phone, name: contact?.name, reason: 'Marked from the inbox' } })), {
    success: () => (c.optOut ? 'Subscribed to broadcasts again' : 'Opted out of broadcasts'), onSuccess: refresh,
  });
  const contact = c ? (c.contact ?? c.conversation.contact) : null;
  const conv = c?.conversation;
  const labels: any[] = overview?.labels ?? [];
  const name = contact?.name || contact?.phone || 'Contact';
  const phone = contact?.phone ?? '';
  const canEdit = can('leads:update') && !!lead && lead.status !== 'ADMITTED';
  const pick = (s: (typeof STAGES)[number]) => {
    if (!lead || s.locked || s.v === lead.status) return;
    if (s.closes) setClosing({ status: s.v, reason: '' });
    else setStatus.mutate({ status: s.v });
  };

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-slate-900/40" onMouseDown={(e) => e.target === e.currentTarget && onClose()} role="dialog" aria-modal="true" aria-label={`Contact details for ${name}`}>
      <div className="flex h-full w-[min(860px,96vw)] animate-fade-in flex-col bg-slate-50 shadow-2xl">
        {/* Header */}
        <header className="flex items-center gap-3 border-b border-slate-200 bg-white px-5 py-4">
          <Avatar name={name} src={contact?.thumbnail} />
          <div className="min-w-0 flex-1">
            {editName === null ? (
              <p className="flex items-center gap-1.5 text-xl font-bold leading-tight"><span className="truncate">{name}</span>{c && <button className="text-slate-400 hover:text-slate-700" onClick={() => setEditName(contact?.name ?? '')} aria-label="Edit name"><Pencil className="h-4 w-4" /></button>}</p>
            ) : (
              <form className="flex max-w-sm gap-1.5" onSubmit={(e) => { e.preventDefault(); saveName.mutate(undefined); }}>
                <input className="input py-1 text-sm" value={editName} onChange={(e) => setEditName(e.target.value)} autoFocus aria-label="Contact name" />
                <button type="button" className="btn-ghost btn-sm" onClick={() => setEditName(null)}>Cancel</button>
                <button className="btn-primary btn-sm" disabled={!editName.trim() || saveName.isPending}>Save</button>
              </form>
            )}
            <p className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-sm text-slate-500">
              <span className="font-mono">{phone}</span>
              {phone && <button className="text-slate-400 hover:text-slate-700" onClick={() => { navigator.clipboard?.writeText(phone); toast.success('Number copied'); }} aria-label="Copy number"><Copy className="h-3.5 w-3.5" /></button>}
              {lead?.createdAt && <span>· enquired {d(lead.createdAt)}</span>}
              {c?.student?.admissionDate && <span>· admitted {d(c.student.admissionDate)}</span>}
              {contact?.email && <span className="inline-flex items-center gap-1">· <Mail className="h-3.5 w-3.5" />{contact.email}</span>}
            </p>
            {c?.phone && (
              <button className={cx('mt-1.5 inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-medium ring-1 ring-inset', c.optOut ? 'bg-rose-50 text-rose-700 ring-rose-200' : 'bg-emerald-50 text-emerald-700 ring-emerald-200')} onClick={() => optToggle.mutate(undefined)} disabled={optToggle.isPending} title={c.optOut ? 'Click to subscribe again' : 'Click to opt out of broadcasts'}>
                {c.optOut ? <><BellOff className="h-3.5 w-3.5" /> Opted out of broadcasts</> : <><BellRing className="h-3.5 w-3.5" /> Subscribed to broadcasts</>}
              </button>
            )}
          </div>
          <button className="btn-secondary btn-sm" onClick={onClose}><MessageCircle className="h-4 w-4" /> Chat</button>
          {phone && <a className="btn-sm inline-flex items-center gap-1.5 rounded-lg bg-[#25d366] px-3 font-semibold text-white hover:bg-[#1fb857]" href={`tel:${phone}`}><Phone className="h-4 w-4" /> Call</a>}
          <button className="btn-ghost p-2" onClick={onClose} aria-label="Close"><X className="h-5 w-5" /></button>
        </header>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-5">
          {ctx.isLoading && <div className="flex justify-center py-16"><Spinner /></div>}
          {ctx.error && <p className="rounded-xl bg-rose-50 p-4 text-sm text-rose-700">{(ctx.error as Error).message}</p>}

          {c && (
            <>
              {/* Student */}
              {c.student && (
                <Card title="Student" right={<Badge status={c.student.status} />}>
                  <div className="grid gap-2.5 sm:grid-cols-4">
                    <Tile k="Name" v={c.student.fullName} wide />
                    <Tile k="Student ID" v={<span className="font-mono">{c.student.studentCode}</span>} />
                    <Tile k="Admitted" v={d(c.student.admissionDate)} />
                    <Tile k="Course" v={c.student.course} wide />
                    <Tile k="Batch" v={c.student.batch ?? '—'} />
                    <Tile k="Fee due" v={<span className={c.student.overdue ? 'text-rose-700' : c.student.feeDue > 0 ? 'text-amber-700' : 'text-emerald-700'}>{c.student.feeDue > 0 ? inr(c.student.feeDue) : 'Nil'}{c.student.overdue && ' · overdue'}</span>} />
                  </div>
                  <div className="mt-4 flex flex-wrap gap-2">
                    <Link to={`/staff/students/${c.student.id}`} className="btn-primary btn-sm"><GraduationCap className="h-4 w-4" /> Open student profile</Link>
                    {c.student.nextDueDate && <span className="self-center text-sm text-slate-500">Next fee due {d(c.student.nextDueDate)}</span>}
                  </div>
                </Card>
              )}

              {/* Lead */}
              {c.lead?.restricted && (
                <Card title="Lead"><p className="text-sm text-slate-600">Lead <span className="font-mono">{c.lead.code}</span> belongs to <b>{c.lead.owner?.name ?? 'another counselor'}</b>.</p></Card>
              )}
              {lead && (
                <Card title="Enquiry" right={<span className="font-mono text-xs text-slate-500">{lead.code}</span>}>
                  <div className="grid gap-2.5 sm:grid-cols-4">
                    <Tile k="Course of interest" v={lead.course?.name ?? '—'} wide />
                    <Tile k="Source" v={<span className="capitalize">{lead.source.replace(/_/g, ' ').toLowerCase()}</span>} />
                    <Tile k="City" v={lead.city ?? '—'} />
                    <Tile k="Counselor" v={lead.owner?.name ?? 'Unassigned'} wide />
                    <Tile k="Next follow-up" v={lead.nextFollowUp ? <span className={new Date(lead.nextFollowUp.dueAt) < new Date() ? 'text-rose-700' : ''}>{dt(lead.nextFollowUp.dueAt)}</span> : '—'} wide />
                  </div>
                  {fu ? (
                    <form className="mt-4 grid gap-2 rounded-xl bg-slate-50 p-3 sm:grid-cols-[1fr_140px_1fr_auto]" onSubmit={(e) => { e.preventDefault(); addFu.mutate(undefined); }}>
                      <input type="datetime-local" className="input py-1.5 text-sm" value={fu.dueAt} onChange={(e) => setFu({ ...fu, dueAt: e.target.value })} required aria-label="Follow-up date and time" />
                      <select className="input py-1.5 text-sm" value={fu.mode} onChange={(e) => setFu({ ...fu, mode: e.target.value })} aria-label="Mode">{['CALL', 'WHATSAPP', 'MEETING', 'VISIT', 'EMAIL'].map((m) => <option key={m} value={m}>{m.toLowerCase()}</option>)}</select>
                      <input className="input py-1.5 text-sm" placeholder="Note (optional)" value={fu.note} onChange={(e) => setFu({ ...fu, note: e.target.value })} />
                      <div className="flex gap-1"><button type="button" className="btn-ghost btn-sm" onClick={() => setFu(null)}>Cancel</button><button className="btn-primary btn-sm" disabled={addFu.isPending}>Schedule</button></div>
                    </form>
                  ) : (
                    <div className="mt-4 flex flex-wrap gap-2">
                      {can('leads:update') && <button className="btn-primary btn-sm" onClick={() => setFu({ dueAt: toLocalInput(new Date(Date.now() + 86400_000)), mode: 'CALL', note: '' })}><CalendarPlus className="h-4 w-4" /> Set follow-up</button>}
                      <Link to={`/staff/leads/${lead.id}`} className="btn-secondary btn-sm"><ExternalLink className="h-4 w-4" /> Open lead</Link>
                    </div>
                  )}
                </Card>
              )}

              {/* Stage */}
              {lead && (
                <Card title="Status" right={setStatus.isPending ? <Spinner /> : undefined}>
                  <div className="flex flex-wrap gap-2">
                    {STAGES.map((s) => {
                      const on = lead.status === s.v || closing?.status === s.v;
                      return (
                        <button
                          key={s.v}
                          className={cx('inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-sm font-medium transition',
                            on ? 'border-brand-700 bg-brand-700 text-white' : 'border-slate-200 bg-white text-slate-700 hover:border-brand-300 hover:bg-brand-50',
                            (!canEdit || s.locked) && !on && 'cursor-not-allowed opacity-50 hover:border-slate-200 hover:bg-white')}
                          disabled={!canEdit || s.locked || setStatus.isPending}
                          title={s.locked ? 'Set automatically when the admission is approved' : undefined}
                          aria-pressed={lead.status === s.v}
                          onClick={() => pick(s)}
                        >
                          <span aria-hidden>{s.icon}</span>{s.label}
                        </button>
                      );
                    })}
                  </div>
                  {closing && (
                    <form className="mt-3 flex flex-wrap items-center gap-2 rounded-xl bg-amber-50 p-3" onSubmit={(e) => { e.preventDefault(); setStatus.mutate(closing); }}>
                      <span className="text-sm text-amber-900">Why is this lead closing?</span>
                      <select className="input w-auto flex-1 py-1.5 text-sm" value={closing.reason} onChange={(e) => setClosing({ ...closing, reason: e.target.value })} required aria-label="Reason">
                        <option value="">Select a reason…</option>
                        {(reasons.data?.items ?? []).filter((r) => r.isActive).map((r) => <option key={r.id} value={r.label}>{r.label}</option>)}
                      </select>
                      <button type="button" className="btn-ghost btn-sm" onClick={() => setClosing(null)}>Cancel</button>
                      <button className="btn-primary btn-sm" disabled={!closing.reason || setStatus.isPending}>Close lead</button>
                    </form>
                  )}
                  {lead.status === 'ADMITTED' && <p className="mt-3 text-xs text-slate-500">This lead is admitted, so its status is final.</p>}
                </Card>
              )}

              {/* Not in Nexora yet */}
              {!c.lead && !c.student && (
                <Card title="Not in Nexora yet">
                  {newLead ? (
                    <form className="grid gap-2 sm:grid-cols-2" onSubmit={(e) => { e.preventDefault(); createLead.mutate(undefined); }}>
                      <input className="input text-sm" placeholder="Full name" value={newLead.name} onChange={(e) => setNewLead({ ...newLead, name: e.target.value })} required minLength={2} />
                      <select className="input text-sm" value={newLead.courseId} onChange={(e) => setNewLead({ ...newLead, courseId: e.target.value })}><option value="">Course of interest…</option>{(courses.data?.items ?? []).map((x: any) => <option key={x.id} value={x.id}>{x.name}</option>)}</select>
                      <textarea className="input text-sm sm:col-span-2" rows={2} placeholder="Notes" value={newLead.notes} onChange={(e) => setNewLead({ ...newLead, notes: e.target.value })} />
                      <div className="flex gap-2 sm:col-span-2"><button type="button" className="btn-ghost btn-sm" onClick={() => setNewLead(null)}>Cancel</button><button className="btn-primary btn-sm" disabled={createLead.isPending}>Create lead</button></div>
                    </form>
                  ) : (
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <p className="text-sm text-slate-600">This number isn’t linked to a lead or student.</p>
                      {can('leads:create') && <button className="btn-primary btn-sm" onClick={() => setNewLead({ name: contact?.name && !/^\+?\d+$/.test(contact.name) ? contact.name : '', courseId: '', notes: '' })}><UserPlus className="h-4 w-4" /> Create lead</button>}
                    </div>
                  )}
                </Card>
              )}

              {/* This conversation */}
              <Card title="Conversation" right={<span className="font-mono text-xs text-slate-500">#{conv.id}</span>}>
                <div className="grid gap-3 sm:grid-cols-3">
                  <label className="text-xs text-slate-500">Assigned agent
                    <select className="input mt-1 py-1.5 text-sm" value={conv.assignee?.id ?? ''} onChange={(e) => post(`/whatsapp/conversations/${convId}/assign`, { assigneeId: e.target.value ? Number(e.target.value) : null }, 'Assignment updated')}>
                      <option value="">Unassigned</option>{(overview?.agents ?? []).map((a: any) => <option key={a.id} value={a.id}>{a.name}</option>)}
                    </select>
                  </label>
                  {!!overview?.teams?.length && (
                    <label className="text-xs text-slate-500">Team
                      <select className="input mt-1 py-1.5 text-sm" value={conv.team?.id ?? ''} onChange={(e) => post(`/whatsapp/conversations/${convId}/assign`, { teamId: e.target.value ? Number(e.target.value) : null }, 'Team updated')}>
                        <option value="">No team</option>{overview.teams.map((t: any) => <option key={t.id} value={t.id}>{t.name}</option>)}
                      </select>
                    </label>
                  )}
                  <label className="text-xs text-slate-500">Priority
                    <select className="input mt-1 py-1.5 text-sm" value={conv.priority ?? ''} onChange={(e) => post(`/whatsapp/conversations/${convId}/priority`, { priority: e.target.value || null }, 'Priority updated')}>
                      <option value="">None</option>{PRIORITIES.map((p) => <option key={p.v} value={p.v}>{p.label}</option>)}
                    </select>
                  </label>
                </div>
                <p className="mb-1.5 mt-4 text-xs text-slate-500">Labels</p>
                <div className="flex flex-wrap gap-1.5">
                  {labels.map((l) => {
                    const on = (conv.labels ?? []).includes(l.title);
                    return (
                      <button key={l.id} onClick={() => post(`/whatsapp/conversations/${convId}/labels`, { labels: on ? conv.labels.filter((x: string) => x !== l.title) : [...(conv.labels ?? []), l.title] })}
                        className={cx('chip ring-1 ring-inset transition', on ? 'text-white ring-transparent' : 'bg-white text-slate-600 ring-slate-200 hover:bg-slate-50')} style={on ? { backgroundColor: l.color } : undefined} aria-pressed={on}>
                        {!on && <span className="h-2 w-2 rounded-full" style={{ backgroundColor: l.color }} />}{l.title}
                      </button>
                    );
                  })}
                  {!labels.length && <p className="text-xs text-slate-400">No labels yet — create them in the inbox folders.</p>}
                </div>
                <div className="mt-4 flex flex-wrap items-center gap-x-5 gap-y-1 text-sm text-slate-600">
                  <span>Status <Badge status={conv.status === 'open' ? 'ACTIVE' : conv.status === 'resolved' ? 'COMPLETED' : 'PENDING'}>{conv.status}{conv.snoozedUntil && ` until ${dt(conv.snoozedUntil)}`}</Badge></span>
                  {conv.createdAt && <span>Started {dt(conv.createdAt)}</span>}
                </div>
              </Card>

              {!!c.broadcasts?.length && (
                <Card title="Broadcasts received">
                  <ul className="grid gap-2 sm:grid-cols-2">
                    {c.broadcasts.map((b: any, i: number) => (
                      <li key={i}>
                        <Link to={`/staff/whatsapp/broadcasts/${b.broadcast.id}`} className="block rounded-xl border border-slate-200 p-3 hover:border-brand-300">
                          <div className="flex items-center justify-between gap-2"><span className="truncate text-sm font-medium">{b.broadcast.name}</span><Badge status={b.status} /></div>
                          <p className="mt-0.5 text-xs text-slate-500">{dt(b.sentAt)}{b.repliedAt && <span className="ml-1 font-medium text-violet-700">· replied</span>}</p>
                        </Link>
                      </li>
                    ))}
                  </ul>
                </Card>
              )}

              {/* Activity */}
              {!!lead?.activities?.length && (
                <Card title="Recent activity">
                  <ol className="space-y-2.5 border-l-2 border-slate-100 pl-4">
                    {lead.activities.map((a: any) => (
                      <li key={a.id} className="text-sm">
                        <span className="font-medium capitalize text-slate-800">{a.type.toLowerCase()}{a.direction && ` · ${a.direction.toLowerCase()}`}</span> <span className="text-xs text-slate-400">{ago(a.createdAt)}</span>
                        <p className="line-clamp-2 text-slate-600">{a.content}</p>
                      </li>
                    ))}
                  </ol>
                </Card>
              )}

              <Card title={`Conversations (${c.previous.length + 1})`}>
                <ul className="divide-y divide-slate-100">
                  <li className="flex items-center justify-between py-2 text-sm"><span className="font-medium">#{convId} · this chat</span><span className="text-xs text-slate-400">open now</span></li>
                  {c.previous.map((p: any) => (
                    <li key={p.id}>
                      <button className="flex w-full items-center justify-between gap-3 py-2 text-left text-sm hover:text-brand-700" onClick={() => { onClose(); onOpenConversation(p.id); }}>
                        <span className="min-w-0 truncate"><span className="font-medium">#{p.id}</span> <span className="text-slate-500">{p.lastMessage?.content ?? ''}</span></span>
                        <span className="shrink-0 text-xs text-slate-400">{ago(p.lastActivityAt)}</span>
                      </button>
                    </li>
                  ))}
                </ul>
                {overview?.chatwootUrl && <a className="btn-ghost btn-sm mt-2" href={`${overview.chatwootUrl}/conversations/${convId}`} target="_blank" rel="noreferrer"><ExternalLink className="h-3.5 w-3.5" /> Open in Chatwoot</a>}
              </Card>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
