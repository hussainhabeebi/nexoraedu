import { useState } from 'react';
import { Download } from 'lucide-react';
import { download, qs } from '@/lib/api';
import { useGet } from '@/lib/hooks';
import { Card, Empty, PageHeader, PageLoader } from '@/components/ui';
import { todayIso } from '@/components/teaching';

const COLS: [string, string][] = [
  ['classes', 'Classes'], ['attendanceMarked', 'Attendance marked'], ['updatesSent', 'Updates sent'], ['updatesMissing', 'Updates missing'], ['lessonPlans', 'Lesson plans'],
  ['lessonsTaught', 'Lessons taught'], ['practicals', 'Practicals'], ['assignments', 'Assignments'], ['recordings', 'Recordings'], ['activities', 'Activities'], ['remarks', 'Remarks'],
  ['marksDraft', 'Marks draft'], ['marksSubmitted', 'Marks submitted'], ['marksApproved', 'Marks approved'], ['checkInDays', 'Check-in days'],
];

/** Faculty step 7: Admin report of each teacher's teaching work over a period, with Excel and PDF exports. */
export default function TeachingReport() {
  const t = todayIso();
  const [r, setR] = useState({ from: `${t.slice(0, 8)}01`, to: t });
  const { data, isLoading } = useGet<any>(`/classwork/reports/teaching${qs(r)}`);
  return (
    <div className="space-y-6">
      <PageHeader title="Teaching report" subtitle="Each teacher's classes, attendance, daily updates and teaching work for the period." />
      <div className="flex flex-wrap items-end gap-3">
        <label className="text-sm"><span className="label">From</span><input className="input w-auto" type="date" value={r.from} max={r.to} onChange={(e) => e.target.value && setR({ ...r, from: e.target.value })} /></label>
        <label className="text-sm"><span className="label">To</span><input className="input w-auto" type="date" value={r.to} min={r.from} max={t} onChange={(e) => e.target.value && setR({ ...r, to: e.target.value })} /></label>
        <button className="btn-secondary" onClick={() => download(`/classwork/reports/teaching${qs({ ...r, format: 'xlsx' })}`, `teaching-report-${r.from}-to-${r.to}.xlsx`)}><Download className="h-4 w-4" /> Excel</button>
        <button className="btn-secondary" onClick={() => download(`/classwork/reports/teaching${qs({ ...r, format: 'pdf' })}`, `teaching-report-${r.from}-to-${r.to}.pdf`)}><Download className="h-4 w-4" /> PDF</button>
      </div>
      {isLoading || !data ? <PageLoader /> : data.rows.length ? (
        <Card title={`${data.fromLabel} to ${data.toLabel}`} bodyClass="p-0">
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-100 text-sm">
              <thead className="bg-slate-50"><tr><th className="th sticky left-0 bg-slate-50">Teacher</th>{COLS.map(([k, l]) => <th key={k} className="th whitespace-nowrap text-center">{l}</th>)}</tr></thead>
              <tbody className="divide-y divide-slate-100">
                {data.rows.map((x: any) => (
                  <tr key={x.teacherId}>
                    <td className="td sticky left-0 bg-white font-medium">{x.teacher}</td>
                    {COLS.map(([k]) => <td key={k} className={`td text-center ${k === 'updatesMissing' && x[k] ? 'font-semibold text-rose-600' : ''}`}>{x[k]}</td>)}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      ) : <Empty title="No teaching activity in this period" />}
    </div>
  );
}
