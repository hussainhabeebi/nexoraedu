import { useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, Download } from 'lucide-react';
import { download, qs } from '@/lib/api';
import { useGet } from '@/lib/hooks';
import { Badge, Card, Empty, PageHeader, PageLoader, Stat } from '@/components/ui';

/**
 * Faculty step 2: students below the attendance threshold (75% by default) and students trending toward it.
 * Teachers see only their own batches. The early warning lists its reasons, so every flag can be checked.
 */
export default function AttendanceReport() {
  const [batchId, setBatchId] = useState('');
  const { data, isLoading } = useGet<any>(`/academics/attendance/report${qs({ batchId })}`);
  if (isLoading || !data) return <PageLoader />;
  const t = data.threshold;
  const pct = (v: number | null) => (v == null ? '—' : `${v}%`);
  const student = (x: any) => <><Link className="link font-medium" to={`/staff/students/${x.studentId}`}>{x.name}</Link><div className="text-xs text-slate-500">{x.studentCode} · {x.batch.code}</div></>;

  return (
    <div className="space-y-6">
      <PageHeader title="Attendance report" subtitle={`Students below ${t}% and students trending toward ${t}%. Present and Late count as attended.`} />
      <div className="flex flex-wrap items-end gap-3">
        <label className="text-sm"><span className="label">Batch</span>
          <select className="input w-auto" value={batchId} onChange={(e) => setBatchId(e.target.value)} aria-label="Batch">
            <option value="">All my batches</option>
            {data.batches.map((b: any) => <option key={b.id} value={b.id}>{b.code} · {b.name}</option>)}
          </select>
        </label>
        <button className="btn-secondary" onClick={() => download(`/academics/attendance/report${qs({ batchId, format: 'csv' })}`, `attendance-below-${t}.csv`)}><Download className="h-4 w-4" /> Export</button>
      </div>

      <div className="grid gap-4 sm:grid-cols-4">
        <Stat label={`Below ${t}%`} value={data.summary.below} tone="rose" />
        <Stat label={`Trending toward ${t}%`} value={data.summary.trending} tone="amber" />
        <Stat label="On track" value={data.summary.ok} tone="green" />
        <Stat label={`Fewer than ${data.minSessions} classes yet`} value={data.summary.insufficient} />
      </div>

      <Card title={`Below ${t}%`} bodyClass="p-0">
        {data.below.length ? (
          <table className="min-w-full divide-y divide-slate-100 text-sm">
            <thead className="bg-slate-50"><tr><th className="th">Student</th><th className="th">Attendance</th><th className="th">Classes</th><th className="th">Last {data.recentDays} days</th><th className="th">To get back to {t}%</th></tr></thead>
            <tbody className="divide-y divide-slate-100">
              {data.below.map((x: any) => (
                <tr key={x.studentId}>
                  <td className="td">{student(x)}</td>
                  <td className="td"><Badge status="FAILED">{pct(x.percentage)}</Badge></td>
                  <td className="td">{x.present} of {x.total}</td>
                  <td className="td">{pct(x.recentPercentage)}</td>
                  <td className="td">{x.classesToRecover == null ? '—' : `${x.classesToRecover} class${x.classesToRecover === 1 ? '' : 'es'} in a row`}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : <Empty title={`No student is below ${t}%`} />}
      </Card>

      <Card title={<span className="flex items-center gap-2"><AlertTriangle className="h-4 w-4 text-amber-600" /> Early warning: trending toward {t}%</span>} bodyClass="p-0">
        {data.trending.length ? (
          <table className="min-w-full divide-y divide-slate-100 text-sm">
            <thead className="bg-slate-50"><tr><th className="th">Student</th><th className="th">Attendance</th><th className="th">Last {data.recentDays} days</th><th className="th">Why flagged</th></tr></thead>
            <tbody className="divide-y divide-slate-100">
              {data.trending.map((x: any) => (
                <tr key={x.studentId}>
                  <td className="td">{student(x)}</td>
                  <td className="td"><Badge status="PENDING">{pct(x.percentage)}</Badge><div className="text-xs text-slate-500">{x.present} of {x.total}</div></td>
                  <td className="td">{pct(x.recentPercentage)}</td>
                  <td className="td text-xs">{x.reasonText.map((r: string) => <div key={r}>• {r}</div>)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : <Empty title="No early warnings" />}
      </Card>

      {data.byBatch.length > 1 && (
        <Card title="By batch" bodyClass="p-0">
          <table className="min-w-full divide-y divide-slate-100 text-sm">
            <thead className="bg-slate-50"><tr><th className="th">Batch</th><th className="th">Students</th><th className="th">Below {t}%</th><th className="th">Trending</th></tr></thead>
            <tbody className="divide-y divide-slate-100">{data.byBatch.map((b: any) => <tr key={b.id}><td className="td">{b.code} · {b.name}</td><td className="td">{b.students}</td><td className="td">{b.below || '—'}</td><td className="td">{b.trending || '—'}</td></tr>)}</tbody>
          </table>
        </Card>
      )}
      <p className="text-xs text-slate-500">Early warning rule: still at or above {t}%, and one more absence would take the student below it, or attendance over the last {data.recentDays} days is below {t}%, or within {data.margin} points of {t}% and falling. It flags only; teachers and the Academic Manager decide what to do.</p>
    </div>
  );
}
