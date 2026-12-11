/** Inbox column 4: contact, Nexora CRM record, conversation controls, broadcasts and history. */
import { useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { BellOff, BellRing, CalendarPlus, ChevronDown, Copy, ExternalLink, GraduationCap, History, Mail, Pencil, Phone, Radio, Tag, UserPlus, X } from 'lucide-react';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { useCourses, useGet, useMut } from '@/lib/hooks';
import { ago, d, dt, inr, toLocalInput } from '@/lib/format';
import { Avatar, Badge, cx, Spinner } from '@/components/ui';
import { PRIORITIES } from './InboxChat';

function Section({ title, icon, children, defaultOpen = true, right }: { title: string; icon: ReactNode; children: ReactNode; defaultOpen?: boolean; right?: ReactNode }) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <section className="border-b border-slate-100">
      <div className="flex items-center gap-2 px-4 py-2.5">
        <button className="flex flex-1 items-center gap-2 text-left text-xs font-semibold uppercase tracking-wide text-slate-500" onClick={() => setOpen(!open)} aria-expanded={open}>
          {icon}{title}<ChevronDown className={cx('ml-auto h-3.5 w-3.5 transition', !open && '-rotate-90')} />
        </button>
        {right}
      </div>
      {open && <div className="px-4 pb-4">{children}</div>}
    </section>
  );
}
const Row = ({ k, v }: { k: string; v: ReactNode }) => <div className="flex justify-between gap-3 py-1 text-sm"><span className="shrink-0 text-slate-500">{k}</span><span className="min-w-0 text-right">{v}</span></div>;

