/** WhatsApp broadcast campaigns, approved templates and opt-outs (mounted under /whatsapp). */
import { Router } from 'express';
import { z } from 'zod';
import type { Prisma, WaBroadcast } from '#prisma';
import { prisma } from '../lib/prisma';
import { ah, badRequest, notFound, paging } from '../lib/http';
import { can } from '../lib/auth';
import { audit } from '../lib/audit';
import { nextNumber } from '../lib/sequence';
import { normalizePhone, toCsv } from '../lib/util';
import { inboxTemplates } from '../services/chatwoot';
import { getMetaConfig, metaHealth, metaReady, metaTemplates, PERMANENT_CODES, publicMetaConfig, saveMetaConfig, submitMetaTemplate, subscribeMetaWebhook, testMetaConnection } from '../services/metaWhatsApp';
import { connectedNumber, currentTemplate, detectFromChatwoot, templateAccount, templateConnection } from '../services/waTemplates';
import { getSettings } from '../lib/settings';
import { upload, verifyUploads } from '../lib/upload';
import { atomic } from '../lib/db';
import { audienceSchema, BROADCAST_VARIABLES, broadcastStats, checkMetaBroadcast, emptyVariable, fill, hourlyLimit, hourlyQuota, launchBroadcast, loadMedia, mediaPublicUrl, prepareSender, renderFor, resolveAudience } from '../services/broadcast';
import { LIBRARY_GROUPS, libraryParamCount, TEMPLATE_LIBRARY } from '../services/templateLibrary';

const r = Router();
const B = can('whatsapp:broadcast');

const broadcastInput = z.object({
  name: z.string().min(3).max(120),
  description: z.string().max(500).optional().nullable(),
  audience: audienceSchema,
  messageType: z.enum(['TEMPLATE', 'TEXT']).default('TEMPLATE'),
  content: z.string().max(4096).default(''),
  templateName: z.string().max(200).optional().nullable(),
  templateLanguage: z.string().max(20).optional().nullable(),
  templateCategory: z.string().max(40).optional().nullable(),
  templateParams: z.array(z.string().max(1000)).max(20).default([]),
  headerParam: z.string().max(200).optional().nullable(),
  buttonParams: z.record(z.string().regex(/^\d$/), z.string().max(500)).optional(),
  mediaType: z.enum(['IMAGE', 'VIDEO', 'DOCUMENT']).optional().nullable(),
  mediaUrl: z.string().url().max(1000).optional().nullable().or(z.literal('').transform(() => null)),
  ratePerMinute: z.number().int().min(1).max(600).default(30),
});

// ───────────────────────────── Direct sending (Meta Graph API) ─────────────────────────────

r.get('/meta/config', can('settings:manage'), ah(async (_req, res) => res.json(await publicMetaConfig())));
r.put('/meta/config', can('settings:manage'), ah(async (req, res) => {
  const id = (what: string) => z.string().trim().regex(/^\d*$/, `${what} must be numeric`).default('');
  const secret = z.string().trim().max(2000).optional();
  const d = z.object({
    enabled: z.boolean(),
    phoneNumberId: id('Phone number ID'), wabaId: id('WhatsApp Business account ID'), appId: id('App ID'),
    accessToken: secret, appSecret: secret, verifyToken: secret,
    graphVersion: z.string().trim().regex(/^v\d{1,3}\.\d$/, 'Graph API version looks like v25.0'),
    hourlyLimit: z.number().int().min(1).max(6000),
  }).parse(req.body);
  const cur = await getMetaConfig();
  if (d.enabled) {
    if (!d.phoneNumberId || !d.wabaId || !(d.accessToken || cur.accessToken)) throw badRequest('Enter the phone number ID, WhatsApp Business account ID and access token to switch on direct sending.');
    // Without the signed webhook there would be no delivery reports, and failures would look like successes.
    if (!(d.appSecret || cur.appSecret) || !(d.verifyToken || cur.verifyToken)) throw badRequest('Enter the app secret and a verify token: they are needed for delivery reports.');
  }
  await saveMetaConfig(d);
  const mask = (v?: string) => (v ? '***' : undefined);
  await audit(prisma, req, 'UPDATE', 'integration', 'meta', null, { ...d, accessToken: mask(d.accessToken), appSecret: mask(d.appSecret), verifyToken: mask(d.verifyToken) });
  res.json(await publicMetaConfig());
}));
r.post('/meta/test', can('settings:manage'), ah(async (_req, res) => res.json(await testMetaConnection())));
r.post('/meta/subscribe', can('settings:manage'), ah(async (req, res) => {
  const out = await subscribeMetaWebhook();
  await audit(prisma, req, 'SUBSCRIBE', 'integration', 'meta');
  res.json(out);
}));
/** Which channel broadcasts use, with the number's quality and daily limit. */
r.get('/meta/status', B, ah(async (_req, res) => {
  const c = await getMetaConfig();
  // canSubmit: templates can be sent to Meta from here, with Nexora's own connection or Chatwoot's.
  res.json(metaReady(c) ? { provider: 'META', canSubmit: true, health: await metaHealth(c) } : { provider: 'CHATWOOT', canSubmit: c.templatesViaChatwoot, health: null });
}));
/** Use (or stop using) the WhatsApp connection stored in Chatwoot for templates. The token is never returned. */
r.post('/meta/detect', can('settings:manage'), ah(async (req, res) => {
  const { enabled } = z.object({ enabled: z.boolean().default(true) }).parse(req.body ?? {});
  const out = enabled ? await detectFromChatwoot() : (await saveMetaConfig({ templatesViaChatwoot: false }), { ok: true });
  await audit(prisma, req, 'UPDATE', 'integration', 'meta', null, { templatesViaChatwoot: enabled });
  res.json(out);
}));

