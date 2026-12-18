/**
 * Sales workspace (client document §3), mounted at /sales:
 *   GET  /sales/meta                 outcomes, objections, placeholders, which channels and AI features are ready
 *   GET  /sales/queue                a caller's daily call list, ordered by lead score and best time to call
 *   POST /sales/leads/:id/calls      log a call: outcome, note, objection; updates stage and next follow-up
 *   POST /sales/calls/summarize      AI summary and objection tag for a call note (off until the privacy review)
 *   GET/POST/PATCH /sales/templates  email and text templates
 *   POST /sales/messages/draft       AI draft of an email or text (no lead data sent); sent only after review
 *   POST /sales/messages/preview     who will get the message, and who is skipped and why
 *   POST /sales/messages             send to one or many leads (opt-outs respected, every message stored)
 *   GET  /sales/messages             message history (per lead, per batch, or mine)
 *   GET/POST/DELETE /sales/opt-outs  opt-out list for email and text
 *   GET  /sales/report               per caller: calls, connected, follow-ups due, conversions, messages; weekly summary
 * Leads stay with one caller at a time; bulk reassignment is POST /crm/leads/assign (Sales Manager and Admin).
 */
import { Router, type Request } from 'express';
import { z } from 'zod';
import type { Prisma } from '#prisma';
import { prisma } from '../lib/prisma';
import { atomic } from '../lib/db';
import { ah, badRequest, forbidden, notFound } from '../lib/http';
import { can, userCan } from '../lib/auth';
import { audit } from '../lib/audit';
import { getSettings } from '../lib/settings';
import { endOfDayUtc, isoDate, parseIsoDate, toCalendarDate, zonedTimeToUtc } from '../lib/caldate';
import { ddmmyyyy, sendTable } from '../lib/exportFormats';
import { normalizeEmail, normalizePhone } from '../lib/util';
import { aiConfigured } from '../services/chatbot/claude';
import { emailProvider } from '../services/notify';
import {
  OBJECTIONS, OBJECTION_KEYS, OUTCOMES, OUTCOME_KEYS, PLACEHOLDERS, addressFor, bestTime, channelReady, deliver, isConnected,
  leadScore, leadVars, renderTemplate, slotRates, suggestFollowUp, textProvider, type Outcome,
} from '../services/sales';
import { draftMessage, summarizeNote } from '../services/salesAi';
import { getScopedLead, scope } from './crm';

const r = Router();
const OPEN = ['NEW', 'CONTACTED', 'INTERESTED', 'COUNSELLED', 'APPLICATION'] as const;
const MANAGE = ['leads:assign'] as const; // Sales Manager, Admin, Super Admin
const isManager = (req: Request) => userCan(req, 'leads:read_all');

r.get('/meta', can('leads:read'), ah(async (req, res) => {
  const s = await getSettings();
  const callers = isManager(req) ? await prisma.user.findMany({ where: { isActive: true, roles: { some: { role: { key: { in: ['counselor', 'sales_manager'] } } } } }, select: { id: true, name: true }, orderBy: { name: 'asc' } }) : [];
  res.json({
    callers,
    outcomes: Object.entries(OUTCOMES).map(([value, v]) => ({ value, ...v })),
    objections: Object.entries(OBJECTIONS).map(([value, label]) => ({ value, label })),
    placeholders: PLACEHOLDERS,
    channels: { EMAIL: !!emailProvider(), TEXT: !!textProvider() },
    ai: { draft: aiConfigured(), noteSummary: aiConfigured() && !!s.crm.aiLeadDataEnabled },
  });
}));

// ───────────── Daily call list ─────────────

const dayBounds = (date: string | undefined, tz: string) => {
  const c = (date && parseIsoDate(date)) || toCalendarDate(new Date(), tz);
  return { iso: isoDate(c), start: zonedTimeToUtc(c, tz), end: endOfDayUtc(c, tz) };
};

