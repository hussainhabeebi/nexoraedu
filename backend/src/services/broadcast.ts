/**
 * WhatsApp broadcasting engine.
 *
 *  - Audience builder: CRM leads, students (incl. fee-due segments) and uploaded/manual lists,
 *    de-duplicated by phone, with opted-out and invalid numbers removed.
 *  - Recipients are snapshotted at launch with their personalisation variables.
 *  - The every-minute Cron Trigger sends the next slice of each active broadcast through the connected Chatwoot
 *    WhatsApp inbox, at most `ratePerMinute` per run. Each recipient is claimed with a compare-and-set update,
 *    so overlapping runs never send the same message twice.
 *  - Chatwoot webhooks feed delivery / read receipts, replies and STOP/START opt-outs back in.
 */
import { z } from 'zod';
import type { Request } from 'express';
import type { Prisma, WaBroadcast, WaBroadcastRecipient } from '#prisma';
import { prisma } from '../lib/prisma';
import { atomic } from '../lib/db';
import { background } from '../lib/background';
import { getFile, isStoredName } from '../lib/files';
import { badRequest, HttpError } from '../lib/http';
import { hasPerm } from '../lib/permissions';
import { getSettings } from '../lib/settings';
import { money, normalizePhone, render } from '../lib/util';
import { config } from '../config';
import { replyToConversation, sendWhatsApp, type WaFile } from './chatwoot';

const LEAD_STATUSES = ['NEW', 'CONTACTED', 'INTERESTED', 'COUNSELLED', 'APPLICATION', 'ADMITTED', 'NOT_INTERESTED', 'LOST', 'JUNK'] as const;
const STUDENT_STATUSES = ['APPLIED', 'ADMITTED', 'ACTIVE', 'ON_HOLD', 'COMPLETED', 'WITHDRAWN', 'TERMINATED'] as const;

export const audienceSchema = z.object({
  leads: z
    .object({
      statuses: z.array(z.enum(LEAD_STATUSES)).default([]),
      sources: z.array(z.string()).default([]),
      courseIds: z.array(z.string()).default([]),
      ownerIds: z.array(z.string()).default([]),
      createdFrom: z.coerce.date().optional().nullable(),
      createdTo: z.coerce.date().optional().nullable(),
      ids: z.array(z.string()).default([]),
    })
    .optional()
    .nullable(),
  students: z
    .object({
      statuses: z.array(z.enum(STUDENT_STATUSES)).default([]),
      courseIds: z.array(z.string()).default([]),
      batchIds: z.array(z.string()).default([]),
      feeStatus: z.enum(['ANY', 'DUE', 'OVERDUE']).default('ANY'),
      ids: z.array(z.string()).default([]),
    })
    .optional()
    .nullable(),
  manual: z
    .array(z.object({ phone: z.string().max(30), name: z.string().max(120).optional().nullable(), vars: z.record(z.string(), z.string()).optional() }))
    .max(10_000)
    .optional()
    .nullable(),
});
export type Audience = z.infer<typeof audienceSchema>;

/** Variables staff can use in broadcast text and template parameters. */
export const BROADCAST_VARIABLES = [
  { key: 'name', label: 'Full name' },
  { key: 'firstName', label: 'First name' },
  { key: 'phone', label: 'Phone' },
  { key: 'code', label: 'Lead / student ID' },
  { key: 'course', label: 'Course' },
  { key: 'batch', label: 'Batch' },
  { key: 'owner', label: 'Counselor' },
  { key: 'dueAmount', label: 'Fee due (₹)' },
  { key: 'dueDate', label: 'Next due date' },
  { key: 'academy', label: 'Academy name' },
];

export interface ResolvedRecipient {
  phone: string;
  name: string;
  leadId?: string | null;
  studentId?: string | null;
  source: 'LEAD' | 'STUDENT' | 'MANUAL';
  vars: Record<string, string>;
}

const validPhone = (p: string) => {
  const d = p.replace(/\D/g, '');
  return d.length >= 10 && d.length <= 15;
};
const firstName = (n: string) => n.trim().split(/\s+/)[0] ?? n;