async function getBroadcast(id: string) {
  const b = await prisma.waBroadcast.findUnique({ where: { id } });
  if (!b) throw notFound('Broadcast not found');
  return b;
}

r.get('/broadcasts/variables', B, ah(async (_req, res) => res.json({ items: BROADCAST_VARIABLES, hourlyLimit: await hourlyLimit() })));

/** Headline numbers for the last N days (default 30). */
r.get('/broadcasts/overview', B, ah(async (req, res) => {
  const days = Math.min(365, Math.max(1, Number(req.query.days) || 30));
  const since = new Date(Date.now() - days * 864e5);
  const [byStatus, replied, campaigns, optOuts, active] = await Promise.all([
    prisma.waBroadcastRecipient.groupBy({ by: ['status'], where: { sentAt: { gte: since } }, _count: { _all: true } }),
    prisma.waBroadcastRecipient.count({ where: { sentAt: { gte: since }, repliedAt: { not: null } } }),
    prisma.waBroadcast.count({ where: { OR: [{ startedAt: { gte: since } }, { status: { in: ['SCHEDULED', 'SENDING', 'PAUSED'] } }] } }),
    prisma.waOptOut.count(),
    prisma.waBroadcast.count({ where: { status: { in: ['SCHEDULED', 'SENDING'] } } }),
  ]);
  const n = (s: string) => byStatus.find((x) => x.status === s)?._count._all ?? 0;
  const failed = await prisma.waBroadcastRecipient.count({ where: { status: 'FAILED', updatedAt: { gte: since } } });
  const delivered = n('DELIVERED') + n('READ');
  const sent = n('SENT') + delivered;
  res.json({ days, campaigns, active, sent, delivered, read: n('READ'), replied, failed, optOuts, quota: await hourlyQuota() });
}));

r.get('/broadcasts', B, ah(async (req, res) => {
  const { skip, take, page, pageSize } = paging(req.query);
  const where: Prisma.WaBroadcastWhereInput = {
    ...(req.query.status && { status: String(req.query.status) as any }),
    ...(req.query.q && { OR: [{ name: { contains: String(req.query.q) } }, { code: { contains: String(req.query.q) } }] }),
  };
  const [items, total] = await Promise.all([prisma.waBroadcast.findMany({ where, orderBy: { createdAt: 'desc' }, skip, take }), prisma.waBroadcast.count({ where })]);
  const stats = await broadcastStats(items.map((b) => b.id));
  res.json({ items: items.map((b) => ({ ...b, stats: stats[b.id] })), total, page, pageSize });
}));

/** Live audience estimate while building a broadcast. */
r.post('/broadcasts/preview', B, ah(async (req, res) => {
  const aud = audienceSchema.parse(req.body.audience ?? req.body);
  const params = z.array(z.string().max(1000)).max(20).default([]).parse(req.body.templateParams);
  const { recipients, breakdown } = await resolveAudience(aud, req.user!.perms, req.user!.id);
  // Contacts WhatsApp would reject because one of the template variables is empty for them.
  const missing = params.length ? recipients.filter((x) => emptyVariable(renderFor({ messageType: 'TEMPLATE', content: '', templateParams: params }, x.vars))).length : 0;
  res.json({ total: recipients.length, breakdown, missing, sample: recipients.slice(0, 8).map((r) => ({ phone: r.phone, name: r.name, source: r.source, vars: r.vars })) });
}));