r.get('/queue', can('leads:read'), ah(async (req, res) => {
  const s = await getSettings();
  const tz = s.academy.timeZone;
  const day = dayBounds(req.query.date ? String(req.query.date) : undefined, tz);
  const userId = req.query.userId && isManager(req) ? String(req.query.userId) : req.user!.id;
  const staleBefore = new Date(day.end.getTime() - s.crm.inactivityDays * 864e5);
  const leads = await prisma.lead.findMany({
    where: {
      ownerId: userId, status: { in: [...OPEN] },
      OR: [{ status: 'NEW' }, { nextFollowUpAt: { lte: day.end } }, { lastActivityAt: { lte: staleBefore } }],
    },
    include: { course: { select: { id: true, name: true } } }, take: 300,
  });
  const ids = leads.map((l) => l.id);
  const since = new Date(Date.now() - 90 * 864e5);
  const [calls, teamCalls] = await Promise.all([
    prisma.leadActivity.findMany({ where: { leadId: { in: ids }, type: 'CALL' }, select: { leadId: true, outcome: true, createdAt: true, content: true, meta: true }, orderBy: { createdAt: 'desc' } }),
    prisma.leadActivity.findMany({ where: { type: 'CALL', createdAt: { gte: since } }, select: { leadId: true, outcome: true, createdAt: true }, take: 20_000, orderBy: { createdAt: 'desc' } }),
  ]);
  const rates = slotRates(teamCalls, tz);
  const nowHour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', hour12: false }).format(new Date())) % 24;
  const items = leads.map((l) => {
    const mine = calls.filter((c) => c.leadId === l.id);
    const sc = leadScore(l, mine);
    const bt = bestTime(mine, rates, tz);
    const last = mine[0];
    const calledToday = mine.some((c) => c.createdAt >= day.start && c.createdAt <= day.end);
    return {
      id: l.id, code: l.code, name: l.name, phone: l.phone, email: l.email, status: l.status, course: l.course, source: l.source, city: l.city,
      nextFollowUpAt: l.nextFollowUpAt, followUpDue: !!l.nextFollowUpAt && l.nextFollowUpAt <= day.end, score: sc.score, reasons: sc.reasons, bestTime: bt,
      bestTimeNow: !!bt && nowHour >= bt.slot && nowHour < bt.slot + 2, calledToday,
      lastCall: last ? { at: last.createdAt, outcome: last.outcome, outcomeLabel: (OUTCOMES as any)[last.outcome ?? '']?.label ?? last.outcome, note: last.content, objection: (last.meta as any)?.objection ?? null } : null,
    };
  });
  // Not yet called today first; then the slot that is best now; then score.
  items.sort((a, b) => Number(a.calledToday) - Number(b.calledToday) || Number(b.bestTimeNow) - Number(a.bestTimeNow) || b.score - a.score);
  const todays = await prisma.leadActivity.findMany({ where: { userId, type: 'CALL', createdAt: { gte: day.start, lte: day.end } }, select: { outcome: true } });
  res.json({
    date: day.iso, dateLabel: ddmmyyyy(day.iso), userId, items,
    stats: { listed: items.length, calledToday: todays.length, connectedToday: todays.filter((c) => isConnected(c.outcome)).length, followUpsDue: items.filter((i) => i.followUpDue).length },
  });
}));

// ───────────── Logging a call ─────────────

const callInput = z.object({
  outcome: z.enum(OUTCOME_KEYS),
  note: z.string().trim().max(3000).optional().default(''),
  objection: z.enum(OBJECTION_KEYS).nullable().optional(),
  durationSec: z.number().int().min(0).max(4 * 3600).optional(),
  /** undefined = use the suggestion; null = no follow-up */
  nextFollowUpAt: z.coerce.date().nullable().optional(),
  aiSummary: z.string().trim().max(600).optional(),
});