/** Resolve an audience into unique, sendable recipients — scoped to what the requesting user may see. */
export async function resolveAudience(aud: Audience, perms: string[], userId: string) {
  const s = await getSettings();
  const academy = String((s as any).academy?.name ?? 'Nexora Academy');
  const found: ResolvedRecipient[] = [];
  const breakdown = { leads: 0, students: 0, manual: 0, invalid: 0, duplicates: 0, optedOut: 0 };

  if (aud.students) {
    if (!hasPerm(perms, 'students:read')) throw new HttpError(403, 'You do not have permission to message students.', 'FORBIDDEN');
    const f = aud.students;
    const now = new Date();
    const where: Prisma.StudentWhereInput = {
      ...(f.ids.length && { id: { in: f.ids } }),
      status: f.statuses.length ? { in: f.statuses } : { in: ['ADMITTED', 'ACTIVE', 'ON_HOLD'] },
      ...(f.courseIds.length && { courseId: { in: f.courseIds } }),
      ...(f.batchIds.length && { batchId: { in: f.batchIds } }),
      ...(f.feeStatus !== 'ANY' && {
        feePlans: { some: { installments: { some: { status: { not: 'PAID' }, ...(f.feeStatus === 'OVERDUE' && { dueDate: { lt: now } }) } } } },
      }),
    };
    const sts = await prisma.student.findMany({
      where,
      take: 20_000,
      select: {
        id: true, fullName: true, phoneNormalized: true, studentCode: true,
        course: { select: { name: true } }, batch: { select: { name: true } },
        lead: { select: { id: true, owner: { select: { name: true } } } },
        feePlans: { select: { installments: { where: { status: { not: 'PAID' } }, select: { amount: true, paidAmount: true, dueDate: true }, orderBy: { dueDate: 'asc' } } } },
      },
    });
    for (const st of sts) {
      const inst = st.feePlans.flatMap((p) => p.installments);
      const due = inst.reduce((a, i) => a + Number(i.amount) - Number(i.paidAmount), 0);
      found.push({
        phone: st.phoneNormalized, name: st.fullName, studentId: st.id, leadId: st.lead?.id ?? null, source: 'STUDENT',
        vars: {
          name: st.fullName, firstName: firstName(st.fullName), phone: st.phoneNormalized, code: st.studentCode, course: st.course.name, batch: st.batch?.name ?? '',
          owner: st.lead?.owner?.name ?? '', dueAmount: money(due).toFixed(2), dueDate: inst[0] ? inst[0].dueDate.toLocaleDateString('en-IN') : '', academy,
        },
      });
      breakdown.students++;
    }
  }

  if (aud.leads) {
    if (!hasPerm(perms, 'leads:read')) throw new HttpError(403, 'You do not have permission to message leads.', 'FORBIDDEN');
    const f = aud.leads;
    const where: Prisma.LeadWhereInput = {
      ...(f.ids.length && { id: { in: f.ids } }),
      status: f.statuses.length ? { in: f.statuses } : { notIn: ['JUNK'] },
      ...(f.sources.length && { source: { in: f.sources } }),
      ...(f.courseIds.length && { courseId: { in: f.courseIds } }),
      ...(f.ownerIds.length && { ownerId: { in: f.ownerIds } }),
      ...((f.createdFrom || f.createdTo) && { createdAt: { ...(f.createdFrom && { gte: f.createdFrom }), ...(f.createdTo && { lte: f.createdTo }) } }),
      ...(!hasPerm(perms, 'leads:read_all') && { ownerId: userId }),
    };
    const leads = await prisma.lead.findMany({
      where,
      take: 20_000,
      orderBy: { createdAt: 'desc' },
      select: { id: true, code: true, name: true, phoneNormalized: true, course: { select: { name: true } }, owner: { select: { name: true } }, student: { select: { id: true } } },
    });
    for (const l of leads) {
      found.push({
        phone: l.phoneNormalized, name: l.name, leadId: l.id, studentId: l.student?.id ?? null, source: 'LEAD',
        vars: { name: l.name, firstName: firstName(l.name), phone: l.phoneNormalized, code: l.code, course: l.course?.name ?? '', batch: '', owner: l.owner?.name ?? '', dueAmount: '', dueDate: '', academy },
      });
      breakdown.leads++;
    }
  }

  if (aud.manual?.length) {
    for (const m of aud.manual) {
      const phone = normalizePhone(m.phone);
      const name = (m.name || '').trim() || phone;
      found.push({
        phone, name, source: 'MANUAL',
        vars: { name, firstName: firstName(name), phone, code: '', course: '', batch: '', owner: '', dueAmount: '', dueDate: '', academy, ...(m.vars ?? {}) },
      });
      breakdown.manual++;
    }
  }

  // De-duplicate (students win over leads, leads over manual rows; manual custom columns are merged in).
  const byPhone = new Map<string, ResolvedRecipient>();
  for (const r of found) {
    if (!validPhone(r.phone)) {
      breakdown.invalid++;
      continue;
    }
    const prev = byPhone.get(r.phone);
    if (prev) {
      breakdown.duplicates++;
      if (r.source === 'MANUAL') prev.vars = { ...r.vars, ...Object.fromEntries(Object.entries(prev.vars).filter(([, v]) => v !== '')) };
      prev.leadId ??= r.leadId;
      prev.studentId ??= r.studentId;
      continue;
    }
    byPhone.set(r.phone, { ...r, vars: { ...r.vars } });
  }
  const phones = [...byPhone.keys()];
  const opted = phones.length ? await prisma.waOptOut.findMany({ where: { phone: { in: phones } }, select: { phone: true } }) : [];
  for (const o of opted) byPhone.delete(o.phone);
  breakdown.optedOut = opted.length;
  return { recipients: [...byPhone.values()], breakdown };
}

