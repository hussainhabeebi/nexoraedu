/** WhatsApp control centre backed by Chatwoot (app.aiingo.com): 4-column inbox, CRM context, settings. */
import { Router, type Request } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { prisma } from '../lib/prisma';
import { ah, badRequest, notFound } from '../lib/http';
import { can, userCan } from '../lib/auth';
import { canAccessBatch, canAccessStudent, studentScope } from '../lib/policy';
import { audit } from '../lib/audit';
import { normalizePhone, render } from '../lib/util';
import * as cw from '../services/chatwoot';
import { createLead } from './crm';
import broadcastRoutes from './waBroadcasts';
import { atomic } from '../lib/db';
import { markHumanReply } from '../services/chatbot/bot';

const r = Router();

/**
 * API-08: which Chatwoot conversations a user may read or answer. Sales Manager / Admin / Management (leads:read_all)
 * see the whole inbox; everyone else only conversations linked to their own leads or to students in their scope.
 */
async function allowedConversationIds(req: Request): Promise<Set<number> | null> {
  if (userCan(req, 'leads:read_all')) return null;
  const [leads, scope] = await Promise.all([
    prisma.lead.findMany({ where: { ownerId: req.user!.id, chatwootConversationId: { not: null } }, select: { chatwootConversationId: true } }),
    studentScope(req.user!),
  ]);
  const ids = new Set(leads.map((l) => l.chatwootConversationId!));
  if (scope) {
    const sts = await prisma.student.findMany({ where: { AND: [scope, { lead: { chatwootConversationId: { not: null } } }] }, select: { lead: { select: { chatwootConversationId: true } } } });
    sts.forEach((s) => s.lead?.chatwootConversationId && ids.add(s.lead.chatwootConversationId));
  }
  return ids;
}
async function assertConversation(req: Request, id: number) {
  const allowed = await allowedConversationIds(req);
  if (allowed && !allowed.has(id)) throw notFound('Conversation not found');
}

// Integration settings (Super Admin / settings:manage) — INT-01 token stored encrypted, never returned.
r.get('/config', can('settings:manage', 'whatsapp:send', 'whatsapp:broadcast'), ah(async (_req, res) => res.json(await cw.publicChatwootConfig())));
r.put('/config', can('settings:manage'), ah(async (req, res) => {
  const d = z.object({
    enabled: z.boolean(),
    baseUrl: z.string().url(),
    accountId: z.string().regex(/^\d+$/, 'Account ID must be numeric'),
    inboxId: z.string().regex(/^\d+$/, 'Inbox ID must be numeric'),
    apiToken: z.string().min(10).optional().or(z.literal('')),
    webhookSecret: z.string().min(12).optional().or(z.literal('')),
    autoCreateLeads: z.boolean().default(true),
  }).parse(req.body);
  await cw.saveChatwootConfig({ ...d, apiToken: d.apiToken || undefined, webhookSecret: d.webhookSecret || undefined });
  cw.clearCwCache();
  verified.clear();
  await audit(prisma, req, 'UPDATE', 'integration', 'chatwoot', null, { ...d, apiToken: d.apiToken ? '***' : undefined, webhookSecret: d.webhookSecret ? '***' : undefined });
  res.json(await cw.publicChatwootConfig());
}));
r.post('/test', can('settings:manage', 'whatsapp:send'), ah(async (_req, res) => res.json(await cw.testConnection())));

// Broadcast campaigns, templates and opt-outs
r.use('/', broadcastRoutes);

// ───────────────────────────── Inbox workspace ─────────────────────────────

/** Conversation IDs confirmed to belong to the configured WhatsApp inbox (other inboxes in the account are off limits). */
const verified = new Map<number, string | null>();
async function inboxConversation(req: Request, idParam: string) {
  const id = Number(idParam);
  if (!Number.isInteger(id) || id <= 0) throw notFound('Conversation not found');
  await assertConversation(req, id);
  if (verified.has(id)) return { id, phone: verified.get(id) ?? null };
  const conv = await cw.getConversation(id);
  const phone = conv.contact.phone ? normalizePhone(conv.contact.phone) : null;
  if (verified.size > 5000) verified.clear();
  verified.set(id, phone);
  return { id, phone, conv };
}

