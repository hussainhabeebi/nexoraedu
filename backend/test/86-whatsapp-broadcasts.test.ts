/**
 * WhatsApp broadcasting + inbox, end to end against the local D1 test database, with Chatwoot replaced by an
 * in-process fake so we can assert exactly what would be sent to WhatsApp.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import request from 'supertest';

import { app, as, makeUser, prisma, sessionFor } from './helpers';
const { saveChatwootConfig, clearCwCache } = await import('../src/services/chatwoot');
const { hourlyQuota, runBroadcastWorker } = await import('../src/services/broadcast');

// ── Fake Chatwoot ──
type Call = { method: string; path: string; body: any };
const calls: Call[] = [];
let seq = 1000;
const FAIL_PHONE = '919000000099';
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
async function fakeChatwoot(input: any, init: any = {}) {
  const url = new URL(String(input));
  const path = url.pathname.replace(/^\/api\/v1\/accounts\/7/, '') + url.search;
  const method = String(init.method || 'GET');
  const body = typeof init.body === 'string' ? JSON.parse(init.body) : init.body ?? null;
  calls.push({ method, path, body });
  if (path.startsWith('/contacts/search')) {
    if (path.includes(FAIL_PHONE)) return json(422, { message: 'Invalid phone number' });
    return json(200, { payload: [] });
  }
  if (method === 'POST' && path === '/contacts') return json(200, { payload: { contact: { id: ++seq, contact_inboxes: [] } } });
  if (method === 'POST' && /\/contacts\/\d+\/contact_inboxes/.test(path)) return json(200, { source_id: String(++seq) });
  if (method === 'GET' && /\/contacts\/\d+\/conversations/.test(path)) return json(200, { payload: [] });
  if (method === 'POST' && path === '/conversations') return json(200, { id: ++seq });
  if (method === 'POST' && /\/conversations\/\d+\/messages/.test(path)) return json(200, { id: ++seq, message_type: 1, content: body?.content, created_at: Date.now() / 1000 });
  if (method === 'GET' && path.startsWith('/inboxes/3'))
    return json(200, {
      id: 3, name: 'Nexora WhatsApp', phone_number: '+919800000000', channel_type: 'Channel::Whatsapp',
      message_templates: [
        { name: 'nx_batch_starting', language: 'en', category: 'UTILITY', status: 'APPROVED', components: [{ type: 'HEADER', format: 'IMAGE', example: { header_handle: ['https://cdn.example.com/batch.jpg'] } }, { type: 'BODY', text: 'Hi {{1}}, batch {{2}} starts soon' }] },
      ],
    });
  return json(404, { message: `fake: no route ${method} ${path}` });
}

let admin: string, counselor: string;

beforeAll(async () => {
  admin = await sessionFor((await makeUser(['admin'])).username);
  counselor = await sessionFor('counselor1');
  await saveChatwootConfig({ enabled: true, baseUrl: 'https://chat.example.com', accountId: '7', inboxId: '3', apiToken: 'test-token-123456', autoCreateLeads: true });
  clearCwCache();
  vi.stubGlobal('fetch', vi.fn(fakeChatwoot));
});
afterAll(async () => {
  vi.unstubAllGlobals();
  await prisma.setting.deleteMany({ where: { key: 'integration.chatwoot' } });
});

const manual = [
  { phone: '98000 00001', name: 'Asha Menon', vars: { city: 'Kochi' } },
  { phone: '+91 98000 00001', name: 'Asha duplicate' }, // duplicate
  { phone: '98000 00002', name: 'Rahul K' },
  { phone: '9000000099', name: 'Bad Number' }, // Chatwoot rejects
  { phone: '98000 00003', name: 'Opted Out' }, // opted out below
  { phone: '123', name: 'Invalid' },
];

describe('broadcast permissions', () => {
  it('blocks counselors from broadcasts but allows the inbox template list', async () => {
    expect((await request(app).get('/api/v1/whatsapp/broadcasts').set(as(counselor))).status).toBe(403);
    expect((await request(app).get('/api/v1/whatsapp/templates').set(as(counselor))).status).toBe(200);
  });
});

describe('template library & registry', () => {
  it('lists the education library and imports a template as a draft', async () => {
    const lib = await request(app).get('/api/v1/whatsapp/templates/library').set(as(admin));
    expect(lib.status).toBe(200);
    expect(lib.body.items.length).toBeGreaterThanOrEqual(20);
    expect(lib.body.groups).toContain('Fees');
    const imp = await request(app).post('/api/v1/whatsapp/templates/library/admission_open/import').set(as(admin)).send({});
    expect(imp.status).toBe(201);
    expect(imp.body).toMatchObject({ name: 'nx_admission_open', status: 'DRAFT', headerType: 'IMAGE', paramCount: 3, source: 'LIBRARY' });
  });
  it('never lets staff mark a template as approved: only WhatsApp does', async () => {
    const t = await request(app).post('/api/v1/whatsapp/templates').set(as(admin)).send({ name: 'nx_by_hand', body: 'Hello there', status: 'APPROVED' });
    expect(t.status).toBe(201);
    expect(t.body.status).toBe('DRAFT');
    const p = await request(app).put(`/api/v1/whatsapp/templates/${t.body.id}`).set(as(admin)).send({ name: 'nx_by_hand', body: 'Hello again', status: 'APPROVED' });
    expect(p.body).toMatchObject({ status: 'DRAFT', body: 'Hello again' });
    const imp = await request(app).post('/api/v1/whatsapp/templates/library/fee_overdue/import').set(as(admin)).send({ status: 'APPROVED' });
    expect(imp.body.status).toBe('DRAFT');
    expect((await request(app).get('/api/v1/whatsapp/templates').set(as(admin))).body.items.map((x: any) => x.name)).not.toContain('nx_by_hand');
  });
  it('syncs approved templates (with image header) from the WhatsApp inbox', async () => {
    const r = await request(app).post('/api/v1/whatsapp/templates/sync').set(as(admin));
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.found).toBe(1);
    const t = await prisma.waTemplate.findFirstOrThrow({ where: { name: 'nx_batch_starting', language: 'en', account: { startsWith: 'inbox:' } } });
    expect(t).toMatchObject({ status: 'APPROVED', headerType: 'IMAGE', headerMediaUrl: 'https://cdn.example.com/batch.jpg', paramCount: 2 });
  });
});

describe('broadcast lifecycle', () => {
  let id: string;

  it('previews an audience: de-duplicates, drops invalid and opted-out numbers', async () => {
    expect((await request(app).post('/api/v1/whatsapp/opt-outs').set(as(admin)).send({ phone: '9800000003', reason: 'Asked on call' })).status).toBe(201);
    const r = await request(app).post('/api/v1/whatsapp/broadcasts/preview').set(as(admin)).send({ audience: { manual } });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.total).toBe(3);
    expect(r.body.breakdown).toMatchObject({ manual: 6, duplicates: 1, invalid: 1, optedOut: 1 });
  });

  it('refuses to launch with a template that WhatsApp has not approved', async () => {
    const b = await request(app).post('/api/v1/whatsapp/broadcasts').set(as(admin)).send({ name: 'Draft tpl test', audience: { manual }, messageType: 'TEMPLATE', content: 'Hi {{1}}', templateName: 'nx_admission_open', templateLanguage: 'en', templateParams: ['{{firstName}}'] });
    expect(b.status, JSON.stringify(b.body)).toBe(201);
    const l = await request(app).post(`/api/v1/whatsapp/broadcasts/${b.body.id}/launch`).set(as(admin)).send({});
    expect(l.status).toBe(400);
    expect(l.body.error.message).toMatch(/approved/);
  });

  it('launches an image template broadcast and sends personalised messages', async () => {
    const c = await request(app).post('/api/v1/whatsapp/broadcasts').set(as(admin)).send({
      name: 'January batch', audience: { manual }, messageType: 'TEMPLATE', content: 'Hi {{1}}, batch {{2}} starts soon',
      templateName: 'nx_batch_starting', templateLanguage: 'en', templateCategory: 'UTILITY', templateParams: ['{{firstName}}', 'JAN-26 ({{city}})'], ratePerMinute: 60,
    });
    expect(c.status, JSON.stringify(c.body)).toBe(201);
    id = c.body.id;
    expect(c.body.code).toMatch(/^BC-\d{2}-\d{4}$/);
    const l = await request(app).post(`/api/v1/whatsapp/broadcasts/${id}/launch`).set(as(admin)).send({});
    expect(l.status, JSON.stringify(l.body)).toBe(200);
    expect(l.body).toMatchObject({ recipients: 3, status: 'SENDING' });

    calls.length = 0;
    const w = await runBroadcastWorker({ limit: 50 });
    expect(w).toEqual({ sent: 2, failed: 1 });
    const sends = calls.filter((x) => x.method === 'POST' && /\/messages$/.test(x.path));
    expect(sends).toHaveLength(2);
    const asha = sends.find((x) => x.body.content.includes('Asha'))!;
    expect(asha.body.content).toBe('Hi Asha, batch JAN-26 (Kochi) starts soon');
    expect(asha.body.template_params).toMatchObject({
      name: 'nx_batch_starting',
      processed_params: { body: { 1: 'Asha', 2: 'JAN-26 (Kochi)' }, header: { media_url: 'https://cdn.example.com/batch.jpg', media_type: 'image' } },
    });
    const d = await request(app).get(`/api/v1/whatsapp/broadcasts/${id}`).set(as(admin));
    expect(d.body.status).toBe('COMPLETED');
    expect(d.body.stats).toMatchObject({ total: 3, sent: 2, failed: 1, pending: 0 });
  });

  it('tracks delivery/read receipts, replies and STOP opt-outs from the webhook', async () => {
    const asha = await prisma.waBroadcastRecipient.findFirstOrThrow({ where: { broadcastId: id, phone: '+919800000001' } });
    expect((await request(app).post('/api/v1/webhooks/chatwoot').send({ event: 'message_updated', id: asha.messageId, status: 'delivered' })).status).toBe(200);
    await request(app).post('/api/v1/webhooks/chatwoot').send({ event: 'message_updated', id: asha.messageId, status: 'read' });
    await request(app).post('/api/v1/webhooks/chatwoot').send({ event: 'message_updated', id: asha.messageId, status: 'delivered' }); // late, must not downgrade
    calls.length = 0;
    const inbound = await request(app).post('/api/v1/webhooks/chatwoot').send({
      event: 'message_created', message_type: 'incoming', content: 'STOP', id: 9001,
      sender: { id: 77, name: 'Asha Menon', phone_number: '+919800000001' }, conversation: { id: asha.conversationId, inbox_id: 3 }, inbox: { id: 3 },
    });
    expect(inbound.status, JSON.stringify(inbound.body)).toBe(200);
    const after = await prisma.waBroadcastRecipient.findUniqueOrThrow({ where: { id: asha.id } });
    expect(after.status).toBe('READ');
    expect(after.deliveredAt).not.toBeNull();
    expect(after.repliedAt).not.toBeNull();
    expect(await prisma.waOptOut.findUnique({ where: { phone: '+919800000001' } })).toMatchObject({ source: 'KEYWORD' });
    expect(calls.some((x) => x.method === 'POST' && x.body?.content?.includes('unsubscribed'))).toBe(true);
    const d = await request(app).get(`/api/v1/whatsapp/broadcasts/${id}`).set(as(admin));
    expect(d.body.stats).toMatchObject({ delivered: 1, read: 1, replied: 1 });
  });

  it('recognises its own broadcast messages on the webhook (no staff hand-over)', async () => {
    const asha = await prisma.waBroadcastRecipient.findFirstOrThrow({ where: { broadcastId: id, phone: '+919800000001' } });
    const own = await request(app).post('/api/v1/webhooks/chatwoot').send({
      event: 'message_created', message_type: 'outgoing', content: 'Hi Asha', id: asha.messageId, private: false,
      conversation: { id: asha.conversationId, meta: { sender: { phone_number: '+919800000001' } } },
    });
    expect(own.body).toMatchObject({ ok: true, outgoing: 'broadcast' });
    const staff = await request(app).post('/api/v1/webhooks/chatwoot').send({
      event: 'message_created', message_type: 'outgoing', content: 'Hello from the office', id: 424242, private: false,
      conversation: { id: 31337, meta: { sender: { phone_number: '+919811111111' } } },
    });
    expect(staff.body).toMatchObject({ ok: true, outgoing: 'staff' });
  });

  it('filters and exports recipients, and retries failures', async () => {
    const failed = await request(app).get(`/api/v1/whatsapp/broadcasts/${id}/recipients?status=FAILED`).set(as(admin));
    expect(failed.body.total).toBe(1);
    expect(failed.body.items[0].error).toMatch(/Invalid phone/);
    const csv = await request(app).get(`/api/v1/whatsapp/broadcasts/${id}/export`).set(as(admin));
    expect(csv.status).toBe(200);
    expect(csv.text.split('\n')).toHaveLength(4);
    const retry = await request(app).post(`/api/v1/whatsapp/broadcasts/${id}/retry-failed`).set(as(admin));
    expect(retry.body.requeued).toBe(1);
    expect((await prisma.waBroadcast.findUniqueOrThrow({ where: { id } })).status).toBe('SENDING');
    await runBroadcastWorker({ limit: 50 });
    expect((await prisma.waBroadcast.findUniqueOrThrow({ where: { id } })).status).toBe('COMPLETED');
  });

  it('schedules for later, pauses, unschedules and cancels', async () => {
    const c = await request(app).post('/api/v1/whatsapp/broadcasts').set(as(admin)).send({ name: 'Webinar invite', audience: { manual: [{ phone: '9800000010', name: 'Later Person' }] }, messageType: 'TEXT', content: 'Hello {{firstName}}!' });
    const bid = c.body.id;
    const when = new Date(Date.now() + 3600_000).toISOString();
    const l = await request(app).post(`/api/v1/whatsapp/broadcasts/${bid}/launch`).set(as(admin)).send({ scheduledAt: when });
    expect(l.body.status).toBe('SCHEDULED');
    expect((await runBroadcastWorker({ limit: 50 })).sent).toBe(0);
    expect((await request(app).put(`/api/v1/whatsapp/broadcasts/${bid}`).set(as(admin)).send({ name: 'x', audience: {}, content: 'x' })).status).toBe(400);
    expect((await request(app).post(`/api/v1/whatsapp/broadcasts/${bid}/unschedule`).set(as(admin))).status).toBe(200);
    expect(await prisma.waBroadcastRecipient.count({ where: { broadcastId: bid } })).toBe(0);
    await request(app).post(`/api/v1/whatsapp/broadcasts/${bid}/launch`).set(as(admin)).send({ scheduledAt: when });
    expect((await request(app).post(`/api/v1/whatsapp/broadcasts/${bid}/pause`).set(as(admin))).status).toBe(200);
    expect((await request(app).post(`/api/v1/whatsapp/broadcasts/${bid}/cancel`).set(as(admin))).status).toBe(200);
    const r = await prisma.waBroadcastRecipient.findFirstOrThrow({ where: { broadcastId: bid } });
    expect(r.status).toBe('SKIPPED');
    const dup = await request(app).post(`/api/v1/whatsapp/broadcasts/${bid}/duplicate`).set(as(admin));
    expect(dup.body).toMatchObject({ status: 'DRAFT', name: 'Webinar invite (copy)' });
  });

  it('sends at most the hourly limit and sends the rest automatically as the hour frees up', async () => {
    const hourAgo = (d: Date) => new Date(d.getTime() - 61 * 60_000);
    const age = async () => {
      for (const r of await prisma.waBroadcastRecipient.findMany({ where: { sentAt: { not: null } }, select: { id: true, sentAt: true } }))
        await prisma.waBroadcastRecipient.update({ where: { id: r.id }, data: { sentAt: hourAgo(r.sentAt!) } });
    };
    await age(); // start from an empty window
    const manual = [1, 2, 3, 4, 5].map((n) => ({ phone: `98000 0010${n}`, name: `Hourly ${n}` }));
    const c = await request(app).post('/api/v1/whatsapp/broadcasts').set(as(admin)).send({ name: 'Hourly cap', audience: { manual }, messageType: 'TEXT', content: 'Hi {{firstName}}', ratePerMinute: 240 });
    const bid = c.body.id;
    const l = await request(app).post(`/api/v1/whatsapp/broadcasts/${bid}/launch`).set(as(admin)).send({});
    expect(l.body).toMatchObject({ recipients: 5, status: 'SENDING', hourlyLimit: 250 });

    expect(await runBroadcastWorker({ limit: 50, hourlyLimit: 3 })).toEqual({ sent: 3, failed: 0 });
    expect(await runBroadcastWorker({ limit: 50, hourlyLimit: 3 })).toEqual({ sent: 0, failed: 0 }); // cap reached: waits
    const b = await prisma.waBroadcast.findUniqueOrThrow({ where: { id: bid } });
    expect(b.status).toBe('SENDING');
    expect(await prisma.waBroadcastRecipient.count({ where: { broadcastId: bid, status: 'QUEUED' } })).toBe(2);
    const q = await hourlyQuota(3);
    expect(q).toMatchObject({ limit: 3, used: 3, remaining: 0 });
    expect(q.nextSlotAt!.getTime()).toBeGreaterThan(Date.now() + 55 * 60_000);
    const d = await request(app).get(`/api/v1/whatsapp/broadcasts/${bid}`).set(as(admin));
    expect(d.body.quota).toMatchObject({ limit: 250, used: 3, remaining: 247 });

    await age(); // an hour later
    expect(await runBroadcastWorker({ limit: 50, hourlyLimit: 3 })).toEqual({ sent: 2, failed: 0 });
    expect((await prisma.waBroadcast.findUniqueOrThrow({ where: { id: bid } })).status).toBe('COMPLETED');
  });

  it('builds audiences from CRM leads scoped to the counselor', async () => {
    const r = await request(app).post('/api/v1/whatsapp/broadcasts/preview').set(as(admin)).send({ audience: { leads: { statuses: ['NEW', 'CONTACTED', 'INTERESTED'] } } });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.breakdown.leads).toBeGreaterThan(0);
    expect(r.body.sample[0].vars).toHaveProperty('course');
  });
});

describe('broadcast media', () => {
  // 1×1 transparent PNG
  const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64');
  it('stores uploads in R2 and serves only registered broadcast media publicly', async () => {
    const up = await request(app).post('/api/v1/whatsapp/media').set(as(admin)).attach('file', PNG, { filename: 'poster.png', contentType: 'image/png' });
    expect(up.status, JSON.stringify(up.body)).toBe(201);
    expect(up.body.type).toBe('IMAGE');
    const name = String(up.body.url).split('/').pop()!;
    expect(up.body.url).toMatch(/\/api\/v1\/public\/wa-media\/[a-f0-9]{32}\.png$/);
    const pub = await request(app).get(`/api/v1/public/wa-media/${name}`);
    expect(pub.status).toBe(200);
    expect(pub.headers['content-type']).toBe('image/png');
    expect(Buffer.from(pub.body).equals(PNG)).toBe(true);
    expect((await request(app).get('/api/v1/public/wa-media/0123456789abcdef0123456789abcdef.png')).status).toBe(404);
    expect((await request(app).get('/api/v1/public/wa-media/..%2Fsecret')).status).toBe(404);
    const fake = await request(app).post('/api/v1/whatsapp/media').set(as(admin)).attach('file', Buffer.from('not an image'), { filename: 'x.png', contentType: 'image/png' });
    expect(fake.status).toBe(400);
    expect((await request(app).post('/api/v1/whatsapp/media').set(as(counselor)).attach('file', PNG, { filename: 'p.png', contentType: 'image/png' })).status).toBe(403);
  });
});

describe('inbox', () => {
  it('rejects conversations outside the configured WhatsApp inbox', async () => {
    const orig = (globalThis.fetch as any).getMockImplementation();
    (globalThis.fetch as any).mockImplementation(async (input: any, init: any) =>
      /\/conversations\/555$/.test(String(input)) ? json(200, { id: 555, inbox_id: 99, meta: { sender: {} } }) : orig(input, init),
    );
    const r = await request(app).get('/api/v1/whatsapp/conversations/555/messages').set(as(counselor));
    expect(r.status).toBe(404);
    (globalThis.fetch as any).mockImplementation(orig);
  });
});