/** Render the message body / template params for one recipient. */
export function renderFor(b: Pick<WaBroadcast, 'content' | 'messageType' | 'templateParams'>, vars: Record<string, unknown>) {
  const params = ((b.templateParams as string[] | null) ?? []).map((p) => render(p, vars));
  // Template bodies use numeric {{1}} placeholders: fill those from the params first, because render()
  // would otherwise treat "1" as an (empty) variable name. Params are already rendered, so no double pass.
  const content =
    b.messageType === 'TEMPLATE'
      ? b.content.replace(/\{\{\s*(\d+)\s*\}\}/g, (_, n) => params[Number(n) - 1] ?? '')
      : render(b.content, vars);
  return { content, params };
}

export async function broadcastStats(ids: string[]) {
  if (!ids.length) return {} as Record<string, ReturnType<typeof emptyStats>>;
  const [rows, replied] = await Promise.all([
    prisma.waBroadcastRecipient.groupBy({ by: ['broadcastId', 'status'], where: { broadcastId: { in: ids } }, _count: { _all: true } }),
    prisma.waBroadcastRecipient.groupBy({ by: ['broadcastId'], where: { broadcastId: { in: ids }, repliedAt: { not: null } }, _count: { _all: true } }),
  ]);
  const out: Record<string, ReturnType<typeof emptyStats>> = {};
  for (const id of ids) out[id] = emptyStats();
  for (const r of rows) {
    const s = out[r.broadcastId];
    const n = r._count._all;
    s.total += n;
    const st = r.status as keyof typeof s;
    if (st in s) (s as any)[st] += n;
  }
  for (const r of replied) out[r.broadcastId].replied = r._count._all;
  for (const s of Object.values(out)) {
    // Funnel counts are cumulative: a READ message was also sent and delivered.
    s.delivered = s.DELIVERED + s.READ;
    s.read = s.READ;
    s.sent = s.SENT + s.delivered;
    s.failed = s.FAILED;
    s.skipped = s.SKIPPED;
    s.pending = s.QUEUED + s.SENDING;
  }
  return out;
}
function emptyStats() {
  return { total: 0, QUEUED: 0, SENDING: 0, SENT: 0, DELIVERED: 0, READ: 0, FAILED: 0, SKIPPED: 0, sent: 0, delivered: 0, read: 0, replied: 0, failed: 0, skipped: 0, pending: 0 };
}

