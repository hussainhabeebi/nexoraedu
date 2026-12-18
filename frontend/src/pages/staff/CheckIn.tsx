import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import QRCode from 'qrcode';
import { LogIn, LogOut, MonitorSmartphone, Printer, QrCode, RefreshCw } from 'lucide-react';
import { api, download, qs } from '@/lib/api';
import { useGet, useMut } from '@/lib/hooks';
import { Badge, Card, Empty, Input, Modal, PageHeader, PageLoader, Spinner, Stat, Tabs, Textarea } from '@/components/ui';

/** DD-MM-YYYY and 12-hour time in Asia/Kolkata (the academy's standard). */
const TZ = 'Asia/Kolkata';
const ddmmyyyy = (v: string | Date) => {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: TZ, day: '2-digit', month: '2-digit', year: 'numeric' }).formatToParts(new Date(v)).map((x) => [x.type, x.value]));
  return `${p.day}-${p.month}-${p.year}`;
};
const dayLabel = (iso: string) => `${iso.slice(8, 10)}-${iso.slice(5, 7)}-${iso.slice(0, 4)}`;
const time = (v?: string | null) => (v ? new Intl.DateTimeFormat('en-IN', { timeZone: TZ, hour: 'numeric', minute: '2-digit', hour12: true }).format(new Date(v)) : '—');
const methodLabel = (c: any) => (c.method === 'QR' ? `QR · ${c.point?.name ?? ''}` : `Manual · ${c.mode === 'ONLINE' ? 'online class' : 'offline'}`);

/** The signed-in staff member's own check-in: by scanned QR (?point=…) or manually. */
function MyCheckIn() {
  const [sp, setSp] = useSearchParams();
  const pointCode = sp.get('point');
  const me = useGet<any>('/checkin/me');
  const point = useGet<any>(pointCode ? `/checkin/points/resolve?code=${encodeURIComponent(pointCode)}` : null, { retry: false });
  const [manual, setManual] = useState<'' | 'ONLINE' | 'OFFLINE'>('');
  const [note, setNote] = useState('');
  // Location only when Settings → Check-in asks for it, and only for classes at the academy.
  const checkIn = useMut(async (body: any) => api('/checkin', { body: me.data?.captureLocation && body.mode === 'OFFLINE' ? { ...body, ...(await currentLocation()) } : body }), { success: 'Checked in', invalidate: ['/checkin'], onSuccess: () => { setManual(''); setNote(''); if (pointCode) { sp.delete('point'); setSp(sp, { replace: true }); } } });
  const checkOut = useMut(() => api('/checkin/checkout', { body: {} }), { success: 'Checked out', invalidate: ['/checkin'] });
  if (me.isLoading || !me.data) return <PageLoader />;
  const t = me.data.todayCheckIn;

  return (
    <div className="space-y-6">
      <Card title={`Today · ${dayLabel(me.data.today)}`}>
        {t ? (
          <div className="space-y-3 text-sm">
            <p className="flex flex-wrap items-center gap-2"><Badge status="ACTIVE">Checked in at {time(t.checkInAt)}</Badge><span className="text-slate-600">{methodLabel(t)}</span>{t.checkOutAt && <Badge status="COMPLETED">Checked out at {time(t.checkOutAt)}</Badge>}</p>
            {t.note && <p className="text-slate-600">Note: {t.note}</p>}
            {!t.checkOutAt && <button className="btn-secondary" disabled={checkOut.isPending} onClick={() => checkOut.mutate(undefined)}><LogOut className="h-4 w-4" /> Check out</button>}
          </div>
        ) : pointCode ? (
          point.isLoading ? <Spinner className="h-5 w-5" /> : point.error ? (
            <p className="rounded-lg bg-rose-50 p-3 text-sm text-rose-800">{point.error.message}</p>
          ) : (
            <div className="space-y-3">
              <p className="text-sm">You scanned the QR code at <b>{point.data?.name}</b>.</p>
              <button className="btn-primary w-full py-3 text-base sm:w-auto" disabled={checkIn.isPending} onClick={() => checkIn.mutate({ pointCode, mode: 'OFFLINE' })}><LogIn className="h-5 w-5" /> Check in here</button>
            </div>
          )
        ) : (
          <div className="space-y-4">
            <p className="text-sm text-slate-600">For a class in the academy, scan the <b>check-in QR code</b> with your phone camera. For an online class, check in here.</p>
            {me.data.captureLocation && <p className="rounded bg-sky-50 p-2 text-xs text-sky-800">For classes at the academy, your phone's location is recorded once with your check-in so Admin can review unusual check-ins. Online check-ins never record a location. You can refuse the browser's location prompt; you can still check in.</p>}
            <div className="flex flex-wrap gap-2">
              <button className="btn-primary py-3" onClick={() => setManual('ONLINE')}><MonitorSmartphone className="h-5 w-5" /> Online class</button>
              <button className="btn-secondary py-3" onClick={() => setManual('OFFLINE')}><LogIn className="h-5 w-5" /> Offline, without the QR</button>
            </div>
            {manual && (
              <div className="space-y-3 rounded-lg border border-slate-200 p-3">
                <Textarea label={manual === 'OFFLINE' ? 'Reason for checking in without the QR' : 'Note (optional)'} required={manual === 'OFFLINE'} rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder={manual === 'OFFLINE' ? 'e.g. QR code missing in the classroom' : 'e.g. Batch FSD-2026-12 on Google Meet'} />
                <button className="btn-primary" disabled={checkIn.isPending || (manual === 'OFFLINE' && note.trim().length < 3)} onClick={() => checkIn.mutate({ mode: manual, note: note.trim() || undefined })}>{checkIn.isPending && <Spinner className="h-4 w-4 text-white" />} Check in ({manual === 'ONLINE' ? 'online class' : 'offline'})</button>
              </div>
            )}
          </div>
        )}
      </Card>

      <Card title="This month" bodyClass="p-0">
        {me.data.items.length ? (
          <table className="min-w-full divide-y divide-slate-100 text-sm">
            <thead className="bg-slate-50"><tr><th className="th">Date</th><th className="th">Check-in</th><th className="th">Check-out</th><th className="th">How</th></tr></thead>
            <tbody className="divide-y divide-slate-100">{me.data.items.map((c: any) => <tr key={c.id}><td className="td">{dayLabel(c.date)}</td><td className="td">{time(c.checkInAt)}</td><td className="td">{time(c.checkOutAt)}</td><td className="td">{methodLabel(c)}</td></tr>)}</tbody>
          </table>
        ) : <Empty title="No check-ins this month" />}
      </Card>
    </div>
  );
}

