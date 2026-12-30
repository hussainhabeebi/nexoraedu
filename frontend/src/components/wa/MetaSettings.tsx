/** Settings → WhatsApp: direct sending of broadcasts through the Meta Graph API. */
import { useEffect, useState } from 'react';
import { CheckCircle2, Copy, TriangleAlert, XCircle } from 'lucide-react';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import { useGet, useMut } from '@/lib/hooks';
import { Badge, Card, Input, PageLoader, Spinner } from '@/components/ui';
import { dailyLimitLabel } from './WaKit';

export default function MetaSettings() {
  const { data, isLoading } = useGet<any>('/whatsapp/meta/config');
  const [f, setF] = useState<any>(null);
  useEffect(() => {
    if (data) setF({ enabled: data.enabled, phoneNumberId: data.phoneNumberId, wabaId: data.wabaId, appId: data.appId, graphVersion: data.graphVersion, hourlyLimit: data.hourlyLimit, accessToken: '', appSecret: '', verifyToken: '' });
  }, [data]);
  const save = useMut(() => api('/whatsapp/meta/config', { method: 'PUT', body: { ...f, hourlyLimit: Number(f.hourlyLimit) } }), { success: 'Meta settings saved', invalidate: ['/whatsapp'] });
  const test = useMut<void, any>(() => api('/whatsapp/meta/test', { body: {} }));
  const subscribe = useMut<void, any>(() => api('/whatsapp/meta/subscribe', { body: {} }), { success: 'Delivery reports are connected', onSuccess: () => test.mutate(undefined) });
  const detect = useMut<boolean, any>((enabled) => api('/whatsapp/meta/detect', { body: { enabled } }), { invalidate: ['/whatsapp/meta'] });
  if (isLoading || !f) return <PageLoader />;
  const text = (k: string) => ({ value: f[k], onChange: (e: any) => setF({ ...f, [k]: e.target.value }) });
  const secret = (k: string, saved: boolean, hint?: string) => ({ ...text(k), type: 'password', autoComplete: 'off', placeholder: saved ? `Saved${hint ? ` (${hint})` : ''} — leave blank to keep` : '' });
  const generate = () => setF({ ...f, verifyToken: Array.from(crypto.getRandomValues(new Uint8Array(20)), (b) => b.toString(16).padStart(2, '0')).join('') });
  const n = test.data?.number;
  return (
    <div className="grid gap-6 lg:grid-cols-3">
      {!data.ready && (
        <Card title="Templates: use the connection in Chatwoot" className="lg:col-span-3">
          <div className="flex flex-wrap items-center gap-3 text-sm text-slate-600">
            <Badge status={data.templatesViaChatwoot ? 'ACTIVE' : 'PENDING'}>{data.templatesViaChatwoot ? 'Connected' : 'Not connected'}</Badge>
            <p className="min-w-0 flex-1 basis-72">Submit and sync templates with the WhatsApp connection already saved in Chatwoot, without filling in the form below. Broadcasts keep going through Chatwoot. The access token is read when needed and never stored or shown here.</p>
            <button className="btn-secondary" disabled={detect.isPending} onClick={() => detect.mutate(true)}>{detect.isPending && <Spinner className="h-4 w-4" />} {data.templatesViaChatwoot ? 'Check again' : 'Detect from Chatwoot'}</button>
            {data.templatesViaChatwoot && <button className="btn-ghost" disabled={detect.isPending} onClick={() => detect.mutate(false)}>Disconnect</button>}
          </div>
          {detect.data?.number && data.templatesViaChatwoot && <p className="mt-3 flex items-center gap-2 rounded-lg bg-emerald-50 p-3 text-sm text-emerald-800"><CheckCircle2 className="h-4 w-4 shrink-0" /> Connected to {detect.data.number.name} ({detect.data.number.phone}) · {detect.data.templates} template(s) on WhatsApp</p>}
          {detect.error && <p className="mt-3 flex items-center gap-2 rounded-lg bg-rose-50 p-3 text-sm text-rose-800"><XCircle className="h-4 w-4 shrink-0" /> {detect.error.message}</p>}
        </Card>
      )}
      <Card title="Broadcasts: direct sending through Meta" className="lg:col-span-2">
        <p className="mb-4 flex flex-wrap items-center gap-2 text-sm text-slate-600">
          <Badge status={data.ready ? 'ACTIVE' : 'PENDING'}>{data.ready ? 'Broadcasts go directly through Meta' : 'Not connected: broadcasts go through Chatwoot'}</Badge>
          One-to-one chats stay in the Chatwoot inbox.
        </p>
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="flex items-center gap-2 text-sm sm:col-span-2"><input type="checkbox" className="rounded text-brand-600" checked={f.enabled} onChange={(e) => setF({ ...f, enabled: e.target.checked })} /> Send broadcasts directly through the Meta Graph API</label>
          <Input label="Phone number ID" required inputMode="numeric" {...text('phoneNumberId')} hint="WhatsApp Manager → Phone numbers, or your Meta app → WhatsApp → API setup" />
          <Input label="WhatsApp Business account ID" required inputMode="numeric" {...text('wabaId')} hint="Shown next to the phone number ID" />
          <Input className="sm:col-span-2" label="Permanent access token" required {...secret('accessToken', data.hasToken, data.tokenHint)} hint="System user token with whatsapp_business_messaging and whatsapp_business_management. Stored encrypted." />
          <Input label="App ID" required inputMode="numeric" {...text('appId')} hint="Meta app → Settings → Basic" />
          <Input label="App secret" required {...secret('appSecret', data.hasAppSecret)} hint="Same page as the app ID" />
          <div><Input label="Verify token" required {...text('verifyToken')} autoComplete="off" placeholder={data.hasVerifyToken ? 'Saved — leave blank to keep' : 'Generate a random token'} /><button type="button" className="btn-ghost btn-sm mt-1" onClick={generate}>Generate token</button></div>
          <div className="grid grid-cols-2 gap-3">
            <Input label="Messages per hour" type="number" min={1} max={6000} {...text('hourlyLimit')} hint="All broadcasts together" />
            <Input label="API version" {...text('graphVersion')} />
          </div>
        </div>
        <div className="mt-6 flex flex-wrap gap-2">
          <button className="btn-primary" disabled={save.isPending} onClick={() => save.mutate(undefined)}>{save.isPending && <Spinner className="h-4 w-4 text-white" />} Save</button>
          <button className="btn-secondary" disabled={test.isPending || !data.hasToken} onClick={() => test.mutate(undefined)}>{test.isPending && <Spinner className="h-4 w-4" />} Test connection</button>
          <button className="btn-secondary" disabled={subscribe.isPending || !data.hasAppSecret || !data.hasVerifyToken} onClick={() => subscribe.mutate(undefined)}>{subscribe.isPending && <Spinner className="h-4 w-4" />} Connect delivery reports</button>
        </div>
        {n && !test.isPending && (
          <div className="mt-4 space-y-2 text-sm">
            <p className="flex items-center gap-2 rounded-lg bg-emerald-50 p-3 text-emerald-800"><CheckCircle2 className="h-4 w-4 shrink-0" /> Connected to {n.name} ({n.phone}){n.quality && ` · quality ${n.quality.toLowerCase()}`}{n.dailyLimit && ` · ${dailyLimitLabel(n.dailyLimit)}`}</p>
            {!test.data.webhookReady && <p className="flex items-center gap-2 rounded-lg bg-amber-50 p-3 text-amber-800"><TriangleAlert className="h-4 w-4 shrink-0" /> Delivery reports are not connected yet. Save the app ID, app secret and verify token, then choose “Connect delivery reports”.</p>}
          </div>
        )}
        {(test.error || subscribe.error) && <p className="mt-4 flex items-center gap-2 rounded-lg bg-rose-50 p-3 text-sm text-rose-800"><XCircle className="h-4 w-4 shrink-0" /> {(subscribe.error ?? test.error)!.message}</p>}
      </Card>
      <Card title="How to connect">
        <ol className="list-decimal space-y-2 pl-4 text-sm text-slate-600">
          <li>In Meta for Developers, create a <b>separate app</b> for Nexora with the WhatsApp product. Do not reuse the app Chatwoot uses: an app has one webhook address, and Chatwoot would stop receiving messages.</li>
          <li>In Meta Business settings, create a <b>system user</b>, give it the app and the WhatsApp account, and generate a token that never expires.</li>
          <li>Fill in this form, then <b>Save</b> and <b>Test connection</b>.</li>
          <li>Choose <b>Connect delivery reports</b>. It registers this address with Meta:
            <div className="mt-1 flex items-center gap-1"><code className="block flex-1 break-all rounded bg-slate-100 p-2 text-xs">{data.webhookUrl}</code><button className="btn-ghost btn-sm" onClick={() => { navigator.clipboard.writeText(data.webhookUrl); toast.success('Copied'); }} aria-label="Copy"><Copy className="h-4 w-4" /></button></div>
          </li>
          <li>Open <b>Broadcasts → My templates</b> and choose <b>Sync from WhatsApp</b>.</li>
        </ol>
      </Card>
    </div>
  );
}