async function myAgent(req: Request) {
  const agents = await cw.listAgents().catch(() => []);
  return agents.find((a: any) => a.email && a.email === req.user!.email.toLowerCase()) ?? null;
}

/** Everything the inbox chrome needs in one call: connected number, my agent, agents, teams, labels. */
r.get('/overview', can('whatsapp:send'), ah(async (req, res) => {
  const [inbox, agents, teams, labels] = await Promise.all([
    cw.getInbox().catch((e) => ({ error: e.message })),
    cw.listAgents().catch(() => []),
    cw.listTeams(),
    cw.listLabels().catch(() => []),
  ]);
  const me = agents.find((a: any) => a.email && a.email === req.user!.email.toLowerCase()) ?? null;
  const c = await cw.getChatwootConfig();
  res.json({
    chatwootUrl: `${c.baseUrl}/app/accounts/${c.accountId}/inbox/${c.inboxId}`,
    inbox: (inbox as any).error
      ? { connected: false, error: (inbox as any).error }
      : { connected: true, id: (inbox as any).id, name: (inbox as any).name, phone: (inbox as any).phone_number ?? null, channelType: (inbox as any).channel_type, provider: (inbox as any).provider ?? null },
    me,
    agents,
    teams,
    labels,
    canBroadcast: userCan(req, 'whatsapp:broadcast'),
  });
}));

/** Link Chatwoot contacts to Nexora leads/students by phone, respecting lead ownership. */
async function linkContacts(req: Request, items: any[]) {
  const phones = [...new Set(items.map((i) => (i.contact.phone ? normalizePhone(i.contact.phone) : null)).filter(Boolean))] as string[];
  if (!phones.length) return items.map((i) => ({ ...i, lead: null, student: null }));
  const [leads, students] = await Promise.all([
    prisma.lead.findMany({ where: { phoneNormalized: { in: phones } }, orderBy: { createdAt: 'desc' }, select: { id: true, code: true, name: true, status: true, phoneNormalized: true, ownerId: true } }),
    prisma.student.findMany({ where: { phoneNormalized: { in: phones } }, select: { id: true, studentCode: true, fullName: true, phoneNormalized: true, status: true } }),
  ]);
  const allLeads = userCan(req, 'leads:read_all');
  return items.map((i) => {
    const p = i.contact.phone ? normalizePhone(i.contact.phone) : null;
    const lead = leads.find((l) => l.phoneNormalized === p);
    return {
      ...i,
      lead: lead ? (allLeads || lead.ownerId === req.user!.id ? { id: lead.id, code: lead.code, status: lead.status, mine: lead.ownerId === req.user!.id } : { id: null, code: lead.code, status: lead.status, restricted: true }) : null,
      student: students.find((s) => s.phoneNormalized === p) ?? null,
    };
  });
}

r.get('/conversations', can('whatsapp:send'), ah(async (req, res) => {
  const q = z.object({
    status: z.enum(['open', 'pending', 'snoozed', 'resolved', 'all']).default('open'),
    assignee: z.enum(['all', 'unassigned', 'mine']).default('all'),
    label: z.string().max(100).optional(),
    q: z.string().max(100).optional(),
    page: z.coerce.number().int().min(1).max(500).default(1),
    sort: z.enum(['last_activity_at_desc', 'last_activity_at_asc', 'created_at_desc', 'priority_desc', 'waiting_since_asc']).optional(),
  }).parse(req.query);
  const agent = q.assignee === 'mine' ? await myAgent(req) : null;
  const data = await cw.listInboxConversations({ status: q.status, assignee: q.assignee, agentId: agent?.id, label: q.label, query: q.q, page: q.page, sort: q.sort });
  for (const i of data.items) verified.set(i.id, i.contact.phone ? normalizePhone(i.contact.phone) : null);
  // API-08: without leads:read_all only conversations linked to your own leads / students in your scope.
  const allowed = await allowedConversationIds(req);
  const items = allowed ? data.items.filter((i: any) => allowed.has(Number(i.id))) : data.items;
  res.json({ ...data, items: await linkContacts(req, items), scoped: Boolean(allowed), agentLinked: q.assignee !== 'mine' || Boolean(agent) });
}));