/** Admin / Academic Manager: everyone's check-ins for a day, with late and missed teachers. */
function DailyReport() {
  const [date, setDate] = useState(() => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date()));
  const { data, isLoading } = useGet<any>(`/checkin/report${qs({ date })}`);
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end gap-3">
        <label className="text-sm"><span className="label">Date</span><input type="date" className="input" value={date} onChange={(e) => setDate(e.target.value)} /></label>
        <button className="btn-secondary" onClick={() => download(`/checkin/report${qs({ date, format: 'csv' })}`, `check-ins-${date}.csv`)}>Export</button>
      </div>
      {isLoading || !data ? <PageLoader /> : (
        <>
          <div className="grid gap-4 sm:grid-cols-4">
            <Stat label="Checked in" value={data.summary.checkedIn} tone="green" />
            <Stat label={`Late (> ${data.graceMinutes} min after first class)`} value={data.summary.late} tone="amber" />
            <Stat label="Missed (had classes, no check-in)" value={data.summary.missed} tone="rose" />
            <Stat label="QR / manual / online" value={`${data.summary.qr} / ${data.summary.manual} / ${data.summary.online}`} />
          </div>
          <Card title={`Staff check-ins · ${dayLabel(data.date)}`} bodyClass="p-0">
            {data.rows.length || data.missed.length ? (
              <table className="min-w-full divide-y divide-slate-100 text-sm">
                <thead className="bg-slate-50"><tr><th className="th">Staff</th><th className="th">Status</th><th className="th">Check-in</th><th className="th">Check-out</th><th className="th">How</th><th className="th">First class</th><th className="th">Note</th></tr></thead>
                <tbody className="divide-y divide-slate-100">
                  {data.missed.map((m: any) => <tr key={`m-${m.user.id}`} className="bg-rose-50/40"><td className="td font-medium">{m.user.name}</td><td className="td"><Badge status="FAILED">Missed</Badge></td><td className="td">—</td><td className="td">—</td><td className="td">—</td><td className="td">{time(m.firstClassAt)}</td><td className="td" /></tr>)}
                  {data.rows.map((c: any) => <tr key={c.id}><td className="td font-medium">{c.user?.name}</td><td className="td">{c.late ? <Badge status="PENDING">Late {c.lateMinutes} min</Badge> : <Badge status="ACTIVE">On time</Badge>}</td><td className="td">{time(c.checkInAt)}</td><td className="td">{time(c.checkOutAt)}</td><td className="td">{methodLabel(c)}</td><td className="td">{time(c.firstClassAt)}</td><td className="td max-w-xs text-xs text-slate-600">{c.note}</td></tr>)}
                </tbody>
              </table>
            ) : <Empty title="No check-ins for this day" />}
          </Card>
        </>
      )}
    </div>
  );
}

