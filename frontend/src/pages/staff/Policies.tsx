import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { BookOpen, Pencil, Plus } from 'lucide-react';
import { api } from '@/lib/api';
import { useGet, useMut } from '@/lib/hooks';
import { dt } from '@/lib/format';
import { Badge, Card, Empty, Input, Modal, PageHeader, PageLoader, Textarea } from '@/components/ui';

/** HR policies and staff handbook (client document §5 "Policy help"). The assistant answers from published pages only. */
export default function Policies() {
  const { slug } = useParams();
  return slug ? <PolicyPage slug={slug} /> : <PolicyList />;
}

function PolicyList() {
  const { data, isLoading } = useGet<any>('/assistant/policies');
  const [edit, setEdit] = useState<any>(null);
  if (isLoading || !data) return <PageLoader />;
  const cats = [...new Set<string>(data.items.map((p: any) => p.category))];
  return (
    <div className="space-y-6">
      <PageHeader title="Policies & handbook" subtitle="HR policies for staff. You can also ask the assistant — it answers from these pages and links them." actions={data.canEdit && <button className="btn-primary" onClick={() => setEdit({ title: '', category: 'General', body: '', published: false })}><Plus className="h-4 w-4" /> New page</button>} />
      {data.canEdit && <p className="text-sm text-slate-500">Draft pages are visible only to HR. Pages starting with "TEMPLATE" are starting points: replace the text with the academy's policy before publishing.</p>}
      {cats.length ? cats.map((c) => <Card key={c} title={c} bodyClass="p-0"><ul className="divide-y divide-slate-100">{data.items.filter((p: any) => p.category === c).map((p: any) => <li key={p.id}><Link to={`/staff/policies/${p.slug}`} className="flex items-center justify-between px-5 py-3 hover:bg-slate-50"><span className="flex items-center gap-2"><BookOpen className="h-4 w-4 text-slate-400" />{p.title}</span><span className="flex items-center gap-2 text-xs text-slate-500">{!p.published && <Badge status="PENDING">Draft</Badge>}v{p.version} · {dt(p.updatedAt)}</span></Link></li>)}</ul></Card>) : <Empty title="No policy pages yet" />}
      {edit && <PolicyEditor p={edit} onClose={() => setEdit(null)} />}
    </div>
  );
}

function PolicyPage({ slug }: { slug: string }) {
  const { data: p, isLoading } = useGet<any>(`/assistant/policies/${slug}`);
  const list = useGet<any>('/assistant/policies');
  const [edit, setEdit] = useState<any>(null);
  if (isLoading || !p) return <PageLoader />;
  return (
    <div className="space-y-6">
      <PageHeader title={p.title} subtitle={`${p.category} · version ${p.version} · updated ${dt(p.updatedAt)}${p.updatedBy ? ` by ${p.updatedBy}` : ''}`} back={<Link to="/staff/policies" className="link text-sm">← All policies</Link>} actions={list.data?.canEdit && <button className="btn-secondary" onClick={() => setEdit(p)}><Pencil className="h-4 w-4" /> Edit</button>} />
      {!p.published && <p className="rounded bg-amber-50 p-2 text-sm text-amber-800">Draft — not visible to staff and not used by the assistant.</p>}
      <Card><div className="whitespace-pre-line text-sm leading-relaxed text-slate-800">{p.body}</div></Card>
      {edit && <PolicyEditor p={edit} onClose={() => setEdit(null)} />}
    </div>
  );
}

function PolicyEditor({ p, onClose }: { p: any; onClose: () => void }) {
  const nav = useNavigate();
  const [f, setF] = useState({ title: p.title, category: p.category, body: p.body, published: !!p.published });
  const save = useMut(() => (p.slug ? api(`/assistant/policies/${p.slug}`, { method: 'PUT', body: f }) : api('/assistant/policies', { body: f })), {
    success: 'Saved', invalidate: ['/assistant/policies'], onSuccess: (r: any) => { onClose(); if (!p.slug) nav(`/staff/policies/${r.slug}`); },
  });
  return (
    <Modal open onClose={onClose} title={p.slug ? `Edit ${p.title}` : 'New policy page'} size="xl" footer={<><button className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={save.isPending || f.title.length < 3 || f.body.length < 10} onClick={() => save.mutate(undefined)}>Save</button></>}>
      <div className="space-y-3">
        <div className="grid gap-3 sm:grid-cols-2"><Input label="Title" value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} /><Input label="Category" value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })} /></div>
        <Textarea label="Text" rows={16} value={f.body} onChange={(e) => setF({ ...f, body: e.target.value })} />
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.published} onChange={(e) => setF({ ...f, published: e.target.checked })} /> Published (visible to all staff and used by the assistant)</label>
        <p className="text-xs text-slate-500">Every change is kept in the audit log with the previous text.</p>
      </div>
    </Modal>
  );
}
