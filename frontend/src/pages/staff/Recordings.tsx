import { useState } from 'react';
import { ExternalLink, Plus, Sparkles, Trash2, Video } from 'lucide-react';
import { api, qs } from '@/lib/api';
import { useGet, useMut } from '@/lib/hooks';
import { useAuth } from '@/lib/auth';
import { Badge, Card, Empty, Input, Modal, PageHeader, PageLoader, Spinner, Tabs, Textarea } from '@/components/ui';
import { ACTIVITY_TYPES, AiSuggest, BatchFilter, BatchSubjectFields, dayLabel, todayIso, useTeachingOptions } from '@/components/teaching';

/** Faculty modules 3 and 8: class recordings (links only, AI summary and tags) and class activities logged per class. */
export default function Recordings() {
  const [tab, setTab] = useState<'recordings' | 'activities'>('recordings');
  const [batchId, setBatchId] = useState('');
  const opts = useTeachingOptions();
  if (opts.isLoading) return <PageLoader />;
  return (
    <div className="space-y-6">
      <PageHeader title="Recordings & activities" subtitle="Links to class recordings, and the activities run in each class." />
      <div className="flex flex-wrap items-end gap-3"><BatchFilter batches={opts.batches} value={batchId} onChange={setBatchId} /></div>
      <Tabs value={tab} onChange={setTab} tabs={[{ key: 'recordings', label: 'Class recordings' }, { key: 'activities', label: 'Class activities' }]} />
      {tab === 'recordings' ? <RecordingList batchId={batchId} opts={opts} /> : <ActivityList batchId={batchId} opts={opts} />}
    </div>
  );
}

function RecordingList({ batchId, opts }: { batchId: string; opts: ReturnType<typeof useTeachingOptions> }) {
  const { can } = useAuth();
  const [q, setQ] = useState('');
  const { data, isLoading } = useGet<any>(`/classwork/recordings${qs({ batchId, q })}`);
  const [add, setAdd] = useState(false);
  const del = useMut((id: string) => api(`/classwork/recordings/${id}`, { method: 'DELETE' }), { success: 'Recording removed', invalidate: ['/classwork/recordings'] });
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <Input label="Search title or tag" value={q} onChange={(e) => setQ(e.target.value)} />
        {can('attendance:mark', 'academics:manage') && opts.batches.length > 0 && <button className="btn-primary" onClick={() => setAdd(true)}><Plus className="h-4 w-4" /> Add recording link</button>}
      </div>
      {isLoading || !data ? <Spinner /> : data.items.length ? (
        <div className="grid gap-4 md:grid-cols-2">
          {data.items.map((x: any) => (
            <Card key={x.id} title={<a className="link flex items-center gap-1" href={x.url} target="_blank" rel="noreferrer noopener">{x.title} <ExternalLink className="h-3.5 w-3.5" /></a>}
              actions={x.canEdit && <button className="btn-ghost p-1.5 text-rose-600" title="Remove" onClick={() => confirm(`Remove "${x.title}"?`) && del.mutate(x.id)}><Trash2 className="h-4 w-4" /></button>}>
              <div className="space-y-2 text-sm">
                <div className="text-xs text-slate-500">{x.batch?.code}{x.subject ? ` · ${x.subject.name}` : ''} · {dayLabel(x.recordedOn)} · {x.teacher?.name}</div>
                {x.summary && <p>{x.summary}{x.aiSummarized && <Badge className="ml-2 bg-violet-50 text-violet-700">AI summary, reviewed</Badge>}</p>}
                {x.tags.length > 0 && <div className="flex flex-wrap gap-1">{x.tags.map((t: string) => <Badge key={t}>{t}</Badge>)}</div>}
              </div>
            </Card>
          ))}
        </div>
      ) : <Empty icon={<Video className="h-6 w-6" />} title="No recordings yet" />}
      {add && <RecordingForm opts={opts} defaultBatch={batchId || opts.batches[0].id} onClose={() => setAdd(false)} />}
    </div>
  );
}