r.post('/leads/:id/calls', can('leads:update'), ah(async (req, res) => {
  const lead = await getScopedLead(req, req.params.id);
  const d = callInput.parse(req.body);
  if (lead.status === 'ADMITTED' || lead.status === 'JUNK') throw badRequest('This lead is closed.');
  if ((d.outcome === 'NOT_INTERESTED') && !d.objection) throw badRequest('Choose the reason (objection) for not interested.');
  const tz = (await getSettings()).academy.timeZone;
  const suggestion = suggestFollowUp(d.outcome, new Date(), tz);
  const next = d.nextFollowUpAt === undefined ? suggestion?.at ?? null : d.nextFollowUpAt;
  if (next && next.getTime() < Date.now() - 60_000) throw badRequest('The next follow-up must be in the future.');
  const stage: Record<string, string | undefined> = {
    INTERESTED: ['NEW', 'CONTACTED'].includes(lead.status) ? 'INTERESTED' : undefined,
    NOT_INTERESTED: 'NOT_INTERESTED', WRONG_NUMBER: 'JUNK',
  };
  let newStatus = stage[d.outcome] ?? (lead.status === 'NEW' && isConnected(d.outcome) ? 'CONTACTED' : undefined);
  if (lead.status === 'NEW' && !newStatus && !isConnected(d.outcome)) newStatus = 'CONTACTED'; // an attempt was made
  const closing = newStatus === 'NOT_INTERESTED' || newStatus === 'JUNK';
  const reason = d.outcome === 'WRONG_NUMBER' ? 'Wrong number' : closing ? OBJECTIONS[d.objection!] : null;
  const label = OUTCOMES[d.outcome as Outcome].label;
  const result = await atomic(async (tx) => {
    const act = await tx.leadActivity.create({
      data: { leadId: lead.id, type: 'CALL', direction: 'OUTBOUND', outcome: d.outcome, content: d.note || label, nextStep: next ? `Follow up ${next.toISOString()}` : null, userId: req.user!.id, meta: { objection: d.objection ?? null, durationSec: d.durationSec ?? null, aiSummary: d.aiSummary ?? null } },
    });
    // The pending follow-up this call answers is done; later ones stay.
    await tx.followUp.updateMany({ where: { leadId: lead.id, status: 'PENDING', dueAt: { lte: new Date(Date.now() + 12 * 3600_000) } }, data: { status: 'DONE', completedAt: new Date() } });
    if (closing) await tx.followUp.updateMany({ where: { leadId: lead.id, status: 'PENDING' }, data: { status: 'CANCELLED' } });
    else if (next) await tx.followUp.create({ data: { leadId: lead.id, dueAt: next, mode: 'CALL', note: suggestion && d.nextFollowUpAt === undefined ? suggestion.reason : `After call: ${label}`, userId: lead.ownerId ?? req.user!.id } });
    const pending = closing ? null : await tx.followUp.findFirst({ where: { leadId: lead.id, status: 'PENDING' }, orderBy: { dueAt: 'asc' } });
    await tx.lead.update({ where: { id: lead.id }, data: { lastActivityAt: new Date(), nextFollowUpAt: pending?.dueAt ?? null, ...(newStatus && { status: newStatus as any, ...(closing && { closeReason: reason }) }) } });
    if (newStatus) await tx.leadActivity.create({ data: { leadId: lead.id, type: 'STATUS', content: `${lead.status} → ${newStatus}${reason ? ` (${reason})` : ''}`, userId: req.user!.id } });
    await audit(tx, req, 'CALL', 'lead', lead.id, { status: lead.status }, { outcome: d.outcome, objection: d.objection ?? null, status: newStatus ?? lead.status, nextFollowUpAt: pending?.dueAt ?? null, aiSummaryUsed: !!d.aiSummary });
    return { activityId: act.id, status: newStatus ?? lead.status, nextFollowUpAt: pending?.dueAt ?? null };
  });
  res.status(201).json({ ...result, suggestion, nextAction: d.outcome === 'ADMISSION_CONFIRMED' ? 'APPLICATION' : null });
}));