/** Snapshot the audience into recipient rows and queue (or schedule) the broadcast. */
export async function launchBroadcast(req: Request, b: WaBroadcast, scheduledAt?: Date | null) {
  if (b.status !== 'DRAFT') throw badRequest('Only draft broadcasts can be launched.');
  if (b.messageType === 'TEMPLATE' && !b.templateName) throw badRequest('Choose an approved WhatsApp template.');
  if (!b.content.trim()) throw badRequest('The message is empty.');
  if (scheduledAt && scheduledAt.getTime() < Date.now() - 60_000) throw badRequest('The scheduled time is in the past.');
  const { recipients, breakdown } = await resolveAudience(audienceSchema.parse(b.audience), req.user!.perms, req.user!.id);
  if (!recipients.length) throw badRequest('This audience has no reachable recipients.');
  const now = new Date();
  const sendNow = !scheduledAt || scheduledAt <= now;
  // Recipients are written in chunks while the broadcast is still a DRAFT (one D1 batch per chunk keeps every
  // batch small), then ONE compare-and-set flips it to SENDING / SCHEDULED. A launch that fails half-way leaves a
  // draft whose partial list is replaced by the next launch; (broadcastId, phone) is unique, so a concurrent
  // second launch fails instead of doubling the list.
  await prisma.waBroadcastRecipient.deleteMany({ where: { broadcastId: b.id } });
  for (let i = 0; i < recipients.length; i += LAUNCH_CHUNK) {
    await atomic(async (tx) => {
      await tx.waBroadcastRecipient.createMany({
        data: recipients.slice(i, i + LAUNCH_CHUNK).map((r) => ({ broadcastId: b.id, phone: r.phone, name: r.name, leadId: r.leadId ?? null, studentId: r.studentId ?? null, vars: r.vars })),
      });
    });
  }
  const cur = await prisma.waBroadcast.updateMany({
    where: { id: b.id, status: 'DRAFT' },
    data: sendNow ? { status: 'SENDING', scheduledAt: null, startedAt: now, pausedReason: null } : { status: 'SCHEDULED', scheduledAt, pausedReason: null },
  });
  if (!cur.count) throw badRequest('This broadcast was already launched.');
  if (sendNow && config.appEnv !== 'test') background(() => runBroadcastWorker());
  return { recipients: recipients.length, breakdown, status: sendNow ? 'SENDING' : 'SCHEDULED', hourlyLimit: HOURLY_LIMIT };
}

const LAUNCH_CHUNK = 250;

// ───────────────────────────── Worker ─────────────────────────────

const MIME: Record<string, string> = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', pdf: 'application/pdf', mp4: 'video/mp4' };
const mimeOf = (name: string) => MIME[name.split('.').pop()?.toLowerCase() ?? ''] ?? 'application/octet-stream';

/** Public URL of media uploaded through /whatsapp/broadcasts/media (WhatsApp downloads template headers from it). */
export const mediaPublicUrl = (name: string) => `${config.apiBaseUrl.replace(/\/$/, '')}/api/v1/public/wa-media/${name}`;
const OWN_MEDIA = /\/api\/v1\/(?:public\/wa-media|files)\/([\w.-]+)$/;