r.get('/conversations/:id', can('whatsapp:send'), ah(async (req, res) => {
  const { id } = await inboxConversation(req, req.params.id);
  const conv = await cw.getConversation(id);
  verified.set(conv.id, conv.contact.phone ? normalizePhone(conv.contact.phone) : null);
  res.json((await linkContacts(req, [conv]))[0]);
}));

r.get('/conversations/:id/messages', can('whatsapp:send'), ah(async (req, res) => {
  const { id } = await inboxConversation(req, req.params.id);
  const before = req.query.before ? Number(req.query.before) : undefined;
  const items = await cw.listMessages(id, before);
  const lastIncoming = items.filter((m: any) => m.type === 'incoming').slice(-1)[0];
  res.json({ items, hasMore: items.length >= 20, lastIncomingAt: lastIncoming?.createdAt ?? null });
}));

r.post('/conversations/:id/status', can('whatsapp:send'), ah(async (req, res) => {
  const { id } = await inboxConversation(req, req.params.id);
  const d = z.object({ status: z.enum(['open', 'resolved', 'pending', 'snoozed']), snoozedUntil: z.coerce.date().optional() }).parse(req.body);
  if (d.status === 'snoozed' && !d.snoozedUntil) throw badRequest('Choose until when to snooze.');
  await cw.toggleConversationStatus(id, d.status, d.snoozedUntil);
  await audit(prisma, req, 'WHATSAPP_STATUS', 'whatsapp', String(id), null, d);
  res.json({ ok: true });
}));
r.post('/conversations/:id/read', can('whatsapp:send'), ah(async (req, res) => {
  const { id } = await inboxConversation(req, req.params.id);
  await cw.markRead(id);
  res.json({ ok: true });
}));
r.post('/conversations/:id/unread', can('whatsapp:send'), ah(async (req, res) => {
  const { id } = await inboxConversation(req, req.params.id);
  await cw.markUnread(id);
  res.json({ ok: true });
}));
r.post('/conversations/:id/assign', can('whatsapp:send'), ah(async (req, res) => {
  const { id } = await inboxConversation(req, req.params.id);
  const d = z.object({ assigneeId: z.number().int().nullable().optional(), teamId: z.number().int().nullable().optional(), self: z.boolean().optional() }).parse(req.body);
  if (d.self) {
    const me = await myAgent(req);
    if (!me) throw badRequest('Your Nexora email does not match a Chatwoot agent, so conversations cannot be assigned to you.');
    d.assigneeId = me.id;
  }
  await cw.assignConversation(id, { assigneeId: d.assigneeId, teamId: d.teamId });
  await audit(prisma, req, 'WHATSAPP_ASSIGN', 'whatsapp', String(id), null, d);
  res.json({ ok: true });
}));
r.post('/conversations/:id/priority', can('whatsapp:send'), ah(async (req, res) => {
  const { id } = await inboxConversation(req, req.params.id);
  const { priority } = z.object({ priority: z.enum(['urgent', 'high', 'medium', 'low']).nullable() }).parse(req.body);
  await cw.setPriority(id, priority);
  res.json({ ok: true });
}));
r.post('/conversations/:id/labels', can('whatsapp:send'), ah(async (req, res) => {
  const { id } = await inboxConversation(req, req.params.id);
  const { labels } = z.object({ labels: z.array(z.string().min(1).max(100)).max(30) }).parse(req.body);
  res.json({ labels: await cw.setConversationLabels(id, labels) });
}));
r.post('/labels', can('whatsapp:send'), ah(async (req, res) => {
  const d = z.object({ title: z.string().min(2).max(60).regex(/^[\w-]+$/, 'Use letters, numbers, - and _ only'), color: z.string().regex(/^#[0-9a-f]{6}$/i).default('#4f46e5') }).parse(req.body);
  await cw.createLabel(d.title.toLowerCase(), d.color);
  res.status(201).json({ labels: await cw.listLabels() });
}));

const WA_TYPES = /^(image\/(jpeg|png|webp|gif)|video\/(mp4|3gpp)|audio\/(mpeg|ogg|aac|amr|mp4|webm)|application\/(pdf|msword|vnd\.openxmlformats-officedocument\.[\w.]+|vnd\.ms-excel|vnd\.ms-powerpoint)|text\/plain)$/;
const attach = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 16 * 1024 * 1024, files: 5 },
  fileFilter: (_req, f, cb) => (WA_TYPES.test(f.mimetype) ? cb(null, true) : cb(badRequest(`"${f.originalname}" is not a file type WhatsApp accepts.`) as any)),
});
const templateSchema = z.object({
  name: z.string().min(1),
  language: z.string().default('en'),
  category: z.string().default('UTILITY'),
  params: z.array(z.string()).default([]),
  media: z.object({ type: z.enum(['IMAGE', 'VIDEO', 'DOCUMENT']), url: z.string().url() }).nullable().optional(),
});