r.post('/broadcasts', B, ah(async (req, res) => {
  const d = broadcastInput.parse(req.body);
  const code = await nextNumber('wa_broadcast', 'BC-{YY}-####');
  const b = await prisma.waBroadcast.create({ data: { ...d, code, audience: d.audience as any, createdById: req.user!.id, createdByName: req.user!.name } });
  await audit(prisma, req, 'CREATE', 'wa_broadcast', b.id, null, { name: b.name });
  res.status(201).json(b);
}));

r.get('/broadcasts/:id', B, ah(async (req, res) => {
  const b = await getBroadcast(req.params.id);
  const stats = (await broadcastStats([b.id]))[b.id];
  const sample = await prisma.waBroadcastRecipient.findFirst({ where: { broadcastId: b.id }, orderBy: { createdAt: 'asc' } });
  const quota = ['SENDING', 'SCHEDULED', 'PAUSED'].includes(b.status) ? await hourlyQuota() : null;
  const failures = stats.failed
    ? (await prisma.waBroadcastRecipient.groupBy({ by: ['errorCode', 'error'], where: { broadcastId: b.id, status: 'FAILED' }, _count: { _all: true }, orderBy: { _count: { id: 'desc' } }, take: 8 })).map((f) => ({ reason: f.error, count: f._count._all, permanent: f.errorCode != null && PERMANENT_CODES.includes(f.errorCode) }))
    : [];
  res.json({ ...b, stats, quota, failures, preview: sample ? renderFor(b, sample.vars as any).content : null });
}));

r.put('/broadcasts/:id', B, ah(async (req, res) => {
  const b = await getBroadcast(req.params.id);
  if (b.status !== 'DRAFT') throw badRequest('Only drafts can be edited. Unschedule the broadcast first.');
  const d = broadcastInput.parse(req.body);
  const out = await prisma.waBroadcast.update({ where: { id: b.id }, data: { ...d, audience: d.audience as any, metaMediaId: null, metaMediaAt: null } });
  res.json(out);
}));

r.delete('/broadcasts/:id', B, ah(async (req, res) => {
  const b = await getBroadcast(req.params.id);
  if (b.status !== 'DRAFT') throw badRequest('Only drafts can be deleted. Cancel the broadcast instead.');
  await prisma.waBroadcast.delete({ where: { id: b.id } });
  await audit(prisma, req, 'DELETE', 'wa_broadcast', b.id, { name: b.name });
  res.json({ ok: true });
}));

/** Checks the approval status and takes header media / text from the template where the broadcast has none. */
async function withTemplateDefaults(b: WaBroadcast) {
  if (b.messageType !== 'TEMPLATE' || !b.templateName) return b;
  const t = await currentTemplate(b.templateName, b.templateLanguage);
  if (!t) throw badRequest(`Template "${b.templateName}" (${b.templateLanguage || 'en'}) does not belong to the connected WhatsApp number. Open My templates, choose Sync from WhatsApp, then pick one that is approved.`);
  if (t.status !== 'APPROVED') throw badRequest(`Template "${t.name}" is ${t.status.toLowerCase()} — it must be approved by WhatsApp before broadcasting.`);
  if (['IMAGE', 'VIDEO', 'DOCUMENT'].includes(t.headerType) && !b.mediaUrl && !t.headerMediaUrl)
    throw badRequest(`Template "${t.name}" has a ${t.headerType.toLowerCase()} header — add the media before launching.`);
  const defaults: Record<string, unknown> = {};
  if (!b.mediaUrl && t.headerMediaUrl) Object.assign(defaults, { mediaUrl: t.headerMediaUrl, mediaType: t.headerType });
  // API clients may omit the body for template broadcasts — take it from the registry.
  if (!b.content.trim()) Object.assign(defaults, { content: t.body, templateCategory: b.templateCategory ?? t.category });
  return b.status === 'DRAFT' && Object.keys(defaults).length ? prisma.waBroadcast.update({ where: { id: b.id }, data: defaults }) : b;
}