r.get('/follow-up-suggestion', can('leads:read'), ah(async (req, res) => {
  const outcome = z.enum(OUTCOME_KEYS).parse(req.query.outcome);
  res.json({ suggestion: suggestFollowUp(outcome, new Date(), (await getSettings()).academy.timeZone) });
}));

r.post('/calls/summarize', can('leads:update'), ah(async (req, res) => {
  const { note } = z.object({ note: z.string().trim().min(20, 'Write a little more in the note first.').max(3000) }).parse(req.body);
  if (!(await getSettings()).crm.aiLeadDataEnabled) throw forbidden('AI summaries of call notes are off until the data-privacy review is complete (Settings → CRM).');
  const out = await summarizeNote(note);
  await audit(prisma, req, 'AI_SUMMARY', 'call_note', null, null, { chars: note.length, objection: out.objection });
  res.json(out);
}));

// ───────────── Templates ─────────────

const templateInput = z.object({
  name: z.string().trim().min(2).max(80),
  channel: z.enum(['EMAIL', 'TEXT']),
  subject: z.string().trim().max(150).nullable().optional(),
  body: z.string().trim().min(5).max(3000),
  dltTemplateId: z.string().trim().max(40).nullable().optional(),
  aiDrafted: z.boolean().default(false),
});
const checkTemplate = (t: { channel: string; subject?: string | null; body: string }) => {
  if (t.channel === 'EMAIL' && !t.subject) throw badRequest('An email template needs a subject.');
  if (t.channel === 'TEXT' && t.body.length > 480) throw badRequest('Keep a text message to 480 characters (3 SMS parts).');
  const unknown = [...`${t.subject ?? ''} ${t.body}`.matchAll(/\{\{\s*(\w+)\s*\}\}/g)].map((m) => m[1]).filter((k) => !(PLACEHOLDERS as readonly string[]).includes(k));
  if (unknown.length) throw badRequest(`Unknown placeholder: {{${unknown[0]}}}. Use ${PLACEHOLDERS.map((p) => `{{${p}}}`).join(', ')}.`);
};

r.get('/templates', can('leads:read'), ah(async (req, res) => {
  const all = req.query.all === 'true' && userCan(req, 'leads:assign');
  res.json({ items: await prisma.salesTemplate.findMany({ where: all ? {} : { isActive: true }, orderBy: [{ channel: 'asc' }, { name: 'asc' }] }) });
}));
r.post('/templates', can(...MANAGE), ah(async (req, res) => {
  const d = templateInput.parse(req.body);
  checkTemplate(d);
  const t = await prisma.salesTemplate.create({ data: { ...d, subject: d.channel === 'EMAIL' ? d.subject : null, dltTemplateId: d.channel === 'TEXT' ? d.dltTemplateId ?? null : null, createdById: req.user!.id } });
  await audit(prisma, req, 'CREATE', 'sales_template', t.id, null, t);
  res.status(201).json(t);
}));
r.patch('/templates/:id', can(...MANAGE), ah(async (req, res) => {
  const before = await prisma.salesTemplate.findUnique({ where: { id: req.params.id } });
  if (!before) throw notFound('Template not found');
  const d = templateInput.partial().extend({ isActive: z.boolean().optional() }).parse(req.body);
  const merged = { ...before, ...d, channel: before.channel };
  checkTemplate(merged);
  const t = await prisma.salesTemplate.update({ where: { id: before.id }, data: { ...d, channel: before.channel } });
  await audit(prisma, req, 'UPDATE', 'sales_template', t.id, before, t);
  res.json(t);
}));

// ───────────── Messages ─────────────

