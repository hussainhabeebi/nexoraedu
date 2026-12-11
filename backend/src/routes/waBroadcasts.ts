/** WhatsApp broadcast campaigns, approved templates and opt-outs (mounted under /whatsapp). */
import { Router } from 'express';
import { z } from 'zod';
import type { Prisma } from '#prisma';
import { prisma } from '../lib/prisma';
import { ah, badRequest, notFound, paging } from '../lib/http';
import { can } from '../lib/auth';
import { audit } from '../lib/audit';
import { nextNumber } from '../lib/sequence';
import { normalizePhone, toCsv } from '../lib/util';
import { sendWhatsApp, inboxTemplates } from '../services/chatwoot';
import { upload, verifyUploads } from '../lib/upload';
import { atomic } from '../lib/db';
import { audienceSchema, BROADCAST_VARIABLES, broadcastStats, HOURLY_LIMIT, hourlyQuota, launchBroadcast, loadMedia, mediaPublicUrl, renderFor, resolveAudience } from '../services/broadcast';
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
  mediaType: z.enum(['IMAGE', 'VIDEO', 'DOCUMENT']).optional().nullable(),
  mediaUrl: z.string().url().max(1000).optional().nullable().or(z.literal('').transform(() => null)),
  ratePerMinute: z.number().int().min(1).max(600).default(30),
});

async function getBroadcast(id: string) {
  const b = await prisma.waBroadcast.findUnique({ where: { id } });
  if (!b) throw notFound('Broadcast not found');
  return b;
}

r.get('/broadcasts/variables', B, (_req, res) => res.json({ items: BROADCAST_VARIABLES, hourlyLimit: HOURLY_LIMIT }));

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
  const { recipients, breakdown } = await resolveAudience(aud, req.user!.perms, req.user!.id);
  res.json({ total: recipients.length, breakdown, sample: recipients.slice(0, 8).map((r) => ({ phone: r.phone, name: r.name, source: r.source, vars: r.vars })) });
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
  res.json({ ...b, stats, quota, preview: sample ? renderFor(b, sample.vars as any).content : null });
}));

r.put('/broadcasts/:id', B, ah(async (req, res) => {
  const b = await getBroadcast(req.params.id);
  if (b.status !== 'DRAFT') throw badRequest('Only drafts can be edited. Unschedule the broadcast first.');
  const d = broadcastInput.parse(req.body);
  const out = await prisma.waBroadcast.update({ where: { id: b.id }, data: { ...d, audience: d.audience as any } });
  res.json(out);
}));

r.delete('/broadcasts/:id', B, ah(async (req, res) => {
  const b = await getBroadcast(req.params.id);
  if (b.status !== 'DRAFT') throw badRequest('Only drafts can be deleted. Cancel the broadcast instead.');
  await prisma.waBroadcast.delete({ where: { id: b.id } });
  await audit(prisma, req, 'DELETE', 'wa_broadcast', b.id, { name: b.name });
  res.json({ ok: true });
}));

/** Send one test message (with sample personalisation) to a staff phone. */
r.post('/broadcasts/:id/test', B, ah(async (req, res) => {
  const b = await getBroadcast(req.params.id);
  const { phone } = z.object({ phone: z.string().min(7).max(20) }).parse(req.body);
  if (b.messageType === 'TEMPLATE' && !b.templateName) throw badRequest('Choose a template first.');
  const p = normalizePhone(phone);
  const vars = { name: req.user!.name, firstName: req.user!.name.split(' ')[0], phone: p, code: 'TEST-0001', course: 'Sample course', batch: 'Sample batch', owner: req.user!.name, dueAmount: '0.00', dueDate: new Date().toLocaleDateString('en-IN'), academy: 'Nexora Academy' };
  const { content, params } = renderFor(b, vars);
  const files = b.messageType === 'TEXT' && b.mediaUrl ? [await loadMedia(b.mediaUrl)] : undefined;
  const out = await sendWhatsApp({
    phone: p, name: req.user!.name, content: `[TEST] ${content}`, files,
    template: b.messageType === 'TEMPLATE' && b.templateName ? { name: b.templateName, language: b.templateLanguage || 'en', category: b.templateCategory || 'MARKETING', params, media: b.mediaUrl ? { type: b.mediaType || 'IMAGE', url: b.mediaUrl } : null } : undefined,
  });
  await audit(prisma, req, 'WHATSAPP_TEST', 'wa_broadcast', b.id, null, { phone: p });
  res.json({ ok: true, ...out });
}));