/** Compose: reply, private note, approved template, or attachments (multipart/form-data). */
r.post('/conversations/:id/messages', can('whatsapp:send'), attach.array('attachments', 5), ah(async (req, res) => {
  const { id, phone } = await inboxConversation(req, req.params.id);
  const body = { ...req.body, private: req.body.private === true || req.body.private === 'true', template: typeof req.body.template === 'string' ? JSON.parse(req.body.template || 'null') ?? undefined : req.body.template };
  const d = z.object({ content: z.string().max(4096).default(''), private: z.boolean().default(false), template: templateSchema.optional() }).parse(body);
  const files = (req.files as Express.Multer.File[] | undefined) ?? [];
  if (!d.content.trim() && !files.length) throw badRequest('Type a message or attach a file.');
  if (d.private && d.template) throw badRequest('Templates cannot be sent as private notes.');
  const msg = await cw.sendConversationMessage(id, { content: d.content, private: d.private, template: d.template, files });
  if (!d.private && phone) {
    const text = d.content || `[${files.map((f) => f.originalname).join(', ')}]`;
    const lead = await prisma.lead.findFirst({ where: { phoneNormalized: phone }, orderBy: { createdAt: 'desc' } });
    if (lead) {
      await atomic(async (tx) => {
        await tx.leadActivity.create({ data: { leadId: lead.id, type: 'WHATSAPP', direction: 'OUTBOUND', content: text, userId: req.user!.id, meta: { conversationId: id, messageId: msg.id, ...(d.template && { template: d.template.name }) } } });
        await tx.lead.update({ where: { id: lead.id }, data: { lastActivityAt: new Date(), chatwootConversationId: id, ...(lead.status === 'NEW' && { status: 'CONTACTED' }) } });
      });
    }
    const st = await prisma.student.findUnique({ where: { phoneNormalized: phone }, select: { id: true } });
    if (st) await prisma.studentHistory.create({ data: { studentId: st.id, type: 'COMMUNICATION', message: `WhatsApp sent: ${text.slice(0, 120)}`, userId: req.user!.id } });
  }
  if (!d.private) await markHumanReply(id, 'Nexora inbox'); // a person is answering: the chatbot steps back
  await audit(prisma, req, d.private ? 'WHATSAPP_NOTE' : 'WHATSAPP_REPLY', 'whatsapp', String(id), null, { template: d.template?.name, attachments: files.length });
  res.status(201).json(msg);
}));