export default function InboxContext({ convId, overview, onOpenConversation, onClose }: { convId: number; overview: any; onOpenConversation: (id: number) => void; onClose?: () => void }) {
  const { can } = useAuth();
  const qc = useQueryClient();
  const ctx = useGet<any>(`/whatsapp/conversations/${convId}/context`, { refetchInterval: 30_000, retry: false });
  const refresh = () => qc.invalidateQueries({ predicate: (q) => String(q.queryKey[0]).startsWith('/whatsapp/conversations') });
  const [editName, setEditName] = useState<string | null>(null);
  const [lead, setLead] = useState<{ name: string; courseId: string; notes: string } | null>(null);
  const [fu, setFu] = useState<{ dueAt: string; mode: string; note: string } | null>(null);
  const courses = useCourses();
  useEffect(() => { setEditName(null); setLead(null); setFu(null); }, [convId]);

  const post = (path: string, body: any, ok?: string) => api(path, { body }).then(() => { if (ok) toast.success(ok); refresh(); }).catch((e) => toast.error(e.message));
  const saveName = useMut(() => api(`/whatsapp/conversations/${c.conversation.id}/contact`, { method: 'PUT', body: { name: editName } }), { success: 'Contact updated', onSuccess: () => { setEditName(null); refresh(); } });
  const createLead = useMut(() => api(`/whatsapp/conversations/${convId}/create-lead`, { body: lead }), { success: (l: any) => `Lead ${l.code} created`, onSuccess: () => { setLead(null); refresh(); } });
  const addFu = useMut(() => api(`/crm/leads/${c.lead.id}/follow-ups`, { body: { ...fu, dueAt: new Date(fu!.dueAt).toISOString() } }), { success: 'Follow-up scheduled', onSuccess: () => { setFu(null); refresh(); } });
  const optToggle = useMut(() => (c.optOut ? api(`/whatsapp/opt-outs/${encodeURIComponent(c.phone)}`, { method: 'DELETE' }) : api('/whatsapp/opt-outs', { body: { phone: c.phone, name: c.contact?.name ?? c.conversation.contact.name, reason: 'Marked from the inbox' } })), {
    success: () => (c.optOut ? 'Subscribed to broadcasts again' : 'Opted out of broadcasts'), onSuccess: refresh,
  });

  if (ctx.isLoading) return <div className="flex h-full items-center justify-center"><Spinner /></div>;
  if (ctx.error) return <p className="p-4 text-sm text-rose-700">{(ctx.error as Error).message}</p>;
  const c = ctx.data;
  const conv = c.conversation;
  const contact = c.contact ?? conv.contact;
  const name = contact.name || contact.phone || 'Unknown';
  const labels: any[] = overview?.labels ?? [];

  return (
    <div className="h-full overflow-y-auto">
      {/* Contact */}
      <div className="relative border-b border-slate-100 p-4 text-center">
        {onClose && <button className="btn-ghost absolute right-2 top-2 p-1.5" onClick={onClose} aria-label="Close details"><X className="h-4 w-4" /></button>}
        <div className="flex justify-center"><Avatar name={name} src={contact.thumbnail} size="lg" /></div>
        {editName === null ? (
          <p className="mt-2 flex items-center justify-center gap-1 font-semibold">{name}<button className="text-slate-400 hover:text-slate-700" onClick={() => setEditName(contact.name ?? '')} aria-label="Edit name"><Pencil className="h-3.5 w-3.5" /></button></p>
        ) : (
          <form className="mt-2 flex gap-1" onSubmit={(e) => { e.preventDefault(); saveName.mutate(undefined); }}>
            <input className="input py-1 text-sm" value={editName} onChange={(e) => setEditName(e.target.value)} autoFocus />
            <button className="btn-primary btn-sm" disabled={!editName.trim()}>Save</button>
          </form>
        )}
        <div className="mt-1 flex items-center justify-center gap-2 text-sm text-slate-600">
          <span className="font-mono">{contact.phone}</span>
          <button className="text-slate-400 hover:text-slate-700" onClick={() => { navigator.clipboard?.writeText(contact.phone ?? ''); toast.success('Number copied'); }} aria-label="Copy number"><Copy className="h-3.5 w-3.5" /></button>
          <a href={`tel:${contact.phone}`} className="text-slate-400 hover:text-emerald-600" aria-label="Call"><Phone className="h-3.5 w-3.5" /></a>
        </div>
        {contact.email && <p className="mt-0.5 flex items-center justify-center gap-1 text-xs text-slate-500"><Mail className="h-3 w-3" />{contact.email}</p>}
        {c.phone && (
          <button className={cx('mt-3 inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium ring-1 ring-inset', c.optOut ? 'bg-rose-50 text-rose-700 ring-rose-200' : 'bg-emerald-50 text-emerald-700 ring-emerald-200')} onClick={() => optToggle.mutate(undefined)} disabled={optToggle.isPending} title={c.optOut ? `Opted out ${d(c.optOut.createdAt)} — ${c.optOut.reason ?? ''}. Click to resubscribe.` : 'Click to stop sending broadcasts to this number'}>
            {c.optOut ? <><BellOff className="h-3.5 w-3.5" /> Opted out of broadcasts</> : <><BellRing className="h-3.5 w-3.5" /> Subscribed to broadcasts</>}
          </button>
        )}
      </div>

      {/* Nexora record */}
      {c.student && (
        <Section title="Student" icon={<GraduationCap className="h-3.5 w-3.5" />}>
          <div className="rounded-lg border border-emerald-200 bg-emerald-50/50 p-3">
            <div className="flex items-start justify-between gap-2"><div><p className="font-semibold">{c.student.fullName}</p><p className="font-mono text-xs text-slate-500">{c.student.studentCode}</p></div><Badge status={c.student.status} /></div>
            <div className="mt-2 divide-y divide-emerald-100">
              <Row k="Course" v={c.student.course} />
              {c.student.batch && <Row k="Batch" v={c.student.batch} />}
              <Row k="Admitted" v={d(c.student.admissionDate)} />
              <Row k="Fee due" v={<span className={cx('font-semibold', c.student.overdue ? 'text-rose-700' : c.student.feeDue > 0 ? 'text-amber-700' : 'text-emerald-700')}>{c.student.feeDue > 0 ? inr(c.student.feeDue) : 'Nil'}{c.student.overdue && ' · overdue'}</span>} />
              {c.student.nextDueDate && <Row k="Next due" v={d(c.student.nextDueDate)} />}
            </div>
            <Link to={`/staff/students/${c.student.id}`} className="btn-secondary btn-sm mt-3 w-full">Open student profile</Link>
          </div>
        </Section>
      )}
      {c.lead && (
        <Section title="Lead" icon={<UserPlus className="h-3.5 w-3.5" />}>
          {c.lead.restricted ? (
            <p className="rounded-lg bg-slate-50 p-3 text-sm text-slate-600">Lead <span className="font-mono">{c.lead.code}</span> belongs to <b>{c.lead.owner?.name ?? 'another counselor'}</b>.</p>
          ) : (
            <div className="rounded-lg border border-indigo-200 bg-indigo-50/40 p-3">
              <div className="flex items-start justify-between gap-2"><div><p className="font-semibold">{c.lead.name}</p><p className="font-mono text-xs text-slate-500">{c.lead.code}</p></div><Badge status={c.lead.status} /></div>
              <div className="mt-2 divide-y divide-indigo-100">
                <Row k="Course" v={c.lead.course?.name ?? '—'} />
                <Row k="Counselor" v={c.lead.owner?.name ?? 'Unassigned'} />
                <Row k="Source" v={c.lead.source.replace(/_/g, ' ')} />
                <Row k="Next follow-up" v={c.lead.nextFollowUp ? <span className={new Date(c.lead.nextFollowUp.dueAt) < new Date() ? 'font-medium text-rose-700' : ''}>{dt(c.lead.nextFollowUp.dueAt)}</span> : '—'} />
              </div>
              {!!c.lead.activities?.length && (
                <ol className="mt-3 space-y-1.5 border-l-2 border-indigo-100 pl-3">
                  {c.lead.activities.map((a: any) => (
                    <li key={a.id} className="text-xs"><span className="font-medium text-slate-700">{a.type.toLowerCase()}{a.direction && ` · ${a.direction.toLowerCase()}`}</span> <span className="text-slate-400">{ago(a.createdAt)}</span><p className="truncate text-slate-500">{a.content}</p></li>
                  ))}
                </ol>
              )}
              {fu ? (
                <form className="mt-3 space-y-2 rounded-lg bg-white p-2" onSubmit={(e) => { e.preventDefault(); addFu.mutate(undefined); }}>
                  <input type="datetime-local" className="input py-1.5 text-sm" value={fu.dueAt} onChange={(e) => setFu({ ...fu, dueAt: e.target.value })} required />
                  <select className="input py-1.5 text-sm" value={fu.mode} onChange={(e) => setFu({ ...fu, mode: e.target.value })}>{['CALL', 'WHATSAPP', 'MEETING', 'VISIT', 'EMAIL'].map((m) => <option key={m} value={m}>{m.toLowerCase()}</option>)}</select>
                  <input className="input py-1.5 text-sm" placeholder="Note (optional)" value={fu.note} onChange={(e) => setFu({ ...fu, note: e.target.value })} />
                  <div className="flex gap-1"><button type="button" className="btn-ghost btn-sm flex-1" onClick={() => setFu(null)}>Cancel</button><button className="btn-primary btn-sm flex-1" disabled={addFu.isPending}>Schedule</button></div>
                </form>
              ) : (
                <div className="mt-3 grid grid-cols-2 gap-1.5">
                  {can('leads:update') && <button className="btn-secondary btn-sm" onClick={() => setFu({ dueAt: toLocalInput(new Date(Date.now() + 86400_000)), mode: 'CALL', note: '' })}><CalendarPlus className="h-3.5 w-3.5" /> Follow-up</button>}
                  <Link to={`/staff/leads/${c.lead.id}`} className="btn-secondary btn-sm">Open lead</Link>
                </div>
              )}
            </div>
          )}
        </Section>
      )}
      {!c.lead && !c.student && (
        <Section title="Not in Nexora yet" icon={<UserPlus className="h-3.5 w-3.5" />}>
          {lead ? (
            <form className="space-y-2" onSubmit={(e) => { e.preventDefault(); createLead.mutate(undefined); }}>
              <input className="input text-sm" placeholder="Full name" value={lead.name} onChange={(e) => setLead({ ...lead, name: e.target.value })} required minLength={2} />
              <select className="input text-sm" value={lead.courseId} onChange={(e) => setLead({ ...lead, courseId: e.target.value })}><option value="">Course of interest…</option>{(courses.data?.items ?? []).map((x: any) => <option key={x.id} value={x.id}>{x.name}</option>)}</select>
              <textarea className="input text-sm" rows={2} placeholder="Notes" value={lead.notes} onChange={(e) => setLead({ ...lead, notes: e.target.value })} />
              <div className="flex gap-1"><button type="button" className="btn-ghost btn-sm flex-1" onClick={() => setLead(null)}>Cancel</button><button className="btn-primary btn-sm flex-1" disabled={createLead.isPending}>Create lead</button></div>
            </form>
          ) : (
            <div className="rounded-lg border border-dashed border-slate-300 p-3 text-center">
              <p className="text-sm text-slate-600">This number isn’t linked to a lead or student.</p>
              {can('leads:create') && <button className="btn-primary btn-sm mt-2" onClick={() => setLead({ name: contact.name && !/^\+?\d+$/.test(contact.name) ? contact.name : '', courseId: '', notes: '' })}><UserPlus className="h-3.5 w-3.5" /> Create lead</button>}
            </div>
          )}
        </Section>
      )}

      {/* Conversation controls */}
      <Section title="Conversation" icon={<Tag className="h-3.5 w-3.5" />}>
        <div className="space-y-2.5">
          <label className="block text-xs text-slate-500">Assigned agent
            <select className="input mt-1 py-1.5 text-sm" value={conv.assignee?.id ?? ''} onChange={(e) => post(`/whatsapp/conversations/${convId}/assign`, { assigneeId: e.target.value ? Number(e.target.value) : null }, 'Assignment updated')}>
              <option value="">Unassigned</option>{(overview?.agents ?? []).map((a: any) => <option key={a.id} value={a.id}>{a.name}</option>)}
            </select>
          </label>
          {!!overview?.teams?.length && (
            <label className="block text-xs text-slate-500">Team
              <select className="input mt-1 py-1.5 text-sm" value={conv.team?.id ?? ''} onChange={(e) => post(`/whatsapp/conversations/${convId}/assign`, { teamId: e.target.value ? Number(e.target.value) : null }, 'Team updated')}>
                <option value="">No team</option>{overview.teams.map((t: any) => <option key={t.id} value={t.id}>{t.name}</option>)}
              </select>
            </label>
          )}
          <label className="block text-xs text-slate-500">Priority
            <select className="input mt-1 py-1.5 text-sm" value={conv.priority ?? ''} onChange={(e) => post(`/whatsapp/conversations/${convId}/priority`, { priority: e.target.value || null }, 'Priority updated')}>
              <option value="">None</option>{PRIORITIES.map((p) => <option key={p.v} value={p.v}>{p.label}</option>)}
            </select>
          </label>
          <div>
            <p className="mb-1 text-xs text-slate-500">Labels</p>
            <div className="flex flex-wrap gap-1">
              {labels.map((l) => {
                const on = conv.labels.includes(l.title);
                return (
                  <button key={l.id} onClick={() => post(`/whatsapp/conversations/${convId}/labels`, { labels: on ? conv.labels.filter((x: string) => x !== l.title) : [...conv.labels, l.title] })}
                    className={cx('chip ring-1 ring-inset transition', on ? 'text-white ring-transparent' : 'bg-white text-slate-600 ring-slate-200 hover:bg-slate-50')} style={on ? { backgroundColor: l.color } : undefined}>
                    {!on && <span className="h-2 w-2 rounded-full" style={{ backgroundColor: l.color }} />}{l.title}
                  </button>
                );
              })}
              {!labels.length && <p className="text-xs text-slate-400">No labels yet — create them in the left column.</p>}
            </div>
          </div>
          <div className="pt-1 text-xs text-slate-500">
            <Row k="Status" v={<Badge status={conv.status === 'open' ? 'ACTIVE' : conv.status === 'resolved' ? 'COMPLETED' : 'PENDING'}>{conv.status}{conv.snoozedUntil && ` until ${dt(conv.snoozedUntil)}`}</Badge>} />
            <Row k="Started" v={dt(conv.createdAt)} />
            <Row k="Conversation" v={`#${conv.id}`} />
          </div>
        </div>
      </Section>

      {/* Broadcasts */}
      {!!c.broadcasts?.length && (
        <Section title="Broadcasts received" icon={<Radio className="h-3.5 w-3.5" />}>
          <ul className="space-y-2">
            {c.broadcasts.map((b: any, i: number) => (
              <li key={i}>
                <Link to={`/staff/whatsapp/broadcasts/${b.broadcast.id}`} className="block rounded-lg border border-slate-200 p-2 hover:border-brand-300">
                  <div className="flex items-center justify-between gap-2"><span className="truncate text-sm font-medium">{b.broadcast.name}</span><Badge status={b.status} /></div>
                  <p className="mt-0.5 text-[11px] text-slate-500">{dt(b.sentAt)}{b.repliedAt && <span className="ml-1 font-medium text-violet-700">· replied</span>}</p>
                </Link>
              </li>
            ))}
          </ul>
        </Section>
      )}

      {/* Previous conversations */}
      <Section title={`Previous conversations (${c.previous.length})`} icon={<History className="h-3.5 w-3.5" />} defaultOpen={c.previous.length > 0 && c.previous.length < 4}>
        {c.previous.length ? (
          <ul className="space-y-1.5">
            {c.previous.map((p: any) => (
              <li key={p.id}>
                <button className="w-full rounded-lg border border-slate-200 p-2 text-left hover:border-brand-300" onClick={() => onOpenConversation(p.id)}>
                  <div className="flex items-center justify-between text-xs"><span className="font-medium">#{p.id}</span><span className="text-slate-400">{ago(p.lastActivityAt)}</span></div>
                  <p className="truncate text-xs text-slate-500">{p.lastMessage?.content ?? '—'}</p>
                </button>
              </li>
            ))}
          </ul>
        ) : <p className="text-xs text-slate-400">This is the first conversation with this contact.</p>}
      </Section>

      <div className="p-4">
        <a className="btn-ghost btn-sm w-full" href={overview?.chatwootUrl ? `${overview.chatwootUrl}/conversations/${convId}` : '#'} target="_blank" rel="noreferrer"><ExternalLink className="h-3.5 w-3.5" /> Open in Chatwoot</a>
      </div>
    </div>
  );
}
