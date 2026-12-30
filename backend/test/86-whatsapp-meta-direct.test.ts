/**
 * Broadcasts sent directly through the Meta Graph API, end to end against the local test database, with
 * graph.facebook.com replaced by an in-process fake. Chatwoot must not be contacted for sending.
 */
import crypto from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { app, as, makeUser, prisma, sessionFor } from './helpers';
const { saveChatwootConfig } = await import('../src/services/chatwoot');
const { runBroadcastWorker } = await import('../src/services/broadcast');

type Call = { host: string; method: string; path: string; query: URLSearchParams; body: any; auth: string };
let calls: Call[] = [];
let seq = 0;
/** phone digits → what Meta answers instead of accepting */
let fails: Record<string, { status: number; code: number } | 'timeout'> = {};
let extra: ((c: Call) => Response | null) | null = null;
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const TEMPLATES = [
  { id: 'T1', name: 'md_batch', language: 'en', status: 'APPROVED', category: 'MARKETING', quality_score: { score: 'GREEN' }, components: [
    { type: 'HEADER', format: 'IMAGE', example: { header_handle: ['https://media.example.com/poster.jpg'] } }, { type: 'BODY', text: 'Hi {{1}}, {{2}} starts soon' },
    { type: 'BUTTONS', buttons: [{ type: 'QUICK_REPLY', text: 'Yes' }, { type: 'URL', text: 'Open', url: 'https://nexoraed.com/c/{{1}}' }] }] },
  { id: 'T2', name: 'md_named', language: 'en_US', status: 'APPROVED', category: 'UTILITY', parameter_format: 'NAMED', components: [{ type: 'HEADER', format: 'TEXT', text: 'For {{who}}' }, { type: 'BODY', text: 'Dear {{first_name}}, about {{topic}} — {{first_name}}!' }] },
  { id: 'T3', name: 'md_carousel', language: 'en', status: 'APPROVED', category: 'MARKETING', components: [{ type: 'BODY', text: 'Look' }, { type: 'CAROUSEL', cards: [] }] },
];

async function fakeFetch(input: any, init: any = {}) {
  const url = new URL(String(input));
  const c: Call = { host: url.host, method: init.method || 'GET', path: url.pathname, query: url.searchParams, body: typeof init.body === 'string' ? JSON.parse(init.body) : init.body, auth: init.headers?.Authorization ?? '' };
  calls.push(c);
  const special = extra?.(c);
  if (special) return special;
  if (url.host === 'media.example.com') return new Response(new Uint8Array([0xff, 0xd8, 0xff, 1]), { headers: { 'Content-Type': 'image/jpeg' } });
  if (url.host === 'chat.example.com') return json(200, { id: ++seq });
  const p = url.pathname.replace('/v25.0/', '');
  if (p === '555/messages') {
    const f = fails[c.body.to];
    if (f === 'timeout') throw new Error('The operation timed out');
    if (f) return json(f.status, { error: { message: 'raw message', code: f.code, fbtrace_id: 'x' } });
    return json(200, { messages: [{ id: `wamid.${++seq}` }] });
  }
  if (p === '555/media') return json(200, { id: 'MEDIA1' });
  if (p === '555') return json(200, url.searchParams.get('fields')!.includes('verified_name') ? { display_phone_number: '+91 98000 00000', verified_name: 'Nexora', quality_rating: 'GREEN' } : { whatsapp_business_manager_messaging_limit: 'TIER_1K' });
  if (p === '777/phone_numbers') return json(200, { data: [{ id: '555' }] });
  if (p === '777/subscribed_apps') return json(200, { data: [{ whatsapp_business_api_data: { id: '999' } }], success: true });
  if (p === '777/message_templates' && c.method === 'GET') return url.searchParams.get('after') ? json(200, { data: TEMPLATES.slice(2) }) : json(200, { data: TEMPLATES.slice(0, 2), paging: { next: 'https://x', cursors: { after: 'A' } } });
  if (p === '777/message_templates') return json(200, { id: 'NEW1', status: 'PENDING', category: c.body.category });
  return json(404, { error: { message: `fake: no route ${p}`, code: 100 } });
}