r.post('/messages/draft', can('leads:update'), ah(async (req, res) => {
  const d = z.object({ channel: z.enum(['EMAIL', 'TEXT']), courseId: z.string().nullable().optional(), stage: z.enum(OPEN).nullable().optional(), purpose: z.string().trim().min(5).max(300) }).parse(req.body);
  const course = d.courseId ? await prisma.course.findUnique({ where: { id: d.courseId }, select: { name: true } }) : null;
  const out = await draftMessage({ channel: d.channel, course: course?.name, stage: d.stage, purpose: d.purpose });
  const body = d.channel === 'TEXT' ? out.body.slice(0, 480) : out.body;
  await audit(prisma, req, 'AI_DRAFT', 'sales_message', null, null, { channel: d.channel, purpose: d.purpose });
  res.json({ subject: d.channel === 'EMAIL' ? out.subject : null, body, aiDrafted: true });
}));

const sendInput = z.object({
  channel: z.enum(['EMAIL', 'TEXT']),
  leadIds: z.array(z.string()).min(1).max(200),
  templateId: z.string().optional(),
  subject: z.string().trim().max(150).optional(),
  body: z.string().trim().max(3000).optional(),
  aiDrafted: z.boolean().default(false),
  /** The sender confirms they read the message (required for AI drafts). */
  reviewed: z.boolean().default(false),
});

async function prepare(req: Request, d: z.infer<typeof sendInput>) {
  let subject = d.subject ?? null;
  let body = d.body ?? '';
  let template = null as Awaited<ReturnType<typeof prisma.salesTemplate.findUnique>>;
  if (d.templateId) {
    template = await prisma.salesTemplate.findFirst({ where: { id: d.templateId, isActive: true } });
    if (!template || template.channel !== d.channel) throw badRequest('Choose an active template for this channel.');
    subject = d.subject ?? template.subject;
    body = d.body ?? template.body;
    // Text messages must match an approved template exactly (Indian DLT rules); only placeholders are filled.
    if (d.channel === 'TEXT' && d.body && d.body !== template.body) throw badRequest('Text messages must use the template as approved. Ask a Sales Manager to add a new template for different wording.');
  } else if (d.channel === 'TEXT') throw badRequest('Text messages can be sent only from an approved template.');
  if (body.length < 5) throw badRequest('Write the message.');
  if (d.channel === 'EMAIL' && !subject) throw badRequest('Add an email subject.');
  checkTemplate({ channel: d.channel, subject, body });
  if ((d.aiDrafted || template?.aiDrafted) && !d.reviewed) throw badRequest('Read the AI-drafted message and tick "I have reviewed this message" before sending.');
  const leads = await prisma.lead.findMany({ where: { id: { in: d.leadIds }, ...scope(req) }, include: { course: { select: { name: true } } } });
  if (leads.length !== new Set(d.leadIds).size) throw notFound('Some leads were not found or are not assigned to you.');
  const addrs = leads.map((l) => addressFor(d.channel, l)).filter(Boolean) as string[];
  const opted = new Set((await prisma.salesOptOut.findMany({ where: { channel: d.channel, address: { in: addrs } }, select: { address: true } })).map((o) => o.address));
  const academy = (await getSettings()).academy.name;
  const caller = req.user!.name ?? 'Nexora Academy';
  const ready = channelReady(d.channel);
  const rows = leads.map((l) => {
    const to = addressFor(d.channel, l);
    const v = leadVars(l, caller, academy);
    const skip = !to ? (d.channel === 'EMAIL' ? 'No email address' : 'No phone number') : opted.has(to) ? 'On the opt-out list' : ['JUNK'].includes(l.status) ? 'Lead closed as junk' : !ready ? (d.channel === 'EMAIL' ? 'Email sending is not set up' : 'No SMS provider set up yet') : null;
    return { lead: l, to, subject: subject ? renderTemplate(subject, v) : null, body: renderTemplate(body, v), skip, optedOut: !!to && opted.has(to) };
  });
  return { rows, template, aiDrafted: d.aiDrafted || !!template?.aiDrafted };
}