function QrImage({ url }: { url: string }) {
  const [src, setSrc] = useState('');
  useEffect(() => { QRCode.toDataURL(url, { margin: 1, width: 320 }).then(setSrc); }, [url]);
  return src ? <img src={src} alt="Check-in QR code" className="mx-auto h-64 w-64" /> : <Spinner className="h-6 w-6" />;
}

/** The phone's location once (resolves to {} when refused, unavailable or slow — check-in never waits long). */
function currentLocation(): Promise<{ latitude?: number; longitude?: number; accuracyM?: number }> {
  return new Promise((resolve) => {
    if (!('geolocation' in navigator)) return resolve({});
    const done = setTimeout(() => resolve({}), 9000);
    navigator.geolocation.getCurrentPosition(
      (p) => { clearTimeout(done); resolve({ latitude: Math.round(p.coords.latitude * 1e5) / 1e5, longitude: Math.round(p.coords.longitude * 1e5) / 1e5, accuracyM: Math.round(p.coords.accuracy) }); },
      () => { clearTimeout(done); resolve({}); },
      { enableHighAccuracy: true, timeout: 8000, maximumAge: 60000 },
    );
  });
}

/** Admin / Academic Manager: unusual check-ins to review (Faculty module 2 AI feature, plain rules). */
function Review() {
  const [range, setRange] = useState({ from: '', to: '' });
  const { data, isLoading } = useGet<any>(`/checkin/flags${qs({ from: range.from || undefined, to: range.to || undefined })}`);
  const [open, setOpen] = useState<any>(null);
  const [note, setNote] = useState('');
  const review = useMut((decision: 'OK' | 'FOLLOW_UP') => api(`/checkin/${open.id}/review`, { body: { decision, note: note.trim() || undefined } }), { success: 'Review saved', invalidate: ['/checkin/flags', '/administration'], onSuccess: () => { setOpen(null); setNote(''); } });
  if (isLoading || !data) return <PageLoader />;
  return (
    <div className="space-y-4">
      <Card title={`Unusual check-ins · ${data.pending} to review`} actions={<div className="flex gap-2"><Input type="date" value={range.from || data.from} onChange={(e) => setRange({ ...range, from: e.target.value })} /><Input type="date" value={range.to || data.to} onChange={(e) => setRange({ ...range, to: e.target.value })} /></div>} bodyClass="p-0">
        <p className="px-5 py-3 text-xs text-slate-500">Flagged when someone checks in outside {data.settings.earliestTime}–{data.settings.latestTime}, more than {data.settings.unusualMinutes} minutes from their usual time, away from the check-in point (when locations are recorded), or manually without the QR {data.settings.manualRepeatCount}+ times in 14 days. A flag is a question, not a finding: record what you found.</p>
        {data.items.length ? (
          <table className="min-w-full divide-y divide-slate-100 text-sm">
            <thead className="bg-slate-50"><tr><th className="th">Date</th><th className="th">Staff</th><th className="th">Check-in</th><th className="th">Why flagged</th><th className="th">Review</th></tr></thead>
            <tbody className="divide-y divide-slate-100">{data.items.map((c: any) => (
              <tr key={c.id}>
                <td className="td">{dayLabel(c.date)}</td><td className="td font-medium">{c.user?.name}</td><td className="td">{time(c.checkInAt)} · {methodLabel(c)}</td>
                <td className="td">{c.flags.map((f: any) => <p key={f.code} className="text-amber-800">⚑ {f.message}</p>)}</td>
                <td className="td">{c.review ? <span className="text-xs"><Badge status={c.review.decision === 'OK' ? 'APPROVED' : 'PENDING'}>{c.review.decision === 'OK' ? 'OK' : 'Follow up'}</Badge> {c.review.reviewedBy}{c.review.note ? ` · ${c.review.note}` : ''}</span> : <button className="btn-secondary btn-sm" onClick={() => { setOpen(c); setNote(''); }}>Review</button>}</td>
              </tr>
            ))}</tbody>
          </table>
        ) : <Empty title="Nothing unusual in this period" />}
      </Card>
      <Modal open={!!open} onClose={() => setOpen(null)} title={open ? `Review · ${open.user?.name} · ${dayLabel(open.date)}` : ''} footer={<><button className="btn-secondary" disabled={review.isPending} onClick={() => review.mutate('OK')}>It's fine</button><button className="btn-primary" disabled={review.isPending || note.trim().length < 3} onClick={() => review.mutate('FOLLOW_UP')}>Follow up</button></>}>
        {open && <div className="space-y-3 text-sm">{open.flags.map((f: any) => <p key={f.code}>⚑ {f.message}</p>)}{open.note && <p className="text-slate-600">Their note: {open.note}</p>}<Textarea label="Note (required to follow up)" rows={2} value={note} onChange={(e) => setNote(e.target.value)} /><p className="text-xs text-slate-500">The review is saved with your name and cannot be changed.</p></div>}
      </Modal>
    </div>
  );
}

function PointPlace({ p, onClose }: { p: any; onClose: () => void }) {
  const [f, setF] = useState({ latitude: p.latitude ?? '', longitude: p.longitude ?? '', radiusM: p.radiusM ?? '' });
  const [busy, setBusy] = useState(false);
  const save = useMut(() => api(`/checkin/points/${p.id}`, { method: 'PATCH', body: { latitude: f.latitude === '' ? null : Number(f.latitude), longitude: f.longitude === '' ? null : Number(f.longitude), radiusM: f.radiusM === '' ? null : Number(f.radiusM) } }), { success: 'Location saved', invalidate: ['/checkin/points'], onSuccess: onClose });
  return (
    <Modal open onClose={onClose} title={`Location · ${p.name}`} footer={<><button className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={save.isPending} onClick={() => save.mutate(undefined)}>Save</button></>}>
      <div className="space-y-3">
        <p className="text-sm text-slate-600">Used only to flag check-ins made far from this point (when Settings → Check-in records locations). Stand at the point and tap the button, or type the coordinates.</p>
        <button className="btn-secondary btn-sm" disabled={busy} onClick={async () => { setBusy(true); const l = await currentLocation(); setBusy(false); if (l.latitude != null) setF({ ...f, latitude: l.latitude, longitude: l.longitude! }); }}>{busy ? 'Finding…' : 'Use my current location'}</button>
        <div className="grid gap-3 sm:grid-cols-3"><Input label="Latitude" value={f.latitude} onChange={(e) => setF({ ...f, latitude: e.target.value })} /><Input label="Longitude" value={f.longitude} onChange={(e) => setF({ ...f, longitude: e.target.value })} /><Input label="Radius (m)" type="number" value={f.radiusM} onChange={(e) => setF({ ...f, radiusM: e.target.value })} placeholder="300" /></div>
      </div>
    </Modal>
  );
}

/** Admin / Academic Manager: check-in points and their printable QR codes. */
function Points() {
  const { data, isLoading } = useGet<any>('/checkin/points');
  const [name, setName] = useState('');
  const [show, setShow] = useState<any>(null);
  const [place, setPlace] = useState<any>(null);
  const add = useMut(() => api('/checkin/points', { body: { name } }), { success: 'Check-in point added', invalidate: ['/checkin/points'], onSuccess: (p: any) => { setName(''); setShow(p); } });
  const patch = useMut(({ id, ...body }: any) => api(`/checkin/points/${id}`, { method: 'PATCH', body }), { success: 'Saved', invalidate: ['/checkin/points'], onSuccess: (p: any) => show && show.id === p.id && setShow(p) });
  if (isLoading || !data) return <PageLoader />;
  const urlOf = (p: any) => `${window.location.origin}/staff/check-in?point=${encodeURIComponent(p.code)}`;
  return (
    <div className="space-y-6">
      <Card title="Add a check-in point">
        <div className="flex flex-wrap items-end gap-2">
          <div className="w-full sm:w-80"><Input label="Name" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Classroom 1, Front office" /></div>
          <button className="btn-primary" disabled={name.trim().length < 2 || add.isPending} onClick={() => add.mutate(undefined)}>Add</button>
        </div>
        <p className="mt-2 text-xs text-slate-500">Print the QR code and place it where teachers arrive. Teachers scan it with their phone camera and tap "Check in here".</p>
      </Card>
      <Card title="Check-in points" bodyClass="p-0">
        {data.items.length ? (
          <table className="min-w-full divide-y divide-slate-100 text-sm">
            <thead className="bg-slate-50"><tr><th className="th">Name</th><th className="th">Status</th><th className="th">Check-ins</th><th className="th" /></tr></thead>
            <tbody className="divide-y divide-slate-100">
              {data.items.map((p: any) => (
                <tr key={p.id}>
                  <td className="td font-medium">{p.name}</td>
                  <td className="td"><Badge status={p.isActive ? 'ACTIVE' : 'INACTIVE'}>{p.isActive ? 'Active' : 'Inactive'}</Badge></td>
                  <td className="td">{p._count?.checkIns ?? 0}</td>
                  <td className="td space-x-1 whitespace-nowrap text-right">
                    {p.isActive && <button className="btn-ghost btn-sm" onClick={() => setShow(p)}><QrCode className="h-4 w-4" /> QR code</button>}
                    <button className="btn-ghost btn-sm" onClick={() => setPlace(p)}>{p.latitude != null ? 'Location ✓' : 'Set location'}</button>
                    <button className="btn-ghost btn-sm" onClick={() => patch.mutate({ id: p.id, isActive: !p.isActive })}>{p.isActive ? 'Deactivate' : 'Activate'}</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : <Empty title="No check-in points yet" />}
      </Card>
      {place && <PointPlace p={place} onClose={() => setPlace(null)} />}
      <Modal open={!!show} onClose={() => setShow(null)} title={show ? `Check-in QR · ${show.name}` : ''}
        footer={show && <>
          <button className="btn-ghost" onClick={() => { if (window.confirm('Issue a new QR code? The printed QR for this point will stop working.')) patch.mutate({ id: show.id, newCode: true }); }}><RefreshCw className="h-4 w-4" /> New code</button>
          <button className="btn-primary" onClick={() => window.print()}><Printer className="h-4 w-4" /> Print</button>
        </>}>
        {show && (
          <div className="space-y-3 text-center">
            <p className="text-lg font-semibold">Nexora Academy · Staff check-in</p>
            <p className="text-sm text-slate-600">{show.name}</p>
            <QrImage url={urlOf(show)} />
            <p className="text-xs text-slate-500">Scan with your phone camera, then tap "Check in here". Valid from {ddmmyyyy(show.updatedAt ?? new Date())}.</p>
          </div>
        )}
      </Modal>
    </div>
  );
}

export default function CheckIn() {
  const access = useGet<any>('/checkin/access', { staleTime: 60_000 });
  const [tab, setTab] = useState<'me' | 'report' | 'review' | 'points'>('me');
  const manage = !!access.data?.manage;
  return (
    <div>
      <PageHeader title="Check-in" subtitle="Teachers check in once a day: scan the QR code for classes at the academy, or check in here for online classes." />
      {manage && <Tabs value={tab} onChange={setTab} tabs={[{ key: 'me', label: 'My check-in' }, { key: 'report', label: 'Staff check-ins' }, { key: 'review', label: 'For review' }, { key: 'points', label: 'QR check-in points' }]} />}
      {tab === 'me' && <MyCheckIn />}
      {manage && tab === 'report' && <DailyReport />}
      {manage && tab === 'review' && <Review />}
      {manage && tab === 'points' && <Points />}
    </div>
  );
}