let admin: string;
const SECRET = 'app-secret-for-tests';
const cfg = { enabled: true, phoneNumberId: '555', wabaId: '777', appId: '999', accessToken: 'EAA-token-1234', appSecret: SECRET, verifyToken: 'verify-me', graphVersion: 'v25.0', hourlyLimit: 5000 };
const api = (method: 'get' | 'post' | 'put', path: string, body?: any) => request(app)[method](`/api/v1/whatsapp${path}`).set(as(admin)).send(body);
const change = (field: string, value: any) => ({ object: 'whatsapp_business_account', entry: [{ id: '777', changes: [{ field, value }] }] });
function hook(body: any, secret = SECRET) {
  const raw = JSON.stringify(body);
  return request(app).post('/api/v1/webhooks/meta').set('Content-Type', 'application/json').set('X-Hub-Signature-256', `sha256=${crypto.createHmac('sha256', secret).update(raw).digest('hex')}`).send(raw);
}
const event = (v: any) => hook(change('messages', { metadata: { phone_number_id: '555' }, ...v }));
const status = (id: string, st: string, more: any = {}) => event({ statuses: [{ id, status: st, timestamp: String(Math.floor(Date.now() / 1000)), ...more }] });
const sends = () => calls.filter((c) => c.path.endsWith('/messages') && c.host === 'graph.facebook.com');
const rcpt = (broadcastId: string, phone: string) => prisma.waBroadcastRecipient.findUniqueOrThrow({ where: { broadcastId_phone: { broadcastId, phone } } });
const state = async (id: string) => prisma.waBroadcast.findUniqueOrThrow({ where: { id } });

async function launch(o: any) {
  const c = await api('post', '/broadcasts', { name: 'Direct test', messageType: 'TEXT', content: 'Hello {{firstName}}', ratePerMinute: 100, ...o });
  expect(c.status, JSON.stringify(c.body)).toBe(201);
  const l = await api('post', `/broadcasts/${c.body.id}/launch`, {});
  return { id: c.body.id as string, l };
}
const people = (...n: number[]) => ({ manual: n.map((x) => ({ phone: `+9197000${String(x).padStart(5, '0')}`, name: `Person ${x}` })) });
const ph = (x: number) => `+9197000${String(x).padStart(5, '0')}`;

beforeAll(async () => {
  admin = await sessionFor((await makeUser(['super_admin'])).username);
  await prisma.waBroadcast.updateMany({ where: { status: { in: ['SENDING', 'SCHEDULED'] } }, data: { status: 'CANCELLED' } });
  await saveChatwootConfig({ enabled: true, baseUrl: 'https://chat.example.com', accountId: '7', inboxId: '3', apiToken: 'test-token-123456' });
  vi.stubGlobal('fetch', vi.fn(fakeFetch));
});
beforeEach(() => { calls = []; fails = {}; extra = null; });
afterAll(async () => {
  vi.unstubAllGlobals();
  await prisma.setting.deleteMany({ where: { key: { in: ['integration.chatwoot', 'integration.meta'] } } });
  await prisma.waBroadcast.updateMany({ where: { status: 'SENDING' }, data: { status: 'CANCELLED' } });
});