/** Send one test message (with sample personalisation) to a staff phone. */
r.post('/broadcasts/:id/test', B, ah(async (req, res) => {
  const b = await withTemplateDefaults(await getBroadcast(req.params.id));
  const { phone } = z.object({ phone: z.string().min(7).max(20) }).parse(req.body);
  if (b.messageType === 'TEMPLATE' && !b.templateName) throw badRequest('Choose a template first.');
  const p = normalizePhone(phone);
  const vars = { name: req.user!.name, firstName: req.user!.name.split(' ')[0], phone: p, code: 'TEST-0001', course: 'Sample course', batch: 'Sample batch', owner: req.user!.name, dueAmount: '0.00', dueDate: new Date().toLocaleDateString('en-IN'), academy: 'Nexora Academy' };
  const msg = renderFor(b, vars);
  const provider = metaReady(await getMetaConfig()) ? 'META' : 'CHATWOOT';
  if (provider === 'META') await checkMetaBroadcast(b);
  const { send } = await prepareSender(b, provider);
  // Templates are sent exactly as approved; only free text can carry the [TEST] mark.
  const out = await send({ id: '', phone: p, name: req.user!.name, leadId: null, attempts: 0 }, { ...msg, content: provider === 'META' && b.messageType === 'TEMPLATE' ? msg.content : `[TEST] ${msg.content}` });
  await audit(prisma, req, 'WHATSAPP_TEST', 'wa_broadcast', b.id, null, { phone: p });
  res.json({ ok: true, ...out });
}));

r.post('/broadcasts/:id/launch', B, ah(async (req, res) => {
  const b = await withTemplateDefaults(await getBroadcast(req.params.id));
  const { scheduledAt } = z.object({ scheduledAt: z.coerce.date().optional().nullable() }).parse(req.body ?? {});
  const out = await launchBroadcast(req, b, scheduledAt);
  await audit(prisma, req, scheduledAt ? 'SCHEDULE' : 'LAUNCH', 'wa_broadcast', b.id, null, { recipients: out.recipients, scheduledAt });
  res.json(out);
}));

r.post('/broadcasts/:id/unschedule', B, ah(async (req, res) => {
  const n = await prisma.waBroadcast.updateMany({ where: { id: req.params.id, status: 'SCHEDULED' }, data: { status: 'DRAFT', scheduledAt: null } });
  if (!n.count) throw badRequest('Only scheduled broadcasts can be moved back to draft.');
  await prisma.waBroadcastRecipient.deleteMany({ where: { broadcastId: req.params.id } });
  await audit(prisma, req, 'UNSCHEDULE', 'wa_broadcast', req.params.id);
  res.json({ ok: true });
}));

r.post('/broadcasts/:id/pause', B, ah(async (req, res) => {
  const n = await prisma.waBroadcast.updateMany({ where: { id: req.params.id, status: { in: ['SENDING', 'SCHEDULED'] } }, data: { status: 'PAUSED', pausedReason: `Paused by ${req.user!.name}` } });
  if (!n.count) throw badRequest('Only sending or scheduled broadcasts can be paused.');
  await audit(prisma, req, 'PAUSE', 'wa_broadcast', req.params.id);
  res.json({ ok: true });
}));

r.post('/broadcasts/:id/resume', B, ah(async (req, res) => {
  const b = await getBroadcast(req.params.id);
  if (b.status !== 'PAUSED') throw badRequest('Only paused broadcasts can be resumed.');
  const future = b.scheduledAt && b.scheduledAt > new Date() && !b.startedAt;
  await prisma.waBroadcast.update({ where: { id: b.id }, data: future ? { status: 'SCHEDULED', pausedReason: null } : { status: 'SENDING', pausedReason: null, startedAt: b.startedAt ?? new Date() } });
  await audit(prisma, req, 'RESUME', 'wa_broadcast', b.id);
  res.json({ ok: true });
}));

r.post('/broadcasts/:id/cancel', B, ah(async (req, res) => {
  const b = await getBroadcast(req.params.id);
  if (!['SCHEDULED', 'SENDING', 'PAUSED'].includes(b.status)) throw badRequest('This broadcast cannot be cancelled.');
  await atomic(async (tx) => {
    await tx.waBroadcast.update({ where: { id: b.id }, data: { status: 'CANCELLED', completedAt: new Date() } });
    await tx.waBroadcastRecipient.updateMany({ where: { broadcastId: b.id, status: 'QUEUED' }, data: { status: 'SKIPPED', error: 'Broadcast cancelled' } });
    await audit(tx, req, 'CANCEL', 'wa_broadcast', b.id);
  });
  res.json({ ok: true });
}));

r.post('/broadcasts/:id/retry-failed', B, ah(async (req, res) => {
  const b = await getBroadcast(req.params.id);
  if (['DRAFT', 'CANCELLED'].includes(b.status)) throw badRequest('Nothing to retry for this broadcast.');
  const n = await prisma.waBroadcastRecipient.updateMany({ where: { broadcastId: b.id, status: 'FAILED', OR: [{ errorCode: null }, { errorCode: { notIn: PERMANENT_CODES } }] }, data: { status: 'QUEUED', error: null, errorCode: null, wamid: null, messageId: null, sentAt: null, retries: 0, nextAttemptAt: null } });
  if (!n.count) throw badRequest('There are no failed messages worth retrying: these contacts cannot receive WhatsApp messages from you.');
  await prisma.waBroadcast.update({ where: { id: b.id }, data: { status: 'SENDING', completedAt: null, pausedReason: null } });
  await audit(prisma, req, 'RETRY', 'wa_broadcast', b.id, null, { count: n.count });
  res.json({ requeued: n.count });
}));

