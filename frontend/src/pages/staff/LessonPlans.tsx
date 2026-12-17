import { useState } from 'react';
import { BookOpen, Pencil, Plus, Sparkles, Trash2 } from 'lucide-react';
import { api, qs } from '@/lib/api';
import { useGet, useMut } from '@/lib/hooks';
import { useAuth } from '@/lib/auth';
import { Badge, Card, Empty, Input, Modal, PageHeader, PageLoader, Spinner, Textarea } from '@/components/ui';

/** DD-MM-YYYY from a YYYY-MM-DD academy date. */
const dayLabel = (iso?: string | null) => (iso ? `${iso.slice(8, 10)}-${iso.slice(5, 7)}-${iso.slice(0, 4)}` : '—');

const EMPTY = { batchId: '', subjectId: '', moduleId: '', topic: '', plannedDate: '', durationMin: 60, objectives: '', plan: '', resources: '', homework: '', aiDrafted: false };

/**
 * Faculty step 3: lesson plans per batch and subject. A plan can start from an AI draft (syllabus topic and class
 * duration only); the teacher reviews and edits it before saving. Plans used in a daily update become "Taught".
 */
export default function LessonPlans() {
  const { can } = useAuth();
  const canWrite = can('attendance:mark', 'academics:manage');
  const [f, setF] = useState({ batchId: '', subjectId: '', status: '' });
  const opts = useGet<any>('/teaching/options', { staleTime: 60_000 });
  const list = useGet<any>(`/teaching/lesson-plans${qs(f)}`);
  const [edit, setEdit] = useState<any>(null);
  const del = useMut((id: string) => api(`/teaching/lesson-plans/${id}`, { method: 'DELETE' }), { success: 'Lesson plan deleted', invalidate: ['/teaching'] });

  if (opts.isLoading || list.isLoading || !opts.data || !list.data) return <PageLoader />;
  const batches = opts.data.batches as any[];
  const subjectsOf = (id: string) => batches.find((b) => b.id === id)?.subjects ?? [];

  return (
    <div className="space-y-6">
      <PageHeader title="Lesson plans" subtitle="Plan each class by batch and subject. Plans you report in your daily update are marked as taught."
        actions={canWrite && batches.length ? <button className="btn-primary" onClick={() => setEdit({ ...EMPTY, batchId: f.batchId || batches[0].id })}><Plus className="h-4 w-4" /> New plan</button> : undefined} />
      <div className="flex flex-wrap items-end gap-3">
        <label className="text-sm"><span className="label">Batch</span>
          <select className="input w-auto" value={f.batchId} onChange={(e) => setF({ ...f, batchId: e.target.value, subjectId: '' })} aria-label="Batch">
            <option value="">All batches</option>
            {batches.map((b) => <option key={b.id} value={b.id}>{b.code} · {b.name}</option>)}
          </select>
        </label>
        {f.batchId && (
          <label className="text-sm"><span className="label">Subject</span>
            <select className="input w-auto" value={f.subjectId} onChange={(e) => setF({ ...f, subjectId: e.target.value })} aria-label="Subject">
              <option value="">All subjects</option>
              {subjectsOf(f.batchId).map((s: any) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </label>
        )}
        <label className="text-sm"><span className="label">Status</span>
          <select className="input w-auto" value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })} aria-label="Status">
            <option value="">All</option><option value="PLANNED">Planned</option><option value="TAUGHT">Taught</option>
          </select>
        </label>
      </div>

      {list.data.items.length ? (
        <div className="grid gap-4 lg:grid-cols-2">
          {list.data.items.map((p: any) => (
            <Card key={p.id} title={<span className="flex flex-wrap items-center gap-2">{p.topic} <Badge status={p.status === 'TAUGHT' ? 'COMPLETED' : 'PENDING'}>{p.status === 'TAUGHT' ? `Taught ${dayLabel(p.taughtOn)}` : 'Planned'}</Badge>{p.aiDrafted && <Badge className="bg-violet-50 text-violet-700">AI draft, reviewed</Badge>}</span>}
              actions={p.canEdit && (
                <div className="flex gap-1">
                  <button className="btn-ghost p-1.5" title="Edit" onClick={() => setEdit({ ...EMPTY, ...p, moduleId: p.moduleId ?? '', plannedDate: p.plannedDate ?? '', objectives: p.objectives ?? '', resources: p.resources ?? '', homework: p.homework ?? '' })}><Pencil className="h-4 w-4" /></button>
                  {p.status === 'PLANNED' && <button className="btn-ghost p-1.5 text-rose-600" title="Delete" onClick={() => confirm(`Delete the plan "${p.topic}"?`) && del.mutate(p.id)}><Trash2 className="h-4 w-4" /></button>}
                </div>
              )}>
              <div className="space-y-2 text-sm">
                <div className="text-xs text-slate-500">{p.batch?.code} · {p.subject?.name}{p.module ? ` · ${p.module.name}` : ''} · {p.durationMin} min · planned {dayLabel(p.plannedDate)} · {p.teacher?.name}</div>
                {p.objectives && <Section label="Objectives" text={p.objectives} />}
                <Section label="Plan" text={p.plan} />
                {p.resources && <Section label="Resources" text={p.resources} />}
                {p.homework && <Section label="Homework" text={p.homework} />}
              </div>
            </Card>
          ))}
        </div>
      ) : <Empty icon={<BookOpen className="h-6 w-6" />} title="No lesson plans yet" hint={canWrite ? 'Use "New plan" to plan a class.' : undefined} />}

      {edit && <PlanForm initial={edit} batches={batches} aiDraft={opts.data.aiDraft} onClose={() => setEdit(null)} />}
    </div>
  );
}