describe('settings', () => {
  it('needs the full set-up before direct sending can be switched on, and never returns secrets', async () => {
    expect((await api('put', '/meta/config', { ...cfg, appSecret: '' })).status).toBe(400);
    const r = await api('put', '/meta/config', cfg);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ ready: true, hasToken: true, tokenHint: '••••1234', hasAppSecret: true });
    const raw = JSON.stringify([r.body, await prisma.setting.findUnique({ where: { key: 'integration.meta' } }), await prisma.auditLog.findMany({ where: { entityId: 'meta' } })]);
    for (const s of [cfg.accessToken, SECRET, cfg.verifyToken]) expect(raw).not.toContain(s);
    // Blank secrets keep the saved ones.
    expect((await api('put', '/meta/config', { ...cfg, accessToken: '', appSecret: '', verifyToken: '' })).body.ready).toBe(true);
  });
  it('tests the connection and shows number quality and limit', async () => {
    const r = await api('post', '/meta/test');
    expect(r.body, JSON.stringify(r.body)).toMatchObject({ ok: true, webhookReady: true, number: { quality: 'GREEN', dailyLimit: 'TIER_1K' } });
    expect(calls[0].auth).toBe(`Bearer ${cfg.accessToken}`);
    expect(calls[0].query.get('appsecret_proof')).toBe(crypto.createHmac('sha256', SECRET).update(cfg.accessToken).digest('hex'));
    expect((await api('get', '/meta/status')).body).toMatchObject({ provider: 'META', health: { quality: 'GREEN' } });
  });
  it('never takes over the webhook of an app that reports to another system', async () => {
    extra = (c) => (c.path.endsWith('/999/subscriptions') && c.method === 'GET' ? json(200, { data: [{ object: 'whatsapp_business_account', callback_url: 'https://app.aiingo.com/webhooks/whatsapp', fields: [] }] }) : null);
    const r = await api('post', '/meta/subscribe');
    expect(r.status).toBe(409);
    expect(calls.some((c) => c.method === 'POST')).toBe(false);
    extra = (c) => (c.path.endsWith('/999/subscriptions') ? json(200, { data: [], success: true }) : null);
    expect((await api('post', '/meta/subscribe')).status).toBe(200);
    expect(calls.find((c) => c.method === 'POST')!.body).toMatchObject({ fields: 'messages,message_template_status_update', verify_token: cfg.verifyToken });
  });
});

describe('webhook security', () => {
  it('answers the verification challenge only for the right token and rejects unsigned events', async () => {
    const q = (t: string) => request(app).get(`/api/v1/webhooks/meta?hub.mode=subscribe&hub.verify_token=${t}&hub.challenge=12345`);
    expect((await q('verify-me')).text).toBe('12345');
    expect((await q('wrong')).status).toBe(403);
    expect((await hook({ entry: [] }, 'other-secret')).status).toBe(401);
    expect((await request(app).post('/api/v1/webhooks/meta').send({ entry: [] })).status).toBe(401);
  });
});