/** Right-hand panel: Chatwoot contact + previous conversations + Nexora lead/student + broadcasts + opt-out. */
r.get('/conversations/:id/context', can('whatsapp:send'), ah(async (req, res) => {
  const { id } = await inboxConversation(req, req.params.id);
  const conv = await cw.getConversation(id);
  const phone = conv.contact.phone ? normalizePhone(conv.contact.phone) : null;
  verified.set(conv.id, phone);
  const [contact, previous] = conv.contact.id
    ? await Promise.all([cw.getContact(conv.contact.id).catch(() => null), cw.contactConversations(conv.contact.id).catch(() => [])])
    : [null, []];
  let lead: any = null;
  let student: any = null;
  let optOut = null;
  let broadcasts: any[] = [];
  if (phone) {
    const l = await prisma.lead.findFirst({
      where: { phoneNormalized: phone },
      orderBy: { createdAt: 'desc' },
      include: {
        course: { select: { id: true, name: true } },
        owner: { select: { id: true, name: true } },
        followUps: { where: { status: 'PENDING' }, orderBy: { dueAt: 'asc' }, take: 1 },
        activities: { orderBy: { createdAt: 'desc' }, take: 5, select: { id: true, type: true, direction: true, content: true, createdAt: true } },
      },
    });
    if (l) {
      lead = userCan(req, 'leads:read_all') || l.ownerId === req.user!.id
        ? { id: l.id, code: l.code, name: l.name, status: l.status, source: l.source, course: l.course, owner: l.owner, city: l.city, createdAt: l.createdAt, nextFollowUp: l.followUps[0] ?? null, activities: l.activities }
        : { id: null, code: l.code, status: l.status, owner: l.owner, restricted: true };
    }
    {
      const found = await prisma.student.findUnique({ where: { phoneNormalized: phone }, select: { id: true } });
      // Same scope as the student module (counselors: own leads' students, faculty: their batches).
      const visible = found && (userCan(req, 'finance:read') || (await canAccessStudent(req.user!, found.id)));
      const s = !visible ? null : await prisma.student.findUnique({
        where: { phoneNormalized: phone },
        include: { course: { select: { name: true } }, batch: { select: { name: true } }, feePlans: { select: { installments: { where: { status: { not: 'PAID' } }, select: { amount: true, paidAmount: true, dueDate: true }, orderBy: { dueDate: 'asc' } } } } },
      });
      if (s) {
        const inst = s.feePlans.flatMap((p) => p.installments);
        student = {
          id: s.id, studentCode: s.studentCode, fullName: s.fullName, status: s.status, email: s.email, course: s.course.name, batch: s.batch?.name ?? null, admissionDate: s.admissionDate,
          feeDue: inst.reduce((a, i) => a + Number(i.amount) - Number(i.paidAmount), 0),
          overdue: inst.some((i) => i.dueDate < new Date()),
          nextDueDate: inst[0]?.dueDate ?? null,
        };
      }
    }
    optOut = await prisma.waOptOut.findUnique({ where: { phone } });
    broadcasts = await prisma.waBroadcastRecipient.findMany({
      where: { phone, sentAt: { not: null } },
      orderBy: { sentAt: 'desc' },
      take: 5,
      select: { status: true, sentAt: true, readAt: true, repliedAt: true, broadcast: { select: { id: true, name: true, code: true } } },
    });
  }
  res.json({ conversation: conv, contact, phone, previous: previous.filter((p: any) => p.id !== conv.id).slice(0, 10), lead, student, optOut, broadcasts });
}));

/** Turn an unknown WhatsApp contact into a CRM lead. */
r.post('/conversations/:id/create-lead', can('leads:create'), ah(async (req, res) => {
  const conv = await cw.getConversation((await inboxConversation(req, req.params.id)).id);
  if (!conv.contact.phone) throw badRequest('This contact has no phone number.');
  const d = z.object({ name: z.string().min(2).max(120), email: z.string().email().optional().or(z.literal('')), courseId: z.string().optional().or(z.literal('')), notes: z.string().max(2000).optional() }).parse(req.body);
  const phone = normalizePhone(conv.contact.phone);
  const exists = await prisma.lead.findFirst({ where: { phoneNormalized: phone } });
  if (exists) throw badRequest(`A lead (${exists.code}) already exists for this number.`);
  const lead = await atomic((tx) =>
    createLead(
      tx,
      // Counselors who only see their own leads keep the lead they create; others use the auto-assignment rule.
      { name: d.name, phone, email: d.email || null, courseId: d.courseId || null, source: 'whatsapp', notes: d.notes, ownerId: userCan(req, 'leads:read_all') ? null : req.user!.id },
      req.user!.id,
      { chatwootContactId: conv.contact.id, chatwootConversationId: conv.id },
    ),
  );
  await audit(prisma, req, 'CREATE', 'lead', lead.id, null, { from: 'whatsapp', conversationId: conv.id });
  res.status(201).json(lead);
}));