function Section({ label, text }: { label: string; text: string }) {
  return <div><div className="text-xs font-medium uppercase tracking-wide text-slate-500">{label}</div><div className="whitespace-pre-line">{text}</div></div>;
}

function PlanForm({ initial, batches, aiDraft, onClose }: { initial: any; batches: any[]; aiDraft: boolean; onClose: () => void }) {
  const [v, setV] = useState<any>(initial);
  const set = (k: string, val: any) => setV((x: any) => ({ ...x, [k]: val }));
  const subjects = batches.find((b) => b.id === v.batchId)?.subjects ?? [];
  const modules = subjects.find((s: any) => s.id === v.subjectId)?.modules ?? [];
  const body = { ...v, moduleId: v.moduleId || null, plannedDate: v.plannedDate || null, durationMin: Number(v.durationMin) || 60 };
  const save = useMut(() => (v.id
    ? api(`/teaching/lesson-plans/${v.id}`, { method: 'PATCH', body: { topic: body.topic, moduleId: body.moduleId, plannedDate: body.plannedDate, durationMin: body.durationMin, objectives: body.objectives, plan: body.plan, resources: body.resources, homework: body.homework, aiDrafted: body.aiDrafted } })
    : api('/teaching/lesson-plans', { body })), { success: 'Lesson plan saved', invalidate: ['/teaching'], onSuccess: onClose });
  const draft = useMut(() => api('/teaching/lesson-plans/draft', { body: { batchId: v.batchId, subjectId: v.subjectId, moduleId: body.moduleId, topic: v.topic, durationMin: body.durationMin } }), {
    success: 'AI draft ready. Please review and edit it before saving.',
    onSuccess: (d: any) => setV((x: any) => ({ ...x, objectives: d.objectives, plan: d.plan, resources: d.resources, homework: d.homework, aiDrafted: true })),
  });

  return (
    <Modal open onClose={onClose} size="lg" title={v.id ? 'Edit lesson plan' : 'New lesson plan'}
      footer={<><button className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={save.isPending || !v.subjectId || v.topic.trim().length < 2 || v.plan.trim().length < 5} onClick={() => save.mutate(undefined)}>{save.isPending ? <Spinner /> : 'Save plan'}</button></>}>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="text-sm"><span className="label">Batch</span>
          <select className="input" value={v.batchId} disabled={!!v.id} onChange={(e) => setV({ ...v, batchId: e.target.value, subjectId: '', moduleId: '' })}>
            {batches.map((b) => <option key={b.id} value={b.id}>{b.code} · {b.name}</option>)}
          </select>
        </label>
        <label className="text-sm"><span className="label">Subject</span>
          <select className="input" value={v.subjectId} disabled={!!v.id} onChange={(e) => setV({ ...v, subjectId: e.target.value, moduleId: '' })}>
            <option value="">Choose a subject</option>
            {subjects.map((s: any) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        </label>
        <label className="text-sm"><span className="label">Module (optional)</span>
          <select className="input" value={v.moduleId} onChange={(e) => set('moduleId', e.target.value)}>
            <option value="">—</option>
            {modules.map((m: any) => <option key={m.id} value={m.id}>{m.name}</option>)}
          </select>
        </label>
        <Input label="Topic" required value={v.topic} onChange={(e) => set('topic', e.target.value)} maxLength={200} />
        <Input label="Planned date" type="date" value={v.plannedDate} onChange={(e) => set('plannedDate', e.target.value)} />
        <Input label="Class duration (minutes)" type="number" min={10} max={480} value={v.durationMin} onChange={(e) => set('durationMin', e.target.value)} />
      </div>
      {aiDraft && (
        <div className="mt-3 rounded-lg border border-violet-200 bg-violet-50 p-3 text-sm text-violet-900">
          <button className="btn-secondary" disabled={draft.isPending || !v.subjectId || v.topic.trim().length < 2} onClick={() => draft.mutate(undefined)}>
            {draft.isPending ? <Spinner /> : <Sparkles className="h-4 w-4" />} Draft with AI
          </button>
          <p className="mt-2 text-xs">The AI only receives the course, subject, module, topic and duration — no student or staff details. It suggests; you review and edit before saving.</p>
        </div>
      )}
      <div className="mt-3 space-y-3">
        <Textarea label="Learning objectives" rows={3} value={v.objectives} onChange={(e) => set('objectives', e.target.value)} />
        <Textarea label="Plan (class flow)" required rows={7} value={v.plan} onChange={(e) => set('plan', e.target.value)} />
        <Textarea label="Resources" rows={2} value={v.resources} onChange={(e) => set('resources', e.target.value)} />
        <Textarea label="Homework" rows={2} value={v.homework} onChange={(e) => set('homework', e.target.value)} />
      </div>
    </Modal>
  );
}
