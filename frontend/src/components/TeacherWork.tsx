import { Link } from 'react-router-dom';
import { ClipboardList, FileSpreadsheet, NotebookPen } from 'lucide-react';
import { useGet } from '@/lib/hooks';
import { Badge, Card, Stat } from '@/components/ui';
import { dateTimeLabel, dayLabel } from '@/components/teaching';

/** Faculty step 7: the teacher's pending work on the dashboard (daily update, assignments, internal marks). */
export default function TeacherWork() {
  const { data } = useGet<any>('/classwork/dashboard', { refetchInterval: 120_000 });
  if (!data) return null;
  const du = data.dailyUpdate;
  const pendingUpdate = [du.yesterday, du.today].filter((d: any) => d.hasClasses && !d.sent);
  return (
    <section className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Link to="/staff/daily-update"><Stat label="Daily update" value={pendingUpdate.length ? `${pendingUpdate.length} to send` : 'Up to date'} hint={pendingUpdate.map((d: any) => dayLabel(d.date)).join(', ') || undefined} icon={<NotebookPen className="h-5 w-5" />} tone={pendingUpdate.length ? 'amber' : 'green'} /></Link>
        <Link to="/staff/assignments"><Stat label="Assignments due this week" value={data.assignments.upcoming.length} icon={<ClipboardList className="h-5 w-5" />} tone="sky" /></Link>
        <Link to="/staff/assignments"><Stat label="Overdue: missing or ungraded" value={data.assignments.overdue.length} icon={<ClipboardList className="h-5 w-5" />} tone={data.assignments.overdue.length ? 'rose' : 'green'} /></Link>
        <Link to="/staff/internal-marks"><Stat label="Internal marks" value={`${data.marks.draft} draft · ${data.marks.submitted} sent · ${data.marks.approved} approved`} icon={<FileSpreadsheet className="h-5 w-5" />} tone="violet" /></Link>
      </div>
      {(data.marks.returned.length > 0 || data.assignments.overdue.length > 0) && (
        <Card title="Needs your attention" bodyClass="p-0">
          <ul className="divide-y divide-slate-100 text-sm">
            {data.marks.returned.map((m: any) => <li key={m.id} className="px-5 py-3"><Link className="link" to="/staff/internal-marks">{m.title} · {m.batch}</Link> <Badge status="FAILED">Returned by Admin</Badge><div className="text-xs text-slate-500">{m.note}</div></li>)}
            {data.assignments.overdue.map((a: any) => <li key={a.id} className="px-5 py-3"><Link className="link" to="/staff/assignments">{a.title} · {a.batch}</Link> <span className="text-xs text-slate-500">due {dateTimeLabel(a.dueAt)} · {a.missing} missing · {a.ungraded} to grade</span></li>)}
          </ul>
        </Card>
      )}
    </section>
  );
}
