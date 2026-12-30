import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { ArrowRight, BookOpen, Download, FileText, Info, Sparkles, ThumbsDown, ThumbsUp, X } from 'lucide-react';
import { toast } from 'sonner';
import { api, download } from '@/lib/api';
import { useGet } from '@/lib/hooks';
import { cell } from '@/lib/format';
import { Spinner, cx } from '@/components/ui';

type Answer = any;

/**
 * The AI assistant on every staff screen (client document §7). The AI reads only the question and the names of
 * the reports, pages and policy pages the person may use; reports run on the server with their own permissions.
 * Every answer says how it was made, and nothing is changed by the assistant.
 */
export default function AssistantPanel() {
  const meta = useGet<any>('/assistant/meta', { staleTime: 5 * 60_000 });
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const [items, setItems] = useState<Answer[]>([]);
  const [busy, setBusy] = useState(false);
  const loc = useLocation();
  // On the WhatsApp inbox the button would cover the message box (Template / Send), so it sits above it there.
  const liftAboveComposer = loc.pathname.replace(/\/$/, '') === '/staff/whatsapp';
  const nav = useNavigate();
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => { end.current?.scrollIntoView({ behavior: 'smooth' }); }, [items, busy]);
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, []);
  if (!meta.data?.enabled) return null;

  const ask = async (question: string) => {
    const text = question.trim();
    if (text.length < 3 || busy) return;
    setQ('');
    setBusy(true);
    try {
      const a = await api<Answer>('/assistant/ask', { body: { question: text, page: loc.pathname } });
      setItems((xs) => [...xs, a]);
    } catch (e: any) {
      setItems((xs) => [...xs, { question: text, error: e.message }]);
    } finally { setBusy(false); }
  };
  const feedback = async (a: Answer, helpful: boolean) => {
    try { await api(`/assistant/queries/${a.id}/feedback`, { body: { helpful } }); setItems((xs) => xs.map((x) => (x.id === a.id ? { ...x, helpful } : x))); } catch (e: any) { toast.error(e.message); }
  };
  const exp = (a: Answer, format: 'xlsx' | 'pdf') => download(`/assistant/queries/${a.id}/export?format=${format}`, `answer-${a.used.report}.${format}`).catch((e) => toast.error(e.message));

  return (
    <>
      <button aria-label="Open the assistant" onClick={() => setOpen(true)} className={cx('fixed right-5 z-40', liftAboveComposer ? 'bottom-[215px]' : 'bottom-5', ' flex items-center gap-2 rounded-full bg-brand-600 px-4 py-3 text-sm font-medium text-white shadow-lg hover:bg-brand-700 print:hidden', open && 'hidden')}>
        <Sparkles className="h-4 w-4" /> Ask
      </button>
      {open && (
        <div className="fixed inset-0 z-50 flex justify-end bg-slate-900/20 print:hidden" onClick={() => setOpen(false)}>
          <aside role="dialog" aria-label="Assistant" className="flex h-full w-full max-w-lg flex-col bg-white shadow-xl" onClick={(e) => e.stopPropagation()}>
            <header className="flex items-center justify-between border-b border-slate-100 px-4 py-3">
              <p className="flex items-center gap-2 font-semibold"><Sparkles className="h-4 w-4 text-brand-600" /> Assistant</p>
              <button aria-label="Close" className="rounded p-1 hover:bg-slate-100" onClick={() => setOpen(false)}><X className="h-5 w-5" /></button>
            </header>
            <div className="flex-1 space-y-4 overflow-y-auto p-4">
              {!items.length && (
                <div className="space-y-3 text-sm text-slate-600">
                  <p>Ask about your data, the staff handbook, or where to find something. Answers use only what your role can see.</p>
                  <div className="flex flex-wrap gap-2">{meta.data.examples.map((x: string) => <button key={x} className="rounded-full bg-slate-100 px-3 py-1 text-xs hover:bg-slate-200" onClick={() => ask(x)}>{x}</button>)}</div>
                </div>
              )}
              {items.map((a, i) => (
                <div key={a.id ?? i} className="space-y-2">
                  <p className="ml-auto w-fit max-w-[85%] rounded-2xl rounded-br-sm bg-brand-600 px-3 py-2 text-sm text-white">{a.question}</p>
                  <div className="rounded-2xl rounded-bl-sm bg-slate-50 p-3 text-sm">
                    {a.error ? <p className="text-rose-700">{a.error}</p> : !a.answerable ? <p className="text-amber-800">{a.explanation || 'This could not be answered from what you can see.'}</p> : a.intent === 'REPORT' ? <ReportAnswer a={a} exp={exp} /> : a.intent === 'POLICY' ? (
                      <div className="space-y-2"><p className="whitespace-pre-line">{a.answer}</p><div className="flex flex-wrap gap-2">{a.sources.map((s: any) => <Link key={s.slug} to={`/staff/policies/${s.slug}`} onClick={() => setOpen(false)} className="inline-flex items-center gap-1 rounded bg-white px-2 py-1 text-xs text-brand-700 ring-1 ring-slate-200 hover:bg-slate-50"><BookOpen className="h-3 w-3" /> {s.title}</Link>)}</div><p className="text-xs text-slate-500">{a.explanation}</p></div>
                    ) : a.intent === 'NAVIGATE' ? (
                      <div className="space-y-2"><p>{a.explanation}</p><button className="btn-secondary btn-sm" onClick={() => { setOpen(false); nav(a.page.path); }}>Open {a.page.label} <ArrowRight className="h-4 w-4" /></button></div>
                    ) : null}
                    {a.id && !a.error && <div className="mt-2 flex items-center gap-2 text-xs text-slate-400">{a.helpful == null ? <><span>Helpful?</span><button aria-label="Helpful" onClick={() => feedback(a, true)} className="hover:text-emerald-600"><ThumbsUp className="h-3.5 w-3.5" /></button><button aria-label="Not helpful" onClick={() => feedback(a, false)} className="hover:text-rose-600"><ThumbsDown className="h-3.5 w-3.5" /></button></> : <span>Thanks for the feedback</span>}</div>}
                  </div>
                </div>
              ))}
              {busy && <div className="flex items-center gap-2 text-sm text-slate-500"><Spinner className="h-4 w-4" /> Thinking…</div>}
              <div ref={end} />
            </div>
            <form className="border-t border-slate-100 p-3" onSubmit={(e) => { e.preventDefault(); ask(q); }}>
              <div className="flex gap-2"><input autoFocus className="input flex-1" maxLength={300} placeholder="e.g. Who is below 75% this week?" value={q} onChange={(e) => setQ(e.target.value)} /><button className="btn-primary" disabled={busy || q.trim().length < 3}>Ask</button></div>
              <p className="mt-2 text-[11px] leading-snug text-slate-400">The AI sees only your question (phone numbers and e-mails masked) and the names of reports, pages and policies you can use — never records. Answers are suggestions; check before acting. Questions are logged.</p>
            </form>
          </aside>
        </div>
      )}
    </>
  );
}