r.post('/broadcasts/:id/launch', B, ah(async (req, res) => {
  const b = await getBroadcast(req.params.id);
  const { scheduledAt } = z.object({ scheduledAt: z.coerce.date().optional().nullable() }).parse(req.body ?? {});
  if (b.messageType === 'TEMPLATE' && b.templateName) {
    const t = await prisma.waTemplate.findUnique({ where: { name_language: { name: b.templateName, language: b.templateLanguage || 'en' } } });
    if (t && t.status !== 'APPROVED') throw badRequest(`Template "${t.name}" is ${t.status.toLowerCase()} — it must be approved by WhatsApp before broadcasting.`);
    if (t && ['IMAGE', 'VIDEO', 'DOCUMENT'].includes(t.headerType) && !b.mediaUrl && !t.headerMediaUrl)
      throw badRequest(`Template "${t.name}" has a ${t.headerType.toLowerCase()} header — add the media before launching.`);
    const fill: Record<string, unknown> = {};
    if (t && !b.mediaUrl && t.headerMediaUrl) Object.assign(fill, { mediaUrl: t.headerMediaUrl, mediaType: t.headerType });
    // API clients may omit the body for template broadcasts — take it from the registry.
    if (t && !b.content.trim()) Object.assign(fill, { content: t.body, templateCategory: b.templateCategory ?? t.category });
    if (Object.keys(fill).length) await prisma.waBroadcast.update({ where: { id: b.id }, data: fill });
  }
  const out = await launchBroadcast(req, (await getBroadcast(b.id)), scheduledAt);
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
  const n = await prisma.waBroadcastRecipient.updateMany({ where: { broadcastId: b.id, status: 'FAILED' }, data: { status: 'QUEUED', error: null } });
  if (!n.count) throw badRequest('There are no failed messages to retry.');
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
      templateName: b.templateName, templateLanguage: b.templateLanguage, templateCategory: b.templateCategory, templateParams: b.templateParams as any, mediaType: b.mediaType, mediaUrl: b.mediaUrl, ratePerMinute: b.ratePerMinute,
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
  const type = f.mimetype === 'application/pdf' ? 'DOCUMENT' : 'IMAGE';
  await atomic(async (tx) => {
    await tx.waMedia.create({ data: { name: f.filename, contentType: f.mimetype, size: f.size, createdById: req.user!.id } });
    await audit(tx, req, 'UPLOAD', 'wa_media', f.filename, null, { size: f.size, type });
  });
  res.status(201).json({ url: mediaPublicUrl(f.filename), type, name: f.originalname, size: f.size });
}));

// ───────────────────────────── Templates ─────────────────────────────

/** Built-in education template library (with which ones are already in the registry). */
r.get('/templates/library', can('whatsapp:send', 'whatsapp:broadcast'), ah(async (_req, res) => {
  const existing = await prisma.waTemplate.findMany({ where: { name: { in: TEMPLATE_LIBRARY.map((t) => t.name) } }, select: { id: true, name: true, language: true, status: true } });
  res.json({
    groups: LIBRARY_GROUPS,
    items: TEMPLATE_LIBRARY.map((t) => ({ ...t, paramCount: libraryParamCount(t.body), imported: existing.find((e) => e.name === t.name && e.language === 'en') ?? null })),
  });
}));