r.post('/broadcasts/:id/duplicate', B, ah(async (req, res) => {
  const b = await getBroadcast(req.params.id);
  const code = await nextNumber('wa_broadcast', 'BC-{YY}-####');
  const copy = await prisma.waBroadcast.create({
    data: {
      code, name: `${b.name} (copy)`.slice(0, 120), description: b.description, audience: b.audience as any, messageType: b.messageType, content: b.content,
      templateName: b.templateName, templateLanguage: b.templateLanguage, templateCategory: b.templateCategory, templateParams: b.templateParams as any, headerParam: b.headerParam, buttonParams: (b.buttonParams ?? undefined) as any, mediaType: b.mediaType, mediaUrl: b.mediaUrl, ratePerMinute: b.ratePerMinute,
      createdById: req.user!.id, createdByName: req.user!.name,
    },
  });
  res.status(201).json(copy);
}));

const recipientWhere = (id: string, q: Record<string, unknown>): Prisma.WaBroadcastRecipientWhereInput => {
  const status = String(q.status || '');
  const byStatus: Prisma.WaBroadcastRecipientWhereInput =
    status === 'REPLIED' ? { repliedAt: { not: null } } : status === 'PENDING' ? { status: { in: ['QUEUED', 'SENDING'] } } : status ? { status } : {};
  return {
    broadcastId: id,
    ...byStatus,
    ...(q.q ? { OR: [{ name: { contains: String(q.q) } }, { phone: { contains: String(q.q).replace(/\s/g, '') } }] } : {}),
  };
};

r.get('/broadcasts/:id/recipients', B, ah(async (req, res) => {
  const { skip, take, page, pageSize } = paging(req.query);
  const where = recipientWhere(req.params.id, req.query);
  const [items, total] = await Promise.all([
    prisma.waBroadcastRecipient.findMany({ where, orderBy: [{ sentAt: { sort: 'desc', nulls: 'last' } }, { createdAt: 'asc' }], skip, take, select: { id: true, phone: true, name: true, leadId: true, studentId: true, status: true, error: true, attempts: true, conversationId: true, sentAt: true, deliveredAt: true, readAt: true, repliedAt: true } }),
    prisma.waBroadcastRecipient.count({ where }),
  ]);
  res.json({ items, total, page, pageSize });
}));

r.get('/broadcasts/:id/export', B, ah(async (req, res) => {
  const b = await getBroadcast(req.params.id);
  const rows = await prisma.waBroadcastRecipient.findMany({ where: recipientWhere(b.id, req.query), orderBy: { createdAt: 'asc' } });
  const csv = toCsv(rows.map((x) => ({ name: x.name, phone: x.phone, status: x.status, replied: x.repliedAt ? 'yes' : 'no', sentAt: x.sentAt, deliveredAt: x.deliveredAt, readAt: x.readAt, repliedAt: x.repliedAt, error: x.error ?? '', leadId: x.leadId ?? '', studentId: x.studentId ?? '' })));
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${b.code}-report.csv"`);
  res.send(csv);
}));

/**
 * Upload an image / PDF for a media broadcast. The file is stored in R2 and registered in wa_media: only
 * registered broadcast media is served by the public URL WhatsApp downloads it from.
 */
r.post('/media', can('whatsapp:broadcast', 'settings:manage'), upload.single('file'), verifyUploads, ah(async (req, res) => {
  const f = req.file;
  if (!f) throw badRequest('Choose an image or PDF to upload.');
  if (f.mimetype === 'image/webp') throw badRequest('WhatsApp needs a JPG or PNG image.');
  const type = f.mimetype === 'application/pdf' ? 'DOCUMENT' : 'IMAGE';
  await atomic(async (tx) => {
    await tx.waMedia.create({ data: { name: f.filename, contentType: f.mimetype, size: f.size, createdById: req.user!.id } });
    await audit(tx, req, 'UPLOAD', 'wa_media', f.filename, null, { size: f.size, type });
  });
  res.status(201).json({ url: mediaPublicUrl(f.filename), type, name: f.originalname, size: f.size });
}));