describe('templates', () => {
  it('syncs every page from Meta, maps named variables and retires templates that are gone', async () => {
    await prisma.waTemplate.create({ data: { account: 'waba:777', name: 'md_gone', body: 'x', status: 'APPROVED' } });
    const r = await api('post', '/templates/sync');
    expect(r.body, JSON.stringify(r.body)).toMatchObject({ found: 3, created: 3 });
    const t = (name: string) => prisma.waTemplate.findFirstOrThrow({ where: { name } });
    expect(await t('md_named')).toMatchObject({ body: 'Dear {{1}}, about {{2}} — {{1}}!', paramCount: 2, paramNames: { body: ['first_name', 'topic'], header: 'who' }, header: 'For {{1}}' });
    expect(await t('md_batch')).toMatchObject({ quality: 'GREEN', metaId: 'T1' });
    expect((await t('md_carousel')).isActive).toBe(false);
    expect((await t('md_gone')).status).toBe('DELETED');
  });
  it('submits a library template for approval and follows the decision on the webhook', async () => {
    const imp = await api('post', '/templates/library/fee_reminder/import', { name: 'md_fee' });
    const r = await api('post', `/templates/${imp.body.id}/submit`);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ status: 'PENDING', metaId: 'NEW1' });
    const sent = calls.find((c) => c.path.endsWith('/message_templates'))!.body;
    expect(sent.components[0].example.body_text[0]).toEqual(['Asha', '12,500.00', 'Full Stack Development', '15/01/2027']);
    expect(sent.components.at(-1).buttons[0]).toMatchObject({ type: 'URL', text: 'Pay now', url: expect.stringMatching(/\/student\/fees$/) });
    expect((await api('post', `/templates/${imp.body.id}/submit`)).status).toBe(400); // already in review
    await hook(change('message_template_status_update', { event: 'APPROVED', message_template_name: 'md_fee', message_template_language: 'en', reason: 'NONE' }));
    expect((await prisma.waTemplate.findUniqueOrThrow({ where: { id: imp.body.id } })).status).toBe('APPROVED');
  });
  it('adds a library template in a chosen language and submits it in that language', async () => {
    const body = 'പ്രിയ {{1}}, {{3}} ഫീസ് ₹{{2}} അടയ്ക്കേണ്ട തീയതി {{4}} ആണ്. നന്ദി.';
    expect((await api('post', '/templates/library/fee_reminder/import', { language: 'ml', body: 'പ്രിയ {{1}} നന്ദി' })).status).toBe(400);
    expect((await api('post', '/templates/library/fee_reminder/import', { language: 'Malayalam' })).status).toBe(422);
    const imp = await api('post', '/templates/library/fee_reminder/import', { language: 'ml', body });
    expect(imp.status, JSON.stringify(imp.body)).toBe(201);
    expect(imp.body).toMatchObject({ language: 'ml', body, status: 'DRAFT', paramCount: 4 });
    const lib = (await api('get', '/templates/library')).body.items.find((t: any) => t.key === 'fee_reminder');
    expect(lib.versions.map((v: any) => v.language)).toContain('ml');
    expect((await api('post', `/templates/${imp.body.id}/submit`, {})).status).toBe(200);
    expect(calls.filter((c) => c.path.endsWith('/message_templates') && c.method === 'POST').at(-1)!.body).toMatchObject({ language: 'ml', name: 'nx_fee_reminder' });
  });

  it('keeps the templates of an earlier number apart: not offered or sent, but can be copied as drafts', async () => {
    const old = await prisma.waTemplate.create({ data: { name: 'md_old', body: 'Hi {{1}} there', paramCount: 1, status: 'APPROVED' } });
    const twin = await prisma.waTemplate.create({ data: { name: 'md_batch', body: 'Old text', status: 'APPROVED' } });
    const names = (x: any[]) => x.map((t) => t.name);
    expect(names((await api('get', '/templates')).body.items)).not.toContain('md_old'); // what the inbox and the editor offer
    const all = (await api('get', '/templates?all=1')).body;
    expect(names(all.items)).not.toContain('md_old');
    expect(names(all.previous)).toEqual(expect.arrayContaining(['md_old', 'md_batch']));
    expect(all.number).toMatchObject({ phone: '+91 98000 00000' });
    const { l } = await launch({ audience: people(90), messageType: 'TEMPLATE', content: 'Hi {{1}} there', templateName: 'md_old', templateLanguage: 'en', templateParams: ['x'] });
    expect(l.status).toBe(400);
    expect(l.body.error.message).toMatch(/connected WhatsApp number/);
    expect((await api('post', `/templates/${old.id}/submit`)).status).toBe(400);
    expect((await api('put', `/templates/${old.id}`, { name: 'md_old', body: 'y' })).status).toBe(400);
    expect((await api('post', '/templates/copy', { ids: [old.id, twin.id] })).body).toEqual({ copied: 1, skipped: 1 });
    expect(await prisma.waTemplate.findFirstOrThrow({ where: { name: 'md_old', account: 'waba:777' } })).toMatchObject({ status: 'DRAFT', body: 'Hi {{1}} there', metaId: null });
    expect((await prisma.waTemplate.findUniqueOrThrow({ where: { id: old.id } })).status).toBe('APPROVED'); // untouched
    expect(sends()).toHaveLength(0);
  });

  it('every library template can be submitted (no variable at the start or end)', async () => {
    const { TEMPLATE_LIBRARY } = await import('../src/services/templateLibrary');
    for (const t of TEMPLATE_LIBRARY) expect(t.body.trim(), t.key).not.toMatch(/^\{\{|\}\}$/);
  });
});