r.post('/messages/preview', can('leads:update'), ah(async (req, res) => {
  const d = sendInput.parse({ ...req.body, reviewed: true });
  const p = await prepare(req, d);
  res.json({
    willSend: p.rows.filter((x) => !x.skip).length, skipped: p.rows.filter((x) => x.skip).map((x) => ({ leadId: x.lead.id, name: x.lead.name, reason: x.skip })),
    sample: p.rows[0] && { to: p.rows[0].to, subject: p.rows[0].subject, body: p.rows[0].body },
  });
}));

r.post('/messages', can('leads:update'), ah(async (req, res) => {
  const d = sendInput.parse(req.body);
  const p = await prepare(req, d);
  const batchId = d.leadIds.length > 1 ? `b_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}` : null;
  const created = await atomic(async (tx) => {
    const out = [];
    for (const x of p.rows) {
      out.push(await tx.salesMessage.create({
        data: {
          leadId: x.lead.id, channel: d.channel, templateId: p.template?.id ?? null, toAddress: x.to, subject: x.subject, body: x.body, aiDrafted: p.aiDrafted, batchId, sentById: req.user!.id,
          // Opted-out or unreachable: stored as not sent, so the record shows it was attempted and why it stopped.
          ...(x.skip && { status: x.optedOut ? 'OPTED_OUT' : 'SKIPPED', error: x.skip }),
        },
      }));
    }
    await audit(tx, req, 'SEND_MESSAGES', 'sales_message', batchId ?? out[0]?.id ?? null, null, { channel: d.channel, leads: p.rows.length, queued: out.filter((m) => m.status === 'QUEUED').length, templateId: p.template?.id ?? null, aiDrafted: p.aiDrafted, reviewed: d.reviewed });
    return out;
  });
  // One message is sent straight away; a bulk send goes out through the every-minute worker.
  if (created.length === 1 && created[0].status === 'QUEUED') { const m = await deliver(created[0]); if (m) created[0] = m; }
  const count = (s: string) => created.filter((m) => m.status === s).length;
  res.status(201).json({ batchId, total: created.length, sent: count('SENT'), queued: count('QUEUED'), skipped: count('SKIPPED') + count('OPTED_OUT'), failed: count('FAILED'), items: created.length === 1 ? created : undefined });
}));

r.get('/messages', can('leads:read'), ah(async (req, res) => {
  const q = z.object({ leadId: z.string().optional(), batchId: z.string().optional(), mine: z.enum(['true', 'false']).optional(), status: z.string().optional() }).parse(req.query);
  if (q.leadId) await getScopedLead(req, q.leadId);
  const where: Prisma.SalesMessageWhereInput = {
    ...(q.leadId && { leadId: q.leadId }), ...(q.batchId && { batchId: q.batchId }), ...(q.status && { status: q.status }),
    ...(!q.leadId && (q.mine === 'true' || !isManager(req)) && { sentById: req.user!.id }),
  };
  const items = await prisma.salesMessage.findMany({ where, orderBy: { createdAt: 'desc' }, take: 200, include: { lead: { select: { id: true, code: true, name: true } } } });
  const users = await prisma.user.findMany({ where: { id: { in: [...new Set(items.map((m) => m.sentById))] } }, select: { id: true, name: true } });
  res.json({ items: items.map((m) => ({ ...m, sentBy: users.find((u) => u.id === m.sentById)?.name ?? null })) });
}));

// ───────────── Opt-out list ─────────────

const optAddress = (channel: string, a: string) => (channel === 'EMAIL' ? normalizeEmail(a) : normalizePhone(a));

