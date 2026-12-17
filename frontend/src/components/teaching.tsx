/** Shared helpers for the Faculty teaching pages: academy dates (DD-MM-YYYY, Asia/Kolkata), batch/subject pickers, AI note. */
import { Sparkles } from 'lucide-react';
import { useGet } from '@/lib/hooks';
import { Spinner } from '@/components/ui';

export const TZ = 'Asia/Kolkata';
export const dayLabel = (iso?: string | null) => (iso ? `${iso.slice(8, 10)}-${iso.slice(5, 7)}-${iso.slice(0, 4)}` : '—');
export const dateLabel = (v?: string | Date | null) => {
  if (!v) return '—';
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: TZ, day: '2-digit', month: '2-digit', year: 'numeric' }).formatToParts(new Date(v)).map((x) => [x.type, x.value]));
  return `${p.day}-${p.month}-${p.year}`;
};
export const timeLabel = (v?: string | Date | null) => (v ? new Intl.DateTimeFormat('en-IN', { timeZone: TZ, hour: 'numeric', minute: '2-digit', hour12: true }).format(new Date(v)) : '—');
export const dateTimeLabel = (v?: string | Date | null) => (v ? `${dateLabel(v)} ${timeLabel(v)}` : '—');
export const todayIso = () => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date());

export type TeachingBatch = { id: string; code: string; name: string; subjects: { id: string; name: string; modules: { id: string; name: string }[] }[] };

/** Batches the user can work on (teachers: their own), with subjects and modules, and whether AI is available. */
export function useTeachingOptions() {
  const q = useGet<{ batches: TeachingBatch[]; aiDraft: boolean }>('/teaching/options', { staleTime: 60_000 });
  return { ...q, batches: q.data?.batches ?? [], aiDraft: !!q.data?.aiDraft, subjectsOf: (id: string) => q.data?.batches.find((b) => b.id === id)?.subjects ?? [] };
}

export function BatchFilter({ batches, value, onChange, all = 'All batches' }: { batches: TeachingBatch[]; value: string; onChange: (v: string) => void; all?: string | false }) {
  return (
    <label className="text-sm"><span className="label">Batch</span>
      <select className="input w-auto max-w-full" value={value} onChange={(e) => onChange(e.target.value)} aria-label="Batch">
        {all !== false && <option value="">{all}</option>}
        {batches.map((b) => <option key={b.id} value={b.id}>{b.code} · {b.name}</option>)}
      </select>
    </label>
  );
}

export function BatchSubjectFields({ batches, batchId, subjectId, onBatch, onSubject, subjectRequired, disabled }: {
  batches: TeachingBatch[]; batchId: string; subjectId: string; onBatch: (v: string) => void; onSubject: (v: string) => void; subjectRequired?: boolean; disabled?: boolean;
}) {
  const subjects = batches.find((b) => b.id === batchId)?.subjects ?? [];
  return (
    <>
      <label className="text-sm"><span className="label">Batch</span>
        <select className="input" value={batchId} disabled={disabled} onChange={(e) => onBatch(e.target.value)}>
          {!batchId && <option value="">Choose a batch</option>}
          {batches.map((b) => <option key={b.id} value={b.id}>{b.code} · {b.name}</option>)}
        </select>
      </label>
      <label className="text-sm"><span className="label">Subject{subjectRequired ? '' : ' (optional)'}</span>
        <select className="input" value={subjectId} disabled={disabled} onChange={(e) => onSubject(e.target.value)}>
          <option value="">{subjectRequired ? 'Choose a subject' : '—'}</option>
          {subjects.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
      </label>
    </>
  );
}

/** "Suggest with AI" button plus the governance note shown wherever AI drafts teaching content. */
export function AiSuggest({ label = 'Suggest with AI', busy, disabled, onClick, note = 'The AI only receives the course, subject, topic and duration — no student or staff details. It suggests; you review and edit before saving.' }: { label?: string; busy?: boolean; disabled?: boolean; onClick: () => void; note?: string }) {
  return (
    <div className="rounded-lg border border-violet-200 bg-violet-50 p-3 text-sm text-violet-900">
      <button type="button" className="btn-secondary" disabled={busy || disabled} onClick={onClick}>{busy ? <Spinner /> : <Sparkles className="h-4 w-4" />} {label}</button>
      <p className="mt-2 text-xs">{note}</p>
    </div>
  );
}

export const ACTIVITY_TYPES: Record<string, string> = { DISCUSSION: 'Discussion', QUIZ: 'Quiz', GROUP_WORK: 'Group work', DEMO: 'Demonstration', PRESENTATION: 'Presentation', ROLE_PLAY: 'Role play', OTHER: 'Other' };
export const REMARK_CATEGORIES: Record<string, string> = { ACADEMIC: 'Academic', BEHAVIOUR: 'Behaviour', ATTENDANCE: 'Attendance', GENERAL: 'General' };
