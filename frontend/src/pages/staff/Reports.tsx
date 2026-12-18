import { useState } from 'react';
import { BarChart3, Download, FileText, Printer } from 'lucide-react';
import { toast } from 'sonner';
import { download, qs } from '@/lib/api';
import { useGet } from '@/lib/hooks';
import { cell } from '@/lib/format';
import { useAuth } from '@/lib/auth';
import AskReports from '@/components/AskReports';
import { Card, cx, Empty, PageHeader, PageLoader } from '@/components/ui';

export default function Reports() {
  const list = useGet<any>('/dashboard/reports');
  const { can } = useAuth();
  const [key, setKey] = useState('');
  const [f, setF] = useState({ from: new Date(Date.now() - 30 * 864e5).toISOString().slice(0, 10), to: new Date().toISOString().slice(0, 10) });
  const rep = useGet<any>(key ? `/dashboard/reports/${key}${qs(f)}` : null);
  if (list.isLoading) return <PageLoader />;
  const rows = rep.data?.rows ?? [];
  const cols = rows[0] ? Object.keys(rows[0]).filter((c) => !c.startsWith('_')) : [];
  const meta = list.data?.items.find((r: any) => r.key === key);
  const exp = (format: 'csv' | 'xlsx' | 'pdf') => download(`/dashboard/reports/${key}${qs({ ...f, format })}`, `${key}.${format}`).catch((e) => toast.error(e.message));
  return (
    <div>
      <PageHeader title="Reports" subtitle="Run any report, or ask a question in plain English. Export to Excel or PDF with the academy logo; dates are DD-MM-YYYY (Asia/Kolkata)." />
      {can('reports:read') && <div className="mb-6 print:hidden"><AskReports /></div>}
      <div className="grid gap-6 lg:grid-cols-[260px_1fr]">
        <Card bodyClass="p-2" className="h-fit print:hidden">
          <ul>{list.data.items.map((r: any) => <li key={r.key}><button onClick={() => setKey(r.key)} className={cx('flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm', key === r.key ? 'bg-brand-50 font-medium text-brand-700' : 'hover:bg-slate-50')}><BarChart3 className="h-4 w-4" />{r.title}</button></li>)}</ul>
        </Card>
        <div className="min-w-0 space-y-4">
          <div className="flex flex-wrap items-end gap-3 print:hidden">
            {!meta?.noDates && <><label><span className="label">From</span><input type="date" className="input" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} /></label>
            <label><span className="label">To</span><input type="date" className="input" value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} /></label></>}
            {key && <>
              <button className="btn-secondary" onClick={() => exp('xlsx')}><Download className="h-4 w-4" /> Excel</button>
              <button className="btn-secondary" onClick={() => exp('pdf')}><FileText className="h-4 w-4" /> PDF</button>
              <button className="btn-secondary" onClick={() => exp('csv')}><Download className="h-4 w-4" /> CSV</button>
              <button className="btn-secondary" onClick={() => window.print()}><Printer className="h-4 w-4" /> Print</button>
            </>}
          </div>
          {!key ? <div className="card"><Empty title="Choose a report" hint="Pick a report from the list to view it." /></div> : rep.isLoading ? <PageLoader /> : (
            <Card title={`${rep.data?.title} · ${rep.data?.period ?? ''} · ${rows.length} rows`} bodyClass="p-0">
              {rows.length ? <div className="max-h-[65vh] overflow-auto"><table className="min-w-full divide-y divide-slate-100"><thead className="sticky top-0 bg-slate-50"><tr>{cols.map((c) => <th key={c} className="th">{c}</th>)}</tr></thead><tbody className="divide-y divide-slate-100">{rows.map((r: any, i: number) => <tr key={i}>{cols.map((c) => <td key={c} className="td">{cell(r[c])}</td>)}</tr>)}</tbody></table></div> : <Empty title="No data for this period" />}
            </Card>
          )}
        </div>
      </div>
    </div>
  );
}