/** Copy a library template into the registry (as DRAFT until WhatsApp approves it, unless told otherwise). */
r.post('/templates/library/:key/import', can('whatsapp:broadcast', 'settings:manage'), ah(async (req, res) => {
  const t = TEMPLATE_LIBRARY.find((x) => x.key === req.params.key);
  if (!t) throw notFound('Library template not found');
  const d = z.object({ name: z.string().regex(/^[a-z0-9_]+$/).max(200).optional(), language: z.string().min(2).max(20).default('en'), status: z.enum(['DRAFT', 'PENDING', 'APPROVED']).default('DRAFT') }).parse(req.body ?? {});
  const name = d.name || t.name;
  const data = {
    category: t.category, body: t.body, headerType: t.headerType, header: t.header ?? null, footer: t.footer ?? null, buttons: (t.buttons ?? undefined) as any,
    paramCount: libraryParamCount(t.body), libraryKey: t.key, source: 'LIBRARY',
  };
  const prev = await prisma.waTemplate.findUnique({ where: { name_language: { name, language: d.language } } });
  const out = prev
    ? await prisma.waTemplate.update({ where: { id: prev.id }, data: { ...data, source: prev.source === 'SYNCED' ? 'SYNCED' : 'LIBRARY' } })
    : await prisma.waTemplate.create({ data: { ...data, name, language: d.language, status: d.status } });
  await audit(prisma, req, 'IMPORT', 'wa_template', out.id, null, { key: t.key, name });
  res.status(prev ? 200 : 201).json(out);
}));

r.get('/templates', can('whatsapp:send', 'whatsapp:broadcast'), ah(async (req, res) => {
  const items = await prisma.waTemplate.findMany({ where: req.query.all ? {} : { isActive: true, status: 'APPROVED' }, orderBy: [{ name: 'asc' }, { language: 'asc' }] });
  res.json({ items });
}));

/** Pull approved templates that Chatwoot synced from WhatsApp (Meta) for this inbox. */
r.post('/templates/sync', can('whatsapp:broadcast', 'settings:manage'), ah(async (req, res) => {
  const list = await inboxTemplates();
  let created = 0;
  let updated = 0;
  for (const t of list) {
    const data = { category: t.category, body: t.body, headerType: t.headerType, header: t.header, headerMediaUrl: t.headerMediaUrl, footer: t.footer, buttons: t.buttons ?? undefined, paramCount: t.paramCount, status: t.status, source: 'SYNCED' };
    const prev = await prisma.waTemplate.findUnique({ where: { name_language: { name: t.name, language: t.language } } });
    if (prev) {
      await prisma.waTemplate.update({ where: { id: prev.id }, data });
      updated++;
    } else {
      await prisma.waTemplate.create({ data: { name: t.name, language: t.language, ...data } });
      created++;
    }
  }
  await audit(prisma, req, 'SYNC', 'wa_template', null, null, { found: list.length, created, updated });
  res.json({ found: list.length, created, updated });
}));

const templateInput = z.object({
  name: z.string().min(1).max(200).regex(/^[a-z0-9_]+$/, 'WhatsApp template names use lowercase letters, numbers and _'),
  language: z.string().min(2).max(20).default('en'),
  category: z.enum(['MARKETING', 'UTILITY', 'AUTHENTICATION']).default('MARKETING'),
  body: z.string().min(1).max(1024),
  headerType: z.enum(['NONE', 'TEXT', 'IMAGE', 'VIDEO', 'DOCUMENT']).default('NONE'),
  header: z.string().max(60).optional().nullable(),
  headerMediaUrl: z.string().url().max(1000).optional().nullable().or(z.literal('').transform(() => null)),
  status: z.enum(['APPROVED', 'PENDING', 'DRAFT', 'REJECTED']).default('APPROVED'),
  footer: z.string().max(60).optional().nullable(),
  isActive: z.boolean().default(true),
});
const paramCount = (body: string) => {
  const n = [...body.matchAll(/\{\{\s*(\d+)\s*\}\}/g)].map((m) => Number(m[1]));
  return n.length ? Math.max(...n) : 0;
};

r.post('/templates', can('whatsapp:broadcast', 'settings:manage'), ah(async (req, res) => {
  const d = templateInput.parse(req.body);
  const t = await prisma.waTemplate.create({ data: { ...d, paramCount: paramCount(d.body), source: 'MANUAL' } });
  await audit(prisma, req, 'CREATE', 'wa_template', t.id, null, { name: t.name });
  res.status(201).json(t);
}));
r.put('/templates/:id', can('whatsapp:broadcast', 'settings:manage'), ah(async (req, res) => {
  const d = templateInput.parse(req.body);
  const t = await prisma.waTemplate.update({ where: { id: req.params.id }, data: { ...d, paramCount: paramCount(d.body) } });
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