describe('sending', () => {
  it('sends a template straight to Meta: media uploaded once, fallback text, dynamic button', async () => {
    const audience = { manual: [{ phone: ph(1), name: 'Asha Menon', vars: { city: 'Kochi\n Town' } }, { phone: ph(2), name: 'Rahul' }] };
    const t = { audience, messageType: 'TEMPLATE', content: 'Hi {{1}}, {{2}} starts soon', templateName: 'md_batch', templateLanguage: 'en', templateParams: ['{{firstName}}', '{{city|our town}} batch'] };
    const noButton = await launch(t);
    expect(noButton.l.body.error.message).toMatch(/button "Open"/);
    const { id, l } = await launch({ ...t, buttonParams: { 1: 'x-{{firstName}}' } });
    expect(l.body, JSON.stringify(l.body)).toMatchObject({ recipients: 2, provider: 'META', hourlyLimit: 5000 });
    expect(await runBroadcastWorker()).toEqual({ sent: 2, failed: 0 });
    expect(calls.some((c) => c.host === 'chat.example.com')).toBe(false);
    expect(calls.filter((c) => c.path.endsWith('/media'))).toHaveLength(1);
    const r = await rcpt(id, ph(1));
    expect(sends().find((c) => c.body.to === ph(1).slice(1))!.body).toEqual({
      messaging_product: 'whatsapp', recipient_type: 'individual', to: ph(1).slice(1), type: 'template', biz_opaque_callback_data: `${r.id}:1`,
      template: { name: 'md_batch', language: { code: 'en' }, components: [
        { type: 'header', parameters: [{ type: 'image', image: { id: 'MEDIA1' } }] },
        { type: 'body', parameters: [{ type: 'text', text: 'Asha' }, { type: 'text', text: 'Kochi Town batch' }] },
        { type: 'button', sub_type: 'url', index: '1', parameters: [{ type: 'text', text: 'x-Asha' }] },
      ] },
    });
    expect(sends().find((c) => c.body.to === ph(2).slice(1))!.body.template.components[1].parameters[1].text).toBe('our town batch');
    expect(r).toMatchObject({ status: 'SENT', wamid: expect.stringMatching(/^wamid/) });
    expect((await state(id)).status).toBe('COMPLETED');
  });

  it('sends named parameters with their names, and skips contacts with an empty variable', async () => {
    const audience = { manual: [{ phone: ph(3), name: 'Asha', vars: { topic: 'fees' } }, { phone: ph(4), name: 'No Topic' }] };
    const templateParams = ['{{firstName}}', '{{topic}}'];
    expect((await api('post', '/broadcasts/preview', { audience, templateParams })).body).toMatchObject({ total: 2, missing: 1 });
    const { id } = await launch({ audience, messageType: 'TEMPLATE', content: 'Dear {{1}}, about {{2}} — {{1}}!', templateName: 'md_named', templateLanguage: 'en_US', headerParam: '{{name}}', templateParams });
    expect(await runBroadcastWorker()).toEqual({ sent: 1, failed: 1 });
    expect(sends()).toHaveLength(1);
    expect(sends()[0].body.template.components).toEqual([
      { type: 'header', parameters: [{ type: 'text', parameter_name: 'who', text: 'Asha' }] },
      { type: 'body', parameters: [{ type: 'text', parameter_name: 'first_name', text: 'Asha' }, { type: 'text', parameter_name: 'topic', text: 'fees' }] },
    ]);
    expect((await rcpt(id, ph(4))).error).toMatch(/\{\{2\}\} is empty/);
  });

  it('refuses unknown templates at launch', async () => {
    const { l } = await launch({ audience: people(5), messageType: 'TEMPLATE', content: 'x', templateName: 'md_nope' });
    expect(l.status).toBe(400);
    expect(l.body.error.message).toMatch(/connected WhatsApp number/);
  });

  it('pauses on account errors, keeps the queue and continues after resume', async () => {
    fails[ph(10).slice(1)] = { status: 401, code: 190 };
    const { id } = await launch({ audience: people(10, 11) });
    await runBroadcastWorker();
    expect(await state(id)).toMatchObject({ status: 'PAUSED', pausedReason: expect.stringMatching(/access token/) });
    expect(sends()).toHaveLength(1);
    expect(await prisma.waBroadcastRecipient.count({ where: { broadcastId: id, status: 'QUEUED' } })).toBe(2);
    fails = {};
    await api('post', `/broadcasts/${id}/resume`);
    expect(await runBroadcastWorker()).toEqual({ sent: 2, failed: 0 });
  });

  it('waits on rate limits, retries temporary errors later and fails only the bad number', async () => {
    fails[ph(20).slice(1)] = { status: 400, code: 130429 };
    const a = await launch({ audience: people(20, 21) });
    expect(await runBroadcastWorker()).toEqual({ sent: 0, failed: 0 });
    expect((await state(a.id)).status).toBe('SENDING');
    fails = { [ph(20).slice(1)]: { status: 500, code: 131000 }, [ph(21).slice(1)]: { status: 400, code: 131026 } };
    expect(await runBroadcastWorker()).toEqual({ sent: 0, failed: 1 });
    const r = await rcpt(a.id, ph(20));
    expect(r).toMatchObject({ status: 'QUEUED', retries: 1 });
    expect(r.nextAttemptAt!.getTime()).toBeGreaterThan(Date.now());
    fails = {};
    expect(await runBroadcastWorker()).toEqual({ sent: 0, failed: 0 }); // not due yet
    await prisma.waBroadcastRecipient.update({ where: { id: r.id }, data: { nextAttemptAt: new Date(Date.now() - 1000) } });
    expect(await runBroadcastWorker()).toEqual({ sent: 1, failed: 0 });
    expect((await state(a.id)).status).toBe('COMPLETED');
    const d = await api('get', `/broadcasts/${a.id}`);
    expect(d.body.failures).toEqual([{ reason: expect.stringMatching(/cannot receive/), count: 1, permanent: true }]);
    expect((await api('post', `/broadcasts/${a.id}/retry-failed`)).status).toBe(400); // pointless to retry
  });

  it('never resends when Meta did not answer; a late receipt corrects the status', async () => {
    fails[ph(30).slice(1)] = 'timeout';
    const { id } = await launch({ audience: people(30) });
    expect(await runBroadcastWorker()).toEqual({ sent: 0, failed: 1 });
    await runBroadcastWorker();
    expect(sends()).toHaveLength(1);
    const r = await rcpt(id, ph(30));
    await status('wamid.lost', 'delivered', { biz_opaque_callback_data: `${r.id}:9` }); // another attempt: ignored
    expect((await rcpt(id, ph(30))).status).toBe('FAILED');
    await status('wamid.lost', 'delivered', { biz_opaque_callback_data: `${r.id}:1` });
    expect(await rcpt(id, ph(30))).toMatchObject({ status: 'DELIVERED', wamid: 'wamid.lost', error: null });
  });

  it('keeps a receipt that arrives before the send call has finished', async () => {
    const { id } = await launch({ audience: people(31) });
    const orig = (globalThis.fetch as any).getMockImplementation();
    (globalThis.fetch as any).mockImplementation(async (u: any, i: any) => {
      const res = await orig(u, i);
      if (String(u).includes('/messages')) await status((await res.clone().json()).messages[0].id, 'read', { biz_opaque_callback_data: JSON.parse(i.body).biz_opaque_callback_data });
      return res;
    });
    await runBroadcastWorker();
    (globalThis.fetch as any).mockImplementation(orig);
    expect((await rcpt(id, ph(31))).status).toBe('READ');
    expect((await state(id)).status).toBe('COMPLETED');
  });

  it('stops a campaign when ten messages in a row fail', async () => {
    const n = Array.from({ length: 12 }, (_, i) => 40 + i);
    for (const x of n) fails[ph(x).slice(1)] = { status: 400, code: 132012 };
    const { id } = await launch({ audience: people(...n) });
    await runBroadcastWorker();
    expect(sends()).toHaveLength(10);
    expect((await state(id)).status).toBe('PAUSED');
    await api('post', `/broadcasts/${id}/cancel`);
  });

  it('sends two campaigns side by side', async () => {
    const a = await launch({ audience: people(60, 61) });
    const b = await launch({ audience: people(62, 63) });
    expect(await runBroadcastWorker()).toEqual({ sent: 4, failed: 0 });
    for (const x of [a, b]) expect((await state(x.id)).status).toBe('COMPLETED');
  });

  it('sends a test exactly as approved', async () => {
    const c = await api('post', '/broadcasts', { name: 'Test send', audience: people(70), messageType: 'TEMPLATE', content: 'x', templateName: 'md_fee', templateParams: ['a', 'b', 'c', 'd'] });
    const r = await api('post', `/broadcasts/${c.body.id}/test`, { phone: ph(70) });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(sends()[0].body.template.name).toBe('md_fee');
  });
});