// ───────────────────────────── Templates ─────────────────────────────

/** WhatsApp language code: en, en_US, ml, zh_CN… */
const languageCode = z.string().max(20).regex(/^[a-z]{2,3}(_[A-Za-z0-9]{2,4})?$/, 'Choose a WhatsApp language, for example en, en_US or ml');

/** Built-in education template library (with which ones are already in the registry). */
r.get('/templates/library', can('whatsapp:send', 'whatsapp:broadcast'), ah(async (_req, res) => {
  const existing = await prisma.waTemplate.findMany({ where: { account: await templateAccount(), name: { in: TEMPLATE_LIBRARY.map((t) => t.name) } }, select: { id: true, name: true, language: true, status: true }, orderBy: { language: 'asc' } });
  res.json({
    groups: LIBRARY_GROUPS,
    items: TEMPLATE_LIBRARY.map((t) => {
      const versions = existing.filter((e) => e.name === t.name);
      return { ...t, paramCount: libraryParamCount(t.body), versions, imported: versions.find((e) => e.status === 'APPROVED') ?? versions.find((e) => e.language === 'en') ?? versions[0] ?? null };
    }),
  });
}));

/** Copy a library template into the registry, optionally translated (as a draft: only WhatsApp approves templates). */
r.post('/templates/library/:key/import', can('whatsapp:broadcast', 'settings:manage'), ah(async (req, res) => {
  const t = TEMPLATE_LIBRARY.find((x) => x.key === req.params.key);
  if (!t) throw notFound('Library template not found');
  const d = z.object({ name: z.string().regex(/^[a-z0-9_]+$/).max(200).optional(), language: languageCode.default('en'), body: z.string().trim().min(1).max(1024).optional(), footer: z.string().max(60).optional() }).parse(req.body ?? {});
  const vars = (s: string) => [...new Set([...s.matchAll(/\{\{\s*(\d+)\s*\}\}/g)].map((m) => Number(m[1])))].sort((a, b) => a - b).join();
  if (d.body && vars(d.body) !== vars(t.body)) throw badRequest(`Keep the same variables as the original text (${libraryParamCount(t.body)}): {{1}}, {{2}}…`);
  const name = d.name || t.name;
  const data = {
    category: t.category, body: d.body ?? t.body, headerType: t.headerType, header: t.header ?? null, footer: d.footer ?? t.footer ?? null, buttons: (t.buttons ?? undefined) as any,
    paramCount: libraryParamCount(t.body), libraryKey: t.key, source: 'LIBRARY',
  };
  const account = await templateAccount();
  const prev = await prisma.waTemplate.findUnique({ where: { account_name_language: { account, name, language: d.language } } });
  const out = prev
    ? await prisma.waTemplate.update({ where: { id: prev.id }, data: { ...data, source: prev.source === 'SYNCED' ? 'SYNCED' : 'LIBRARY' } })
    : await prisma.waTemplate.create({ data: { ...data, account, name, language: d.language, status: 'DRAFT' } });
  await audit(prisma, req, 'IMPORT', 'wa_template', out.id, null, { key: t.key, name });
  res.status(prev ? 200 : 201).json(out);
}));

r.get('/templates', can('whatsapp:send', 'whatsapp:broadcast'), ah(async (req, res) => {
  const account = await templateAccount();
  const orderBy = [{ name: 'asc' as const }, { language: 'asc' as const }];
  if (!req.query.all) return void res.json({ items: await prisma.waTemplate.findMany({ where: { account, isActive: true, status: 'APPROVED' }, orderBy }) });
  const [items, previous, number] = await Promise.all([
    prisma.waTemplate.findMany({ where: { account }, orderBy }), prisma.waTemplate.findMany({ where: { account: { not: account } }, orderBy }), connectedNumber(),
  ]);
  res.json({ items, previous, number });
}));

/** Copy templates of an earlier number to the connected one, as drafts: each account needs its own approval. */
r.post('/templates/copy', can('whatsapp:broadcast', 'settings:manage'), ah(async (req, res) => {
  const { ids } = z.object({ ids: z.array(z.string().max(40)).min(1).max(100) }).parse(req.body);
  const account = await templateAccount();
  const have = new Set((await prisma.waTemplate.findMany({ where: { account }, select: { name: true, language: true } })).map((t) => `${t.name}|${t.language}`));
  let copied = 0;
  for (const t of await prisma.waTemplate.findMany({ where: { id: { in: ids }, account: { not: account } } })) {
    const key = `${t.name}|${t.language}`;
    if (have.has(key)) continue;
    have.add(key);
    // WhatsApp's own sample links expire, so only media that staff uploaded is kept.
    const media = t.headerMediaUrl?.startsWith(mediaPublicUrl('')) ? t.headerMediaUrl : null;
    await prisma.waTemplate.create({ data: {
      account, name: t.name, language: t.language, category: t.category, body: t.body, headerType: t.headerType, header: t.header, headerMediaUrl: media, footer: t.footer,
      buttons: (t.buttons ?? undefined) as any, libraryKey: t.libraryKey, paramCount: t.paramCount, status: 'DRAFT', source: t.libraryKey ? 'LIBRARY' : 'MANUAL',
    } });
    copied++;
  }
  await audit(prisma, req, 'COPY', 'wa_template', null, null, { copied });
  res.json({ copied, skipped: ids.length - copied });
}));