function RecordingForm({ opts, defaultBatch, onClose }: { opts: ReturnType<typeof useTeachingOptions>; defaultBatch: string; onClose: () => void }) {
  const [v, setV] = useState<any>({ batchId: defaultBatch, subjectId: '', title: '', url: '', description: '', recordedOn: todayIso(), summary: '', tags: '', aiSummarized: false });
  const set = (k: string, val: any) => setV((x: any) => ({ ...x, [k]: val }));
  const tags = String(v.tags).split(',').map((t) => t.trim()).filter(Boolean);
  const save = useMut(() => api('/classwork/recordings', { body: { batchId: v.batchId, subjectId: v.subjectId || null, title: v.title, url: v.url.trim(), description: v.description || null, recordedOn: v.recordedOn, summary: v.summary || null, tags, aiSummarized: v.aiSummarized } }), { success: 'Recording added', invalidate: ['/classwork/recordings'], onSuccess: onClose });
  const sum = useMut(() => api('/classwork/recordings/summarize', { body: { batchId: v.batchId, subjectId: v.subjectId || null, title: v.title, description: v.description || null } }), {
    success: 'Summary ready. Please review it.', onSuccess: (d: any) => setV((x: any) => ({ ...x, summary: d.summary, tags: d.tags.join(', '), aiSummarized: true })),
  });
  return (
    <Modal open onClose={onClose} size="lg" title="Add a class recording link"
      footer={<><button className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={save.isPending || v.title.trim().length < 2 || !/^https:\/\//i.test(v.url.trim())} onClick={() => save.mutate(undefined)}>{save.isPending ? <Spinner /> : 'Save'}</button></>}>
      <div className="grid gap-3 sm:grid-cols-2">
        <BatchSubjectFields batches={opts.batches} batchId={v.batchId} subjectId={v.subjectId} onBatch={(b) => setV({ ...v, batchId: b, subjectId: '' })} onSubject={(s) => set('subjectId', s)} />
        <Input label="Title" required value={v.title} onChange={(e) => set('title', e.target.value)} />
        <Input label="Class date" type="date" value={v.recordedOn} max={todayIso()} onChange={(e) => set('recordedOn', e.target.value)} />
        <div className="sm:col-span-2"><Input label="Link (https://…)" required value={v.url} onChange={(e) => set('url', e.target.value)} hint="A link only (Google Drive, YouTube unlisted, Zoom cloud…). Files are not uploaded here." /></div>
      </div>
      <div className="mt-3 space-y-3">
        <Textarea label="Description" rows={3} value={v.description} onChange={(e) => set('description', e.target.value)} />
        {opts.aiDraft && <AiSuggest label="Summarise and tag" busy={sum.isPending} disabled={v.title.trim().length < 2} onClick={() => sum.mutate(undefined)} note="The AI only reads the title and description you typed above (it does not open the link). Review the summary and tags before saving." />}
        <Textarea label="Summary" rows={3} value={v.summary} onChange={(e) => set('summary', e.target.value)} />
        <Input label="Topic tags (comma-separated)" value={v.tags} onChange={(e) => set('tags', e.target.value)} />
      </div>
    </Modal>
  );
}

function ActivityList({ batchId, opts }: { batchId: string; opts: ReturnType<typeof useTeachingOptions> }) {
  const { can } = useAuth();
  const { data, isLoading } = useGet<any>(`/classwork/activities${qs({ batchId })}`);
  const [add, setAdd] = useState(false);
  const del = useMut((id: string) => api(`/classwork/activities/${id}`, { method: 'DELETE' }), { success: 'Activity removed', invalidate: ['/classwork/activities'] });
  return (
    <div className="space-y-4">
      {can('attendance:mark', 'academics:manage') && opts.batches.length > 0 && <button className="btn-primary" onClick={() => setAdd(true)}><Plus className="h-4 w-4" /> Log an activity</button>}
      {isLoading || !data ? <Spinner /> : data.items.length ? (
        <Card bodyClass="p-0">
          <ul className="divide-y divide-slate-100">
            {data.items.map((x: any) => (
              <li key={x.id} className="flex items-start justify-between gap-3 px-5 py-3 text-sm">
                <div>
                  <div className="font-medium">{x.title} <Badge>{ACTIVITY_TYPES[x.type] ?? x.type}</Badge>{x.aiSuggested && <Badge className="ml-1 bg-violet-50 text-violet-700">AI idea</Badge>}</div>
                  <div className="text-xs text-slate-500">{dayLabel(x.date)} · {x.batch?.code}{x.subject ? ` · ${x.subject.name}` : ''} · {x.teacher?.name}</div>
                  {x.description && <p className="mt-1 whitespace-pre-line text-slate-700">{x.description}</p>}
                </div>
                {x.canEdit && <button className="btn-ghost p-1.5 text-rose-600" title="Remove" onClick={() => confirm(`Remove "${x.title}"?`) && del.mutate(x.id)}><Trash2 className="h-4 w-4" /></button>}
              </li>
            ))}
          </ul>
        </Card>
      ) : <Empty title="No activities logged yet" />}
      {add && <ActivityForm opts={opts} defaultBatch={batchId || opts.batches[0].id} onClose={() => setAdd(false)} />}
    </div>
  );
}

function ActivityForm({ opts, defaultBatch, onClose }: { opts: ReturnType<typeof useTeachingOptions>; defaultBatch: string; onClose: () => void }) {
  const [v, setV] = useState<any>({ batchId: defaultBatch, subjectId: '', date: todayIso(), type: 'DISCUSSION', title: '', description: '', topic: '', aiSuggested: false });
  const set = (k: string, val: any) => setV((x: any) => ({ ...x, [k]: val }));
  const [ideas, setIdeas] = useState<any[]>([]);
  const save = useMut(() => api('/classwork/activities', { body: { batchId: v.batchId, subjectId: v.subjectId || null, date: v.date, type: v.type, title: v.title, description: v.description || null, aiSuggested: v.aiSuggested } }), { success: 'Activity logged', invalidate: ['/classwork/activities'], onSuccess: onClose });
  const suggest = useMut(() => api('/classwork/activities/suggest', { body: { batchId: v.batchId, subjectId: v.subjectId || null, topic: v.topic } }), { onSuccess: (d: any) => setIdeas(d.activities) });
  return (
    <Modal open onClose={onClose} size="lg" title="Log a class activity"
      footer={<><button className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={save.isPending || v.title.trim().length < 2} onClick={() => save.mutate(undefined)}>{save.isPending ? <Spinner /> : 'Save'}</button></>}>
      <div className="grid gap-3 sm:grid-cols-2">
        <BatchSubjectFields batches={opts.batches} batchId={v.batchId} subjectId={v.subjectId} onBatch={(b) => setV({ ...v, batchId: b, subjectId: '' })} onSubject={(s) => set('subjectId', s)} />
        <Input label="Class date" type="date" value={v.date} max={todayIso()} onChange={(e) => set('date', e.target.value)} />
        <label className="text-sm"><span className="label">Type</span><select className="input" value={v.type} onChange={(e) => set('type', e.target.value)}>{Object.entries(ACTIVITY_TYPES).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
        <div className="sm:col-span-2"><Input label="Title" required value={v.title} onChange={(e) => set('title', e.target.value)} /></div>
      </div>
      <div className="mt-3 space-y-3">
        <Textarea label="What was done" rows={3} value={v.description} onChange={(e) => set('description', e.target.value)} />
        {opts.aiDraft && (
          <div className="space-y-2">
            <Input label="Topic, for activity ideas" value={v.topic} onChange={(e) => set('topic', e.target.value)} />
            <AiSuggest label="Suggest activities" busy={suggest.isPending} disabled={v.topic.trim().length < 2} onClick={() => suggest.mutate(undefined)} />
            {ideas.map((i, k) => (
              <button key={k} type="button" className="block w-full rounded-lg border border-slate-200 p-2 text-left text-sm hover:bg-slate-50" onClick={() => setV({ ...v, type: i.type, title: i.title, description: i.description, aiSuggested: true })}>
                <Sparkles className="mr-1 inline h-3.5 w-3.5 text-violet-600" /><span className="font-medium">{i.title}</span> · {ACTIVITY_TYPES[i.type]}<div className="text-xs text-slate-600">{i.description}</div>
              </button>
            ))}
          </div>
        )}
      </div>
    </Modal>
  );
}