/** Load broadcast media as an attachment (free-text broadcasts). Our own uploads are read from R2. */
export async function loadMedia(url: string): Promise<WaFile> {
  const own = url.match(OWN_MEDIA);
  if (own && url.startsWith(config.apiBaseUrl) && isStoredName(own[1])) {
    const obj = await getFile(own[1]);
    if (!obj) throw new Error('The uploaded media no longer exists');
    return { buffer: Buffer.from(await new Response(obj.body).arrayBuffer()), mimetype: obj.httpMetadata?.contentType || mimeOf(own[1]), originalname: own[1] };
  }
  const res = await fetch(url, { signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new Error(`Could not download media (${res.status})`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > 16 * 1024 * 1024) throw new Error('Media is larger than 16 MB');
  const name = decodeURIComponent(new URL(url).pathname.split('/').pop() || 'media');
  return { buffer: buf, mimetype: res.headers.get('content-type')?.split(';')[0] || mimeOf(name), originalname: name };
}

/**
 * Per Cron run: at most this many messages in total, and the run stops starting new sends after RUN_BUDGET_MS.
 * Every message costs a handful of D1 queries and Chatwoot requests, so this keeps one run well inside the
 * Workers per-invocation limits. Broadcasts faster than MAX_PER_RUN / minute are sent at MAX_PER_RUN / minute.
 */
const MAX_PER_RUN = 100;

/**
 * Hourly cap across ALL broadcasts: at most HOURLY_LIMIT messages in any rolling 60 minutes. Recipients over the
 * cap stay QUEUED and are sent automatically by later Cron runs as the window frees up (no staff action needed).
 */
export const HOURLY_LIMIT = 250;
const HOUR = 60 * 60_000;

/** How much of the hourly cap is used, and when the next message may go out if it is full. */
export async function hourlyQuota(limit = HOURLY_LIMIT, now = Date.now()) {
  const since = new Date(now - HOUR);
  // Sent in the window, plus messages being sent right now (claimed, not yet confirmed).
  const [sent, sending] = await Promise.all([
    prisma.waBroadcastRecipient.count({ where: { sentAt: { gte: since } } }),
    prisma.waBroadcastRecipient.count({ where: { status: 'SENDING' } }),
  ]);
  const used = sent + sending;
  let nextSlotAt: Date | null = null;
  if (used >= limit) {
    // The window frees one slot each time its oldest send turns an hour old.
    const k = Math.max(0, Math.min(sent - 1, used - limit));
    const at = await prisma.waBroadcastRecipient.findMany({ where: { sentAt: { gte: since } }, orderBy: { sentAt: 'asc' }, skip: k, take: 1, select: { sentAt: true } });
    nextSlotAt = at[0]?.sentAt ? new Date(at[0].sentAt.getTime() + HOUR) : new Date(now + 60_000);
  }
  return { limit, used, remaining: Math.max(0, limit - used), nextSlotAt };
}
const RUN_BUDGET_MS = 45_000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * One worker pass (every-minute Cron Trigger, and right after a launch): promote due scheduled broadcasts, then
 * send the next slice of each active broadcast, up to its messages-per-minute limit and the shared hourly cap.
 * Safe to run concurrently.
 */
export async function runBroadcastWorker(opts: { limit?: number; pace?: boolean; hourlyLimit?: number } = {}) {
  const started = Date.now();
  const totals = { sent: 0, failed: 0 };
  const now = new Date();
  await prisma.waBroadcast.updateMany({ where: { status: 'SCHEDULED', scheduledAt: { lte: now } }, data: { status: 'SENDING', startedAt: now } });
  // Rows stuck in SENDING (run cut off mid-send) are marked failed rather than resent blindly.
  await prisma.waBroadcastRecipient.updateMany({
    where: { status: 'SENDING', updatedAt: { lt: new Date(Date.now() - 10 * 60_000) } },
    data: { status: 'FAILED', error: 'Interrupted while sending — use "Retry failed" to resend.' },
  });
  const active = await prisma.waBroadcast.findMany({ where: { status: 'SENDING' }, orderBy: { startedAt: 'asc' } });
  const pace = opts.pace ?? config.appEnv !== 'test';
  if (!active.length) return totals;
  // Never more than the hourly cap allows; the rest waits in the queue for the next runs.
  const quota = await hourlyQuota(opts.hourlyLimit);
  let budget = Math.min(opts.limit ?? MAX_PER_RUN, quota.remaining);
  for (const b of active) {
    if (budget <= 0 || Date.now() - started > RUN_BUDGET_MS) break;
    const r = await processSlice(b, Math.min(budget, opts.limit ?? b.ratePerMinute), pace ? started : null);
    totals.sent += r.sent;
    totals.failed += r.failed;
    budget -= r.sent + r.failed;
  }
  return totals;
}

/** Claims the next queued recipient of a broadcast (compare-and-set QUEUED → SENDING), or null when none is left. */
async function claimNext(broadcastId: string): Promise<WaBroadcastRecipient | null> {
  for (let tries = 0; tries < 5; tries++) {
    const next = await prisma.waBroadcastRecipient.findFirst({ where: { broadcastId, status: 'QUEUED' }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
    if (!next) return null;
    const won = await prisma.waBroadcastRecipient.updateMany({ where: { id: next.id, status: 'QUEUED' }, data: { status: 'SENDING', attempts: { increment: 1 } } });
    if (won.count) return { ...next, status: 'SENDING', attempts: next.attempts + 1 };
  }
  return null;
}

async function processSlice(b: WaBroadcast, limit: number, pacedFrom: number | null) {
  const out = { sent: 0, failed: 0 };
  // Spread the slice over the run instead of sending it in one burst (protects the number's quality rating).
  const gap = pacedFrom ? Math.min(Math.floor(60_000 / Math.max(1, b.ratePerMinute)), Math.floor(RUN_BUDGET_MS / Math.max(1, limit))) : 0;
  let files: WaFile[] | undefined;
  if (b.messageType === 'TEXT' && b.mediaUrl) {
    try {
      files = [await loadMedia(b.mediaUrl)];
    } catch (e: any) {
      await prisma.waBroadcast.updateMany({ where: { id: b.id, status: 'SENDING' }, data: { status: 'PAUSED', pausedReason: `Media could not be loaded: ${e.message}` } });
      return out;
    }
  }
  for (let i = 0; i < limit; i++) {
    if (pacedFrom && Date.now() - pacedFrom > RUN_BUDGET_MS) break;
    if (i > 0 && i % 10 === 0) {
      const cur = await prisma.waBroadcast.findUnique({ where: { id: b.id }, select: { status: true } });
      if (cur?.status !== 'SENDING') return out;
    }
    const rcp = await claimNext(b.id);
    if (!rcp) break;
    if (await prisma.waOptOut.findUnique({ where: { phone: rcp.phone } })) {
      await prisma.waBroadcastRecipient.update({ where: { id: rcp.id }, data: { status: 'SKIPPED', error: 'Opted out' } });
      continue;
    }
    const { content, params } = renderFor(b, rcp.vars as Record<string, unknown>);
    try {
      const lead = rcp.leadId ? await prisma.lead.findUnique({ where: { id: rcp.leadId }, select: { chatwootConversationId: true } }) : null;
      const res = await sendWhatsApp({
        phone: rcp.phone,
        name: rcp.name,
        content,
        conversationId: lead?.chatwootConversationId ?? null,
        template: b.messageType === 'TEMPLATE' && b.templateName ? { name: b.templateName, language: b.templateLanguage || 'en', category: b.templateCategory || 'MARKETING', params, media: b.mediaUrl ? { type: b.mediaType || 'IMAGE', url: b.mediaUrl } : null } : undefined,
        files,
      });
      const at = new Date();
      await atomic(async (tx) => {
        await tx.waBroadcastRecipient.update({ where: { id: rcp.id }, data: { status: 'SENT', sentAt: at, error: null, conversationId: res.conversationId, messageId: res.messageId } });
        if (rcp.leadId) {
          await tx.leadActivity.create({ data: { leadId: rcp.leadId, type: 'WHATSAPP', direction: 'OUTBOUND', content, userId: b.createdById, meta: { conversationId: res.conversationId, broadcastId: b.id, broadcast: b.name } } });
          await tx.lead.update({ where: { id: rcp.leadId }, data: { chatwootConversationId: res.conversationId, lastActivityAt: at, ...(res.contactId && { chatwootContactId: res.contactId }) } });
        }
        if (rcp.studentId) await tx.studentHistory.create({ data: { studentId: rcp.studentId, type: 'COMMUNICATION', message: `WhatsApp broadcast "${b.name}": ${content.slice(0, 120)}`, userId: b.createdById } });
      });
      out.sent++;
    } catch (e: any) {
      if (e?.code === 'INTEGRATION_DISABLED' || e?.code === 'CHATWOOT_UNREACHABLE') {
        // Gateway-level problem: put the message back in the queue and pause so staff can fix it and resume.
        await prisma.waBroadcastRecipient.updateMany({ where: { id: rcp.id, status: 'SENDING' }, data: { status: 'QUEUED' } });
        await prisma.waBroadcast.updateMany({ where: { id: b.id, status: 'SENDING' }, data: { status: 'PAUSED', pausedReason: String(e.message) } });
        return out;
      }
      await prisma.waBroadcastRecipient.updateMany({ where: { id: rcp.id, status: 'SENDING' }, data: { status: 'FAILED', error: String(e?.message || e).slice(0, 500) } });
      out.failed++;
    }
    if (gap && i < limit - 1) await sleep(gap);
  }
  const left = await prisma.waBroadcastRecipient.count({ where: { broadcastId: b.id, status: { in: ['QUEUED', 'SENDING'] } } });
  if (!left) await prisma.waBroadcast.updateMany({ where: { id: b.id, status: 'SENDING' }, data: { status: 'COMPLETED', completedAt: new Date() } });
  return out;
}

// ───────────────────────────── Webhook hooks ─────────────────────────────

const RANK: Record<string, number> = { QUEUED: 0, SENDING: 1, SENT: 2, DELIVERED: 3, READ: 4 };

/** Delivery / read receipts from Chatwoot (message_updated). Never moves a status backwards. */
export async function onMessageStatus(messageId: number, status: string, error?: string | null) {
  const r = await prisma.waBroadcastRecipient.findFirst({ where: { messageId } });
  if (!r) return;
  const st = status.toUpperCase();
  const now = new Date();
  if (st === 'FAILED') {
    if ((RANK[r.status] ?? 0) < RANK.DELIVERED) await prisma.waBroadcastRecipient.update({ where: { id: r.id }, data: { status: 'FAILED', error: error || 'WhatsApp could not deliver this message' } });
    return;
  }
  if (!(st in RANK) || RANK[st] <= (RANK[r.status] ?? -1)) return;
  await prisma.waBroadcastRecipient.update({
    where: { id: r.id },
    data: { status: st, ...(st === 'DELIVERED' && { deliveredAt: now }), ...(st === 'READ' && { readAt: now, deliveredAt: r.deliveredAt ?? now }) },
  });
}

const STOP_WORDS = /^\s*(stop|stop all|unsubscribe|opt[\s-]?out)\s*[.!]*\s*$/i;
const START_WORDS = /^\s*(start|subscribe|opt[\s-]?in)\s*[.!]*\s*$/i;
export const OPT_OUT_REPLY = 'You have been unsubscribed from our WhatsApp updates. Reply START at any time to subscribe again.';
export const OPT_IN_REPLY = 'Welcome back! You will receive our WhatsApp updates again.';

/**
 * Inbound message: attribute replies to the latest broadcast and honour STOP / START keywords.
 * `keyword: true` tells the caller the message was a subscription keyword that Nexora already answered (the AI
 * chatbot then stays quiet).
 */
export async function onInboundMessage(phone: string, content: string, conversationId?: number | null, name?: string | null): Promise<{ keyword?: boolean; optedOut?: boolean; optedIn?: boolean }> {
  const since = new Date(Date.now() - 7 * 864e5);
  const last = await prisma.waBroadcastRecipient.findFirst({ where: { phone, sentAt: { gte: since }, repliedAt: null }, orderBy: { sentAt: 'desc' } });
  if (last) await prisma.waBroadcastRecipient.updateMany({ where: { id: last.id, repliedAt: null }, data: { repliedAt: new Date() } });

  if (STOP_WORDS.test(content)) {
    if (!(await prisma.waOptOut.findUnique({ where: { phone } })))
      await prisma.waOptOut.create({ data: { phone, name: name ?? null, source: 'KEYWORD', reason: `Replied "${content.trim().slice(0, 40)}"` } }).catch(() => undefined);
    if (conversationId) await replyToConversation(conversationId, OPT_OUT_REPLY).catch(() => undefined);
    return { keyword: true, optedOut: true };
  }
  if (START_WORDS.test(content)) {
    const del = await prisma.waOptOut.deleteMany({ where: { phone } });
    if (del.count && conversationId) await replyToConversation(conversationId, OPT_IN_REPLY).catch(() => undefined);
    return { keyword: true, optedIn: del.count > 0 };
  }
  return {};
}

/**
 * Outgoing message seen on the Chatwoot webhook: was it sent by Nexora's broadcast engine (or an opt-out reply)?
 * Those must not count as a staff reply (which would hand the conversation over from the AI chatbot).
 * Matches by message id, or — because the webhook can arrive before the send call returns — by a recipient of
 * this phone that is being sent right now.
 */
export async function isNexoraOutgoing(messageId: number, content: string, phone: string | null): Promise<string | null> {
  if (content === OPT_OUT_REPLY || content === OPT_IN_REPLY) return 'system';
  if (Number.isFinite(messageId) && (await prisma.waBroadcastRecipient.findFirst({ where: { messageId }, select: { id: true } }))) return 'broadcast';
  if (phone) {
    const recent = new Date(Date.now() - 2 * 60_000);
    const r = await prisma.waBroadcastRecipient.findFirst({ where: { phone, OR: [{ status: 'SENDING' }, { sentAt: { gte: recent } }] }, select: { id: true } });
    if (r) return 'broadcast';
  }
  return null;
}