/** Edit the contact of a conversation you may access (name / email in Chatwoot). */
r.put('/conversations/:id/contact', can('whatsapp:send'), ah(async (req, res) => {
  const d = z.object({ name: z.string().min(1).max(120).optional(), email: z.string().email().nullable().optional().or(z.literal('')) }).parse(req.body);
  const conv = await cw.getConversation((await inboxConversation(req, req.params.id)).id);
  if (!conv.contact.id) throw notFound('Contact not found');
  await cw.updateContact(conv.contact.id, { name: d.name, email: d.email === '' ? null : d.email });
  res.json({ ok: true });
}));

// Canned responses (shared with Chatwoot agents; type "/" in the composer)
r.get('/canned-responses', can('whatsapp:send'), ah(async (_req, res) => res.json({ items: await cw.listCannedResponses() })));
r.post('/canned-responses', can('whatsapp:send'), ah(async (req, res) => {
  const d = z.object({ shortCode: z.string().min(2).max(40).regex(/^[\w-]+$/, 'Use letters, numbers, - and _ only'), content: z.string().min(1).max(2000) }).parse(req.body);
  await cw.createCannedResponse(d.shortCode, d.content);
  res.status(201).json({ items: await cw.listCannedResponses() });
}));
r.delete('/canned-responses/:id', can('whatsapp:send'), ah(async (req, res) => {
  await cw.deleteCannedResponse(Number(req.params.id));
  res.json({ ok: true });
}));

// ───────────────────────────── Lead / student chat panels ─────────────────────────────

const sendSchema = z.object({ content: z.string().min(1).max(4096), template: templateSchema.optional() });

r.post('/conversations/:id/reply', can('whatsapp:send'), ah(async (req, res) => {
  const { id } = await inboxConversation(req, req.params.id);
  const d = sendSchema.parse(req.body);
  const out = await cw.replyToConversation(id, d.content, d.template);
  await markHumanReply(id, 'Nexora inbox'); // a person is answering: the chatbot steps back
  await audit(prisma, req, 'WHATSAPP_REPLY', 'whatsapp', String(id));
  res.json(out);
}));

async function logLeadWa(leadId: string, userId: string, content: string, conversationId: number) {
  await atomic(async (tx) => {
    await tx.leadActivity.create({ data: { leadId, type: 'WHATSAPP', direction: 'OUTBOUND', content, userId, meta: { conversationId } } });
    await tx.lead.update({ where: { id: leadId }, data: { chatwootConversationId: conversationId, lastActivityAt: new Date() } });
  });
}

// Send to a lead (owner or leads:read_all)
r.post('/leads/:id/send', can('whatsapp:send'), ah(async (req, res) => {
  const d = sendSchema.parse(req.body);
  const lead = await prisma.lead.findFirst({ where: { id: req.params.id, ...(userCan(req, 'leads:read_all') ? {} : { ownerId: req.user!.id }) } });
  if (!lead) throw notFound('Lead not found');
  const out = await cw.sendWhatsApp({ phone: lead.phoneNormalized, name: lead.name, email: lead.email, content: d.content, template: d.template, conversationId: lead.chatwootConversationId });
  await logLeadWa(lead.id, req.user!.id, d.content, out.conversationId!);
  if (out.conversationId) await markHumanReply(out.conversationId, 'Nexora lead page');
  if (out.contactId && !lead.chatwootContactId) await prisma.lead.update({ where: { id: lead.id }, data: { chatwootContactId: out.contactId } });
  res.json(out);
}));
r.get('/leads/:id/messages', can('whatsapp:send'), ah(async (req, res) => {
  const lead = await prisma.lead.findFirst({ where: { id: req.params.id, ...(userCan(req, 'leads:read_all') ? {} : { ownerId: req.user!.id }) } });
  if (!lead) throw notFound('Lead not found');
  if (!lead.chatwootConversationId) return res.json({ items: [], conversationId: null });
  res.json({ items: await cw.listMessages(lead.chatwootConversationId), conversationId: lead.chatwootConversationId });
}));