describe('receipts and replies', () => {
  it('moves statuses forward only, and pauses on payment problems reported later', async () => {
    const { id } = await launch({ audience: people(80, 81, 82) });
    await runBroadcastWorker({ limit: 2 });
    const [a, b] = [await rcpt(id, ph(80)), await rcpt(id, ph(81))].map((r) => r.wamid!);
    await status(a, 'read');
    await status(a, 'delivered');
    await status(a, 'failed', { errors: [{ code: 131049 }] });
    expect(await rcpt(id, ph(80))).toMatchObject({ status: 'READ', deliveredAt: expect.any(Date) });
    await status(b, 'failed', { errors: [{ code: 131042, title: 'Payment' }] });
    expect(await rcpt(id, ph(81))).toMatchObject({ status: 'FAILED', errorCode: 131042 });
    expect(await state(id)).toMatchObject({ status: 'PAUSED', pausedReason: expect.stringMatching(/payment/) });
    await api('post', `/broadcasts/${id}/cancel`);
  });

  it('credits a reply to the message that was answered and handles STOP once across Meta and Chatwoot', async () => {
    const first = await launch({ name: 'First', audience: people(90) });
    await runBroadcastWorker();
    const second = await launch({ name: 'Second', audience: people(90) });
    await runBroadcastWorker();
    const target = await rcpt(first.id, ph(90));
    calls = [];
    const msg = { from: ph(90).slice(1), id: 'wamid.in1', type: 'button', button: { text: 'Stop promotions' }, context: { id: target.wamid } };
    expect((await event({ contacts: [{ wa_id: ph(90).slice(1), profile: { name: 'P' } }], messages: [msg] })).status).toBe(200);
    await event({ messages: [msg] }); // Meta repeats the event
    expect((await rcpt(first.id, ph(90))).repliedAt).not.toBeNull();
    expect((await rcpt(second.id, ph(90))).repliedAt).toBeNull();
    expect(await prisma.waOptOut.findUnique({ where: { phone: ph(90) } })).toMatchObject({ source: 'KEYWORD' });
    expect(sends().filter((c) => /unsubscribed/.test(c.body.text?.body))).toHaveLength(1);

    // The same reply also reaches Nexora through Chatwoot: no second answer; staff see the campaign text as a note.
    const cw = await request(app).post('/api/v1/webhooks/chatwoot').send({
      event: 'message_created', message_type: 'incoming', content: 'Stop promotions', id: 880011, content_attributes: { in_reply_to_external_id: target.wamid },
      sender: { id: 5, name: 'P', phone_number: ph(90) }, conversation: { id: 4321, inbox_id: 3 }, inbox: { id: 3 },
    });
    expect(cw.status, JSON.stringify(cw.body)).toBe(200);
    await vi.waitFor(() => expect(calls.filter((c) => c.host === 'chat.example.com')).toHaveLength(1));
    const note = calls.find((c) => c.host === 'chat.example.com')!.body;
    expect(note).toMatchObject({ private: true, content: expect.stringContaining('First') });
    expect((await rcpt(first.id, ph(90))).conversationId).toBe(4321);
    expect((await rcpt(second.id, ph(90))).repliedAt).toBeNull();
  });
});