r.get('/opt-outs', can('leads:read'), ah(async (req, res) => {
  const q = String(req.query.q ?? '').trim().toLowerCase();
  res.json({ items: await prisma.salesOptOut.findMany({ where: q ? { address: { contains: q } } : {}, orderBy: { createdAt: 'desc' }, take: 300 }) });
}));
r.post('/opt-outs', can('leads:update'), ah(async (req, res) => {
  const d = z.object({ channel: z.enum(['EMAIL', 'TEXT']), address: z.string().trim().min(5).max(120), reason: z.string().trim().max(200).optional() }).parse(req.body);
  const address = optAddress(d.channel, d.address)!;
  if (d.channel === 'EMAIL' && !z.string().email().safeParse(address).success) throw badRequest('Enter a valid email address.');
  if (d.channel === 'TEXT' && address.replace(/\D/g, '').length < 10) throw badRequest('Enter a valid phone number.');
  const o = await prisma.salesOptOut.upsert({ where: { channel_address: { channel: d.channel, address } }, create: { channel: d.channel, address, reason: d.reason ?? null, createdById: req.user!.id }, update: {} });
  await audit(prisma, req, 'OPT_OUT', 'sales_opt_out', `${d.channel}:${address}`, null, { reason: d.reason ?? null });
  res.status(201).json(o);
}));
r.delete('/opt-outs', can(...MANAGE), ah(async (req, res) => {
  const d = z.object({ channel: z.enum(['EMAIL', 'TEXT']), address: z.string().trim().min(5).max(120), reason: z.string().trim().min(3, 'Say why (e.g. the person asked to receive messages again).') }).parse(req.body);
  const address = optAddress(d.channel, d.address)!;
  const before = await prisma.salesOptOut.findUnique({ where: { channel_address: { channel: d.channel, address } } });
  if (!before) throw notFound('Not on the opt-out list.');
  await prisma.salesOptOut.delete({ where: { channel_address: { channel: d.channel, address } } });
  await audit(prisma, req, 'OPT_IN', 'sales_opt_out', `${d.channel}:${address}`, before, { reason: d.reason });
  res.json({ ok: true });
}));

// ───────────── Sales report ─────────────