r.post('/students/:id/send', can('whatsapp:send'), ah(async (req, res) => {
  const d = sendSchema.parse(req.body);
  if (!(await canAccessStudent(req.user!, req.params.id))) throw notFound('Student not found');
  const st = await prisma.student.findUniqueOrThrow({ where: { id: req.params.id }, include: { lead: true } });
  const out = await cw.sendWhatsApp({ phone: st.phoneNormalized, name: st.fullName, email: st.email, content: d.content, template: d.template, conversationId: st.lead?.chatwootConversationId });
  if (st.lead) await logLeadWa(st.lead.id, req.user!.id, d.content, out.conversationId!);
  if (out.conversationId) await markHumanReply(out.conversationId, 'Nexora student page');
  await prisma.studentHistory.create({ data: { studentId: st.id, type: 'COMMUNICATION', message: `WhatsApp sent: ${d.content.slice(0, 120)}`, userId: req.user!.id } });
  res.json(out);
}));

// UI-15 quick bulk send (selected leads or a batch) with {{name}} personalisation — for campaigns use /broadcasts.
r.post('/bulk', can('whatsapp:send'), ah(async (req, res) => {
  const d = sendSchema.extend({ leadIds: z.array(z.string()).max(500).optional(), batchId: z.string().optional() }).parse(req.body);
  if (!d.leadIds?.length && !d.batchId) throw badRequest('Choose leads or a batch.');
  const targets: { name: string; phone: string; email?: string | null; leadId?: string; conv?: number | null }[] = [];
  if (d.leadIds?.length) {
    const leads = await prisma.lead.findMany({ where: { id: { in: d.leadIds }, ...(userCan(req, 'leads:read_all') ? {} : { ownerId: req.user!.id }) } });
    targets.push(...leads.map((l) => ({ name: l.name, phone: l.phoneNormalized, email: l.email, leadId: l.id, conv: l.chatwootConversationId })));
  }
  if (d.batchId) {
    // Whole-batch messages: only users with access to that batch (not counselors).
    if (!(await canAccessBatch(req.user!, d.batchId))) throw notFound('Batch not found');
    const sts = await prisma.student.findMany({ where: { batchId: d.batchId, status: { in: ['ADMITTED', 'ACTIVE'] } }, include: { lead: true } });
    targets.push(...sts.map((s) => ({ name: s.fullName, phone: s.phoneNormalized, email: s.email, leadId: s.lead?.id, conv: s.lead?.chatwootConversationId })));
  }
  const opted = new Set((await prisma.waOptOut.findMany({ where: { phone: { in: targets.map((t) => t.phone) } }, select: { phone: true } })).map((o) => o.phone));
  const results = [];
  for (const t of targets) {
    const content = render(d.content, { name: t.name });
    if (opted.has(t.phone)) {
      results.push({ phone: t.phone, ok: false, error: 'Opted out' });
      continue;
    }
    try {
      const out = await cw.sendWhatsApp({ phone: t.phone, name: t.name, email: t.email, content, template: d.template && { ...d.template, params: d.template.params.map((p) => render(p, { name: t.name })) }, conversationId: t.conv });
      if (t.leadId) await logLeadWa(t.leadId, req.user!.id, content, out.conversationId!);
      await prisma.notificationLog.create({ data: { channel: 'WHATSAPP', recipient: t.phone, templateKey: 'bulk', body: content, status: 'SENT', providerRef: `cw:${out.conversationId}:${out.messageId}` } });
      results.push({ phone: t.phone, ok: true });
    } catch (e: any) {
      await prisma.notificationLog.create({ data: { channel: 'WHATSAPP', recipient: t.phone, templateKey: 'bulk', body: content, status: 'FAILED', error: e.message } });
      results.push({ phone: t.phone, ok: false, error: e.message });
    }
  }
  await audit(prisma, req, 'BULK_WHATSAPP', 'whatsapp', null, null, { count: targets.length });
  res.json({ sent: results.filter((x) => x.ok).length, failed: results.filter((x) => !x.ok).length, results });
}));

export default r;