/** Pull the templates of the WhatsApp account: directly from Meta, or from the Chatwoot inbox until Meta is connected. */
r.post('/templates/sync', can('whatsapp:broadcast', 'settings:manage'), ah(async (req, res) => {
  const c = await templateConnection();
  const direct = !!c;
  const list = c ? await metaTemplates(c) : (await inboxTemplates()).map((t) => ({ ...t, supported: true }));
  const account = await templateAccount();
  const existing = new Map((await prisma.waTemplate.findMany({ where: { account } })).map((t) => [`${t.name}|${t.language}`, t]));
  let created = 0;
  let updated = 0;
  let removed = 0;
  for (const { supported, ...t } of list) {
    const key = `${t.name}|${t.language}`;
    const prev = existing.get(key);
    existing.delete(key);
    // Keep a default header that staff uploaded: WhatsApp only returns a temporary link to its review sample.
    const own = prev?.headerMediaUrl && prev.headerMediaUrl.startsWith(mediaPublicUrl('')) ? prev.headerMediaUrl : t.headerMediaUrl;
    const data = { ...t, headerMediaUrl: own, buttons: (t.buttons ?? undefined) as any, source: 'SYNCED', ...('paramNames' in t && { paramNames: (t.paramNames ?? undefined) as any }), ...(!supported && { isActive: false }) };
    if (prev) {
      await prisma.waTemplate.update({ where: { id: prev.id }, data });
      updated++;
    } else {
      await prisma.waTemplate.create({ data: { ...data, account } });
      created++;
    }
  }
  // Meta's list is complete: anything we thought was on WhatsApp but is not there would only fail to send.
  if (direct) for (const t of existing.values()) if (!['DRAFT', 'DELETED'].includes(t.status)) {
    await prisma.waTemplate.update({ where: { id: t.id }, data: { status: 'DELETED', metaId: null } });
    removed++;
  }
  await audit(prisma, req, 'SYNC', 'wa_template', null, null, { found: list.length, created, updated, removed });
  res.json({ found: list.length, created, updated, removed });
}));

const mustBeCurrent = async (t: { account: string }) => {
  if (t.account !== (await templateAccount())) throw badRequest('This template belongs to an earlier WhatsApp number. Copy it to the connected number first.');
};

/** Send a template to Meta for approval. The result arrives on the webhook (or with the next sync). */
r.post('/templates/:id/submit', can('whatsapp:broadcast', 'settings:manage'), ah(async (req, res) => {
  const t = await prisma.waTemplate.findUnique({ where: { id: req.params.id } });
  if (!t) throw notFound('Template not found');
  await mustBeCurrent(t);
  const c = await templateConnection();
  if (!c) throw badRequest('Connect Meta in Settings → WhatsApp to submit templates from here.');
  if (['APPROVED', 'PENDING', 'IN_APPEAL'].includes(t.status) && t.metaId) throw badRequest(`This template is already ${t.status === 'APPROVED' ? 'approved' : 'being reviewed'}.`);
  const academy = (await getSettings()).academy;
  const sample: Record<string, string> = { name: 'Asha Menon', firstName: 'Asha', phone: '+919800000001', code: 'NXA-2026-00042', course: 'Full Stack Development', batch: 'January batch', owner: 'Priya', dueAmount: '12,500.00', dueDate: '15/01/2027', academy: academy.name };
  const lib = TEMPLATE_LIBRARY.find((x) => x.key === t.libraryKey);
  const media = ['IMAGE', 'VIDEO', 'DOCUMENT'].includes(t.headerType) && t.headerMediaUrl ? await loadMedia(t.headerMediaUrl).catch((e) => { throw badRequest(`The header media could not be loaded: ${e.message}`); }) : undefined;
  const { metaId, status, category, header, buttons } = await submitMetaTemplate(c, { ...t, buttons: t.buttons as any }, { examples: (lib?.params ?? []).map((p) => fill(p, sample)), media, phone: academy.phone });
  const out = await prisma.waTemplate.update({ where: { id: t.id }, data: { metaId, status, category, header, buttons: (buttons ?? undefined) as any, rejectedReason: null } });
  await audit(prisma, req, 'SUBMIT', 'wa_template', t.id, null, { name: t.name, status });
  res.json(out);
}));