export async function salesReport(from: Date, to: Date) {
  const tz = (await getSettings()).academy.timeZone;
  const [callers, calls, followUps, converted, messages, created] = await Promise.all([
    prisma.user.findMany({ where: { isActive: true, roles: { some: { role: { key: { in: ['counselor', 'sales_manager'] } } } } }, select: { id: true, name: true } }),
    prisma.leadActivity.findMany({ where: { type: 'CALL', createdAt: { gte: from, lte: to } }, select: { userId: true, outcome: true, meta: true } }),
    prisma.followUp.findMany({ where: { status: 'PENDING', dueAt: { lte: to } }, select: { userId: true, dueAt: true } }),
    prisma.lead.findMany({ where: { student: { createdAt: { gte: from, lte: to } } }, select: { ownerId: true } }),
    prisma.salesMessage.findMany({ where: { createdAt: { gte: from, lte: to } }, select: { sentById: true, status: true, channel: true } }),
    prisma.lead.findMany({ where: { createdAt: { gte: from, lte: to } }, select: { ownerId: true } }),
  ]);
  const ids = new Set([...callers.map((c) => c.id), ...calls.map((c) => c.userId).filter(Boolean) as string[]]);
  const extra = await prisma.user.findMany({ where: { id: { in: [...ids].filter((i) => !callers.some((c) => c.id === i)) } }, select: { id: true, name: true } });
  const now = new Date();
  const rows = [...callers, ...extra].map((u) => {
    const mine = calls.filter((c) => c.userId === u.id);
    const connected = mine.filter((c) => isConnected(c.outcome)).length;
    return {
      Caller: u.name, 'New leads': created.filter((l) => l.ownerId === u.id).length, 'Calls made': mine.length, Connected: connected,
      'Connect %': mine.length ? Math.round((connected / mine.length) * 100) : 0, Interested: mine.filter((c) => c.outcome === 'INTERESTED').length,
      'Follow-ups due': followUps.filter((f) => f.userId === u.id).length, Overdue: followUps.filter((f) => f.userId === u.id && f.dueAt < now).length,
      Conversions: converted.filter((l) => l.ownerId === u.id).length, 'Messages sent': messages.filter((m) => m.sentById === u.id && m.status === 'SENT').length,
    };
  }).filter((r) => r['Calls made'] || r['Follow-ups due'] || r.Conversions || r['New leads'] || r['Messages sent']).sort((a, b) => b.Conversions - a.Conversions || b['Calls made'] - a['Calls made']);
  const objections = Object.entries(calls.reduce<Record<string, number>>((a, c) => { const o = (c.meta as any)?.objection; if (o) a[o] = (a[o] ?? 0) + 1; return a; }, {}))
    .map(([k, n]) => ({ objection: (OBJECTIONS as any)[k] ?? k, count: n })).sort((a, b) => b.count - a.count);
  const total = rows.reduce((a, r) => ({ calls: a.calls + r['Calls made'], connected: a.connected + r.Connected, conversions: a.conversions + r.Conversions, overdue: a.overdue + r.Overdue, due: a.due + r['Follow-ups due'] }), { calls: 0, connected: 0, conversions: 0, overdue: 0, due: 0 });
  // Plain-language summary written by a fixed rule from the numbers above (no AI, so every sentence can be checked).
  const period = `${ddmmyyyy(isoDate(toCalendarDate(from, tz)))} to ${ddmmyyyy(isoDate(toCalendarDate(to, tz)))}`;
  const summary: string[] = [];
  summary.push(`From ${period} the team made ${total.calls} call${total.calls === 1 ? '' : 's'}; ${total.connected} connected (${total.calls ? Math.round((total.connected / total.calls) * 100) : 0}%), and ${total.conversions} lead${total.conversions === 1 ? '' : 's'} became students.`);
  const top = rows.find((r) => r.Conversions > 0) ?? rows.find((r) => r['Calls made'] > 0);
  if (top) summary.push(`${top.Caller} led with ${top.Conversions} conversion${top.Conversions === 1 ? '' : 's'} from ${top['Calls made']} calls.`);
  const low = rows.filter((r) => r['Calls made'] >= 10 && r['Connect %'] < 30);
  if (low.length) summary.push(`Low connect rate (under 30%) for ${low.map((r) => r.Caller).join(', ')}: try other times of day.`);
  if (total.overdue) summary.push(`${total.overdue} follow-up${total.overdue === 1 ? ' is' : 's are'} overdue${rows.filter((r) => r.Overdue).length ? `, most with ${[...rows].sort((a, b) => b.Overdue - a.Overdue)[0].Caller}` : ''}; consider reassigning some leads.`);
  if (objections[0]) summary.push(`The most common objection was ${objections[0].objection.toLowerCase()} (${objections[0].count} call${objections[0].count === 1 ? '' : 's'}).`);
  return { period, rows, objections, summary, totals: total };
}

r.get('/report', can('leads:read_all'), ah(async (req, res) => {
  const tz = (await getSettings()).academy.timeZone;
  const today = toCalendarDate(new Date(), tz);
  const toC = (req.query.to && parseIsoDate(String(req.query.to))) || today;
  const fromC = (req.query.from && parseIsoDate(String(req.query.from))) || toCalendarDate(new Date(zonedTimeToUtc(toC, tz).getTime() - 6 * 864e5), tz);
  const from = zonedTimeToUtc(fromC, tz), to = endOfDayUtc(toC, tz);
  if (from > to) throw badRequest('The start date is after the end date.');
  const rep = await salesReport(from, to);
  const format = String(req.query.format ?? 'json');
  if (format === 'xlsx' || format === 'pdf') {
    await audit(prisma, req, 'REPORT_EXPORT', 'report', 'sales-callers', null, { from: isoDate(fromC), to: isoDate(toC), format });
    return sendTable(res, format, { filename: `sales-report-${isoDate(fromC)}`, title: 'Sales report by caller', subtitle: `${rep.period} · ${rep.summary[0] ?? ''}`, rows: rep.rows });
  }
  res.json({ from: isoDate(fromC), to: isoDate(toC), ...rep });
}));

export default r;