describe('templates with the connection stored in Chatwoot', () => {
  const TOKEN = 'EAA-chatwoot-token-9876';
  let provider: any = {};
  const inbox = (c: Call) => (c.host === 'chat.example.com' && c.path.endsWith('/inboxes/3') ? json(200, { id: 3, name: 'WA', phone_number: '+919800000000', message_templates: [], ...(provider && { provider_config: provider }) }) : null);
  beforeAll(async () => { await prisma.setting.deleteMany({ where: { key: 'integration.meta' } }); });

  it('explains when Chatwoot does not share it, and changes nothing', async () => {
    provider = null;
    extra = inbox;
    const r = await api('post', '/meta/detect');
    expect(r.status).toBe(400);
    expect(r.body.error.message).toMatch(/administrator/);
    expect((await api('get', '/meta/status')).body).toMatchObject({ provider: 'CHATWOOT', canSubmit: false });
  });
  it('is not switched on when Meta refuses the token', async () => {
    provider = { api_key: TOKEN, phone_number_id: '555', business_account_id: '777' };
    extra = (c) => inbox(c) ?? (c.host === 'graph.facebook.com' ? json(401, { error: { message: 'expired', code: 190 } }) : null);
    expect((await api('post', '/meta/detect')).status).toBe(502);
    expect((await api('get', '/meta/status')).body.canSubmit).toBe(false);
  });
  it('submits and syncs templates with it, while broadcasts stay on Chatwoot; the token is never stored or returned', async () => {
    extra = inbox;
    const r = await api('post', '/meta/detect');
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ ok: true, number: { phone: '+91 98000 00000' }, templates: 3 });
    expect((await api('get', '/meta/status')).body).toMatchObject({ provider: 'CHATWOOT', canSubmit: true });
    const t = await api('post', '/templates', { name: 'md_via_cw', body: 'Hello there' });
    calls = [];
    const sub = await api('post', `/templates/${t.body.id}/submit`);
    expect(sub.body, JSON.stringify(sub.body)).toMatchObject({ status: 'PENDING', metaId: 'NEW1' });
    expect(calls.find((c) => c.path.endsWith('/777/message_templates'))).toMatchObject({ method: 'POST', auth: `Bearer ${TOKEN}` });
    expect((await api('post', '/templates/sync')).body).toMatchObject({ found: 3 });
    const { id, l } = await launch({ audience: people(95) });
    expect(l.status, JSON.stringify(l.body)).toBe(200);
    expect((await state(id)).provider).toBe('CHATWOOT');
    await api('post', `/broadcasts/${id}/cancel`);
    const seen = JSON.stringify([r.body, (await api('get', '/meta/config')).body, await prisma.setting.findMany(), await prisma.auditLog.findMany({ where: { entityId: 'meta' } }), await prisma.integrationLog.findMany({ where: { name: 'meta' } })]);
    expect(seen).not.toContain(TOKEN);
    expect((await api('post', '/meta/detect', { enabled: false })).status).toBe(200);
    expect((await api('post', `/templates/${t.body.id}/submit`)).status).toBe(400);
  });
});
