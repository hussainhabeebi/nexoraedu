import { useState } from 'react';
import { Download, FileText, Info, Sparkles } from 'lucide-react';
import { toast } from 'sonner';
import { api, downloadPost } from '@/lib/api';
import { useMut } from '@/lib/hooks';
import { cell } from '@/lib/format';
import { Card, Empty, Spinner } from '@/components/ui';

const EXAMPLES = ['Students below 75% attendance in BVoc this month', 'Fee dues older than 30 days', 'Students with documents missing', 'Teachers who checked in late this week'];

/**
 * Administration §4: a report question in plain English. The AI only picks the report, the dates and the filters
 * (it never sees the data); the server runs the report under the user's own permissions. Every answer shows the
 * report, period, filters and row counts it used, and can be exported to Excel or PDF.
 */
export default function AskReports() {
  const [q, setQ] = useState('');
  const [ans, setAns] = useState<any>(null);
  const ask = useMut((question: string) => api('/administration/ask', { body: { question } }));
  const exp = async (format: 'xlsx' | 'pdf') => {
    try { await downloadPost('/administration/ask', { question: ans.question, format }, `answer-${ans.used.report}.${format}`); } catch (e: any) { toast.error(e.message); }
  };
  const submit = (question: string) => { setQ(question); if (question.trim().length >= 5) ask.mutate(question.trim(), { onSuccess: (r: any) => setAns({ ...r, question: question.trim() }) }); };
  const rows: any[] = ans?.rows ?? [];
  const cols: string[] = ans?.columns?.filter((c: string) => rows.some((r) => c in r)) ?? (rows[0] ? Object.keys(rows[0]) : []);
  return (
    <Card title={<span className="flex items-center gap-2"><Sparkles className="h-4 w-4 text-brand-600" /> Ask a question about the reports</span>}>
      <form className="flex flex-col gap-2 sm:flex-row" onSubmit={(e) => { e.preventDefault(); submit(q); }}>
        <input className="input flex-1" maxLength={300} placeholder="e.g. Students below 75% attendance in BVoc" value={q} onChange={(e) => setQ(e.target.value)} />
        <button className="btn-primary" disabled={ask.isPending || q.trim().length < 5}>{ask.isPending ? <Spinner className="h-4 w-4 text-white" /> : 'Ask'}</button>
      </form>
      <div className="mt-2 flex flex-wrap gap-2">{EXAMPLES.map((x) => <button key={x} type="button" className="rounded-full bg-slate-100 px-3 py-1 text-xs text-slate-600 hover:bg-slate-200" onClick={() => submit(x)}>{x}</button>)}</div>
      <p className="mt-2 text-xs text-slate-500">The AI reads only your question and the list of report names. It picks the report and filters; the data stays on our server and you only see what you are allowed to see.</p>
      {ans && !ans.answerable && <div className="mt-4 rounded-lg bg-amber-50 p-3 text-sm text-amber-800">This could not be answered from the reports available to you. {ans.explanation}</div>}
      {ans?.answerable && (
        <div className="mt-4 space-y-3">
          <div className="rounded-lg bg-slate-50 p-3 text-sm">
            <p className="flex items-center gap-1 font-medium"><Info className="h-4 w-4 text-slate-500" /> How this answer was made</p>
            <ul className="mt-1 space-y-0.5 text-slate-600">
              <li>Report: <b>{ans.used.title}</b> · {ans.used.period}</li>
              <li>Filters: {ans.used.filters.length ? ans.used.filters.join('; ') : 'none'}{ans.used.ignoredFilters.length > 0 && <span className="text-amber-700"> (not applied, no such column: {ans.used.ignoredFilters.join('; ')})</span>}</li>
              {ans.used.sort && <li>Sorted by {ans.used.sort}</li>}
              <li>{ans.used.rowsMatching} of {ans.used.rowsInReport} rows match{rows.length < ans.used.rowsMatching ? `, showing ${rows.length}` : ''}</li>
              {ans.explanation && <li className="italic">{ans.explanation}</li>}
            </ul>
            <div className="mt-2 flex gap-2">
              <button className="btn-secondary btn-sm" onClick={() => exp('xlsx')}><Download className="h-4 w-4" /> Excel</button>
              <button className="btn-secondary btn-sm" onClick={() => exp('pdf')}><FileText className="h-4 w-4" /> PDF</button>
            </div>
          </div>
          {rows.length ? (
            <div className="max-h-[50vh] overflow-auto rounded-lg border border-slate-100">
              <table className="min-w-full divide-y divide-slate-100"><thead className="sticky top-0 bg-slate-50"><tr>{cols.map((c) => <th key={c} className="th">{c}</th>)}</tr></thead>
                <tbody className="divide-y divide-slate-100">{rows.map((r, i) => <tr key={i}>{cols.map((c) => <td key={c} className="td">{cell(r[c])}</td>)}</tr>)}</tbody></table>
            </div>
          ) : <Empty title="No rows match" />}
        </div>
      )}
    </Card>
  );
}