/** No status here: whether a template is approved comes from WhatsApp (sync, submit, webhook), never from a form. */
const templateInput = z.object({
  name: z.string().min(1).max(200).regex(/^[a-z0-9_]+$/, 'WhatsApp template names use lowercase letters, numbers and _'),
  language: languageCode.default('en'),
  category: z.enum(['MARKETING', 'UTILITY', 'AUTHENTICATION']).default('MARKETING'),
  body: z.string().min(1).max(1024),
  headerType: z.enum(['NONE', 'TEXT', 'IMAGE', 'VIDEO', 'DOCUMENT']).default('NONE'),
  header: z.string().max(60).optional().nullable(),
  headerMediaUrl: z.string().url().max(1000).optional().nullable().or(z.literal('').transform(() => null)),
  footer: z.string().max(60).optional().nullable(),
  isActive: z.boolean().default(true),
});
const paramCount = (body: string) => {
  const n = [...body.matchAll(/\{\{\s*(\d+)\s*\}\}/g)].map((m) => Number(m[1]));
  return n.length ? Math.max(...n) : 0;
};

r.post('/templates', can('whatsapp:broadcast', 'settings:manage'), ah(async (req, res) => {
  const d = templateInput.parse(req.body);
  const t = await prisma.waTemplate.create({ data: { ...d, account: await templateAccount(), paramCount: paramCount(d.body), status: 'DRAFT', source: 'MANUAL' } });
  await audit(prisma, req, 'CREATE', 'wa_template', t.id, null, { name: t.name });
  res.status(201).json(t);
}));
r.put('/templates/:id', can('whatsapp:broadcast', 'settings:manage'), ah(async (req, res) => {
  const d = templateInput.parse(req.body);
  const cur = await prisma.waTemplate.findUnique({ where: { id: req.params.id } });
  if (!cur) throw notFound('Template not found');
  await mustBeCurrent(cur);
  const t = await prisma.waTemplate.update({ where: { id: cur.id }, data: { ...d, paramCount: paramCount(d.body) } });
  res.json(t);
}));
r.delete('/templates/:id', can('whatsapp:broadcast', 'settings:manage'), ah(async (req, res) => {
  await prisma.waTemplate.delete({ where: { id: req.params.id } });
  await audit(prisma, req, 'DELETE', 'wa_template', req.params.id);
  res.json({ ok: true });
}));

// ───────────────────────────── Opt-outs ─────────────────────────────

r.get('/opt-outs', can('whatsapp:broadcast'), ah(async (req, res) => {
  const { skip, take, page, pageSize } = paging(req.query);
  const q = String(req.query.q || '').trim();
  const where: Prisma.WaOptOutWhereInput = q ? { OR: [{ phone: { contains: q.replace(/\s/g, '') } }, { name: { contains: q } }] } : {};
  const [items, total] = await Promise.all([prisma.waOptOut.findMany({ where, orderBy: { createdAt: 'desc' }, skip, take }), prisma.waOptOut.count({ where })]);
  res.json({ items, total, page, pageSize });
}));
r.post('/opt-outs', can('whatsapp:broadcast', 'whatsapp:send'), ah(async (req, res) => {
  const d = z.object({ phone: z.string().min(7).max(20), name: z.string().max(120).optional().nullable(), reason: z.string().max(300).optional().nullable() }).parse(req.body);
  const phone = normalizePhone(d.phone);
  const o = await prisma.waOptOut.upsert({ where: { phone }, create: { phone, name: d.name, reason: d.reason || 'Added by staff', source: 'MANUAL', createdById: req.user!.id }, update: { reason: d.reason ?? undefined } });
  await audit(prisma, req, 'OPT_OUT', 'whatsapp', phone, null, { reason: d.reason });
  res.status(201).json(o);
}));
r.delete('/opt-outs/:phone', can('whatsapp:broadcast', 'whatsapp:send'), ah(async (req, res) => {
  const phone = normalizePhone(decodeURIComponent(req.params.phone));
  await prisma.waOptOut.deleteMany({ where: { phone } });
  await audit(prisma, req, 'OPT_IN', 'whatsapp', phone);
  res.json({ ok: true });
}));

export default r;