function ReportAnswer({ a, exp }: { a: Answer; exp: (a: Answer, f: 'xlsx' | 'pdf') => void }) {
  const rows: any[] = a.rows ?? [];
  const cols: string[] = (a.columns ?? []).filter((c: string) => rows.some((r) => c in r));
  return (
    <div className="space-y-2">
      <p className="font-medium">{a.explanation}</p>
      <div className="rounded bg-white p-2 text-xs text-slate-600 ring-1 ring-slate-100">
        <p className="flex items-center gap-1 font-medium"><Info className="h-3.5 w-3.5" /> How this answer was made</p>
        <p>Report: <b>{a.used.title}</b> · {a.used.period}</p>
        <p>Filters: {a.used.filters.length ? a.used.filters.join('; ') : 'none'}{a.used.ignoredFilters.length > 0 && <span className="text-amber-700"> (not applied: {a.used.ignoredFilters.join('; ')})</span>}</p>
        {a.used.sort && <p>Sorted by {a.used.sort}</p>}
        <p>{a.used.rowsMatching} of {a.used.rowsInReport} rows match{a.shown < a.used.rowsMatching ? `; showing ${a.shown}` : ''}</p>
      </div>
      {rows.length ? <div className="max-h-72 overflow-auto rounded ring-1 ring-slate-100"><table className="min-w-full divide-y divide-slate-100 bg-white text-xs"><thead className="sticky top-0 bg-slate-50"><tr>{cols.map((c) => <th key={c} className="px-2 py-1 text-left font-medium text-slate-600">{c}</th>)}</tr></thead><tbody className="divide-y divide-slate-100">{rows.map((r, i) => <tr key={i}>{cols.map((c) => <td key={c} className="whitespace-nowrap px-2 py-1">{cell(r[c])}</td>)}</tr>)}</tbody></table></div> : <p className="text-slate-500">No rows match.</p>}
      <div className="flex gap-2"><button className="btn-secondary btn-sm" onClick={() => exp(a, 'xlsx')}><Download className="h-4 w-4" /> Excel</button><button className="btn-secondary btn-sm" onClick={() => exp(a, 'pdf')}><FileText className="h-4 w-4" /> PDF</button></div>
    </div>
  );
}
