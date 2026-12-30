/**
 * WhatsApp broadcasting engine.
 *
 *  - Audience builder: CRM leads, students (incl. fee-due segments) and uploaded/manual lists,
 *    de-duplicated by phone, with opted-out and invalid numbers removed.
 *  - Recipients are snapshotted at launch with their personalisation variables.
 *  - The every-minute Cron Trigger sends the next slice of each active broadcast DIRECTLY through the Meta Graph
 *    API (services/metaWhatsApp.ts), at most `ratePerMinute` per run. Each recipient is claimed with a
 *    compare-and-set update, so overlapping runs never send the same message twice. The channel is fixed at launch:
 *    broadcasts launched before Meta was connected go through the Chatwoot inbox.
 *  - Meta (or Chatwoot) webhooks feed delivery / read receipts, replies and STOP/START opt-outs back in.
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
import { money, normalizePhone } from '../lib/util';
import { config } from '../config';
import { addPrivateNote, replyToConversation, sendWhatsApp, type WaFile } from './chatwoot';
import { classifyMeta, DEFAULT_HOURLY_LIMIT, explainMeta, getMetaConfig, MetaError, metaReady, sendMeta, uploadMetaMedia, type MetaButton, type MetaConfig, type MetaMedia } from './metaWhatsApp';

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

/** {{variable}} or {{variable|text used when it is empty}}. */
export const fill = (tpl: string, vars: Record<string, unknown>) =>
  tpl.replace(/\{\{\s*(\w+)\s*(?:\|([^{}]*))?\}\}/g, (_, k, fallback) => {
    const v = Object.hasOwn(vars, k) ? vars[k] : null;
    return v == null || String(v).trim() === '' ? String(fallback ?? '').trim() : String(v);
  });

type Message = Pick<WaBroadcast, 'content' | 'messageType' | 'templateParams'> & Partial<Pick<WaBroadcast, 'headerParam' | 'buttonParams'>>;

/** Render the message body / template params for one recipient. */
export function renderFor(b: Message, vars: Record<string, unknown>) {
  const params = ((b.templateParams as string[] | null) ?? []).map((p) => fill(p, vars));
  // Template bodies use numeric {{1}} placeholders, filled from the (already rendered) params only.
  const content = b.messageType === 'TEMPLATE' ? b.content.replace(/\{\{\s*(\d+)\s*\}\}/g, (_, n) => params[Number(n) - 1] ?? '') : fill(b.content, vars);
  const header = b.headerParam ? fill(b.headerParam, vars) : null;
  const buttons = Object.fromEntries(Object.entries((b.buttonParams as Record<string, string> | null) ?? {}).map(([i, v]) => [i, fill(v, vars)]));
  return { content, params, header, buttons };
}

/** Buttons that need a value per message: links ending in a variable, and coupon codes. */
export const dynamicButtons = (buttons: unknown) =>
  ((buttons as MetaButton[] | null) ?? [])
    .map((x, index) => ({ index, text: x.text ?? '', type: x.type === 'COPY_CODE' ? ('COPY_CODE' as const) : ('URL' as const), dynamic: x.type === 'COPY_CODE' || (x.type === 'URL' && /\{\{/.test(x.url ?? '')) }))
    .filter((x) => x.dynamic);

/** The template variable that is empty for this recipient (WhatsApp rejects such messages), or null. */
export function emptyVariable(m: Pick<ReturnType<typeof renderFor>, 'params' | 'header'>, needsHeader = false): string | null {
  const i = m.params.findIndex((p) => !p.trim());
  return i >= 0 ? `{{${i + 1}}}` : needsHeader && !m.header?.trim() ? 'the header variable' : null;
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
  const meta = await getMetaConfig();
  const provider = metaReady(meta) ? 'META' : 'CHATWOOT';
  if (provider === 'META') await checkMetaBroadcast(b);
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
    data: { provider, metaMediaId: null, metaMediaAt: null, pausedReason: null, ...(sendNow ? { status: 'SENDING' as const, scheduledAt: null, startedAt: now } : { status: 'SCHEDULED' as const, scheduledAt }) },
  });
  if (!cur.count) throw badRequest('This broadcast was already launched.');
  if (sendNow && config.appEnv !== 'test') background(() => runBroadcastWorker());
  return { recipients: recipients.length, breakdown, status: sendNow ? 'SENDING' : 'SCHEDULED', provider, hourlyLimit: await hourlyLimit(meta) };
}

const MEDIA_HEADERS = ['IMAGE', 'VIDEO', 'DOCUMENT'];

/** Finds, before anyone is messaged, what Meta would reject for every recipient. */
export async function checkMetaBroadcast(b: WaBroadcast) {
  if (b.mediaType === 'IMAGE' && /\.(webp|gif)$/i.test(b.mediaUrl ?? '')) throw badRequest('WhatsApp needs a JPG or PNG image.');
  if (b.messageType !== 'TEMPLATE') {
    if (b.mediaUrl && b.content.length > 1024) throw badRequest('A message with an attachment can have at most 1,024 characters.');
    return null;
  }
  const t = await prisma.waTemplate.findUnique({ where: { name_language: { name: b.templateName!, language: b.templateLanguage || 'en' } } });
  if (!t) throw badRequest(`Template "${b.templateName}" (${b.templateLanguage || 'en'}) is not in My templates. Sync templates from WhatsApp first.`);
  if (!t.isActive) throw badRequest(`Template "${t.name}" cannot be used for broadcasts.`);
  const params = (b.templateParams as string[] | null) ?? [];
  if (params.length !== t.paramCount || params.some((p) => !p.trim())) throw badRequest(`Template "${t.name}" needs ${t.paramCount} variable(s). Fill each one.`);
  if (t.headerType === 'TEXT' && /\{\{/.test(t.header ?? '') && !b.headerParam?.trim()) throw badRequest('Fill the variable in the template header.');
  for (const x of dynamicButtons(t.buttons)) if (!(b.buttonParams as any)?.[x.index]?.trim()) throw badRequest(`Fill the value for the button "${x.text || 'Copy code'}".`);
  return t;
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
export const HOURLY_LIMIT = DEFAULT_HOURLY_LIMIT;
/** The cap in force: Settings → WhatsApp once Meta is connected (default 250), otherwise 250. */
export const hourlyLimit = async (meta?: MetaConfig) => {
  const c = meta ?? (await getMetaConfig());
  return metaReady(c) ? c.hourlyLimit : HOURLY_LIMIT;
};
const HOUR = 60 * 60_000;

/** How much of the hourly cap is used, and when the next message may go out if it is full. */
export async function hourlyQuota(max?: number, now = Date.now()) {
  const limit = max ?? (await hourlyLimit());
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
  // Campaigns share the run and are sent side by side, so a slow one never holds up the others.
  const slices: Promise<{ sent: number; failed: number }>[] = [];
  active.forEach((b, i) => {
    const share = Math.min(Math.ceil(budget / (active.length - i)), opts.limit ?? b.ratePerMinute);
    if (share <= 0) return;
    budget -= share;
    slices.push(processSlice(b, share, pace ? started : null));
  });
  for (const r of await Promise.allSettled(slices)) {
    if (r.status === 'rejected') console.error('[broadcast]', r.reason);
    else {
      totals.sent += r.value.sent;
      totals.failed += r.value.failed;
    }
  }
  return totals;
}

/** Claims the next queued recipient (compare-and-set QUEUED → SENDING); null when none is due or the broadcast was paused. */
async function claimNext(broadcastId: string): Promise<WaBroadcastRecipient | null> {
  for (let tries = 0; tries < 5; tries++) {
    const next = await prisma.waBroadcastRecipient.findFirst({ where: { broadcastId, status: 'QUEUED', broadcast: { status: 'SENDING' }, OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: new Date() } }] }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
    if (!next) return null;
    const won = await prisma.waBroadcastRecipient.updateMany({ where: { id: next.id, status: 'QUEUED' }, data: { status: 'SENDING', attempts: { increment: 1 } } });
    if (won.count) return { ...next, status: 'SENDING', attempts: next.attempts + 1 };
  }
  return null;
}

const pauseBroadcast = (id: string, reason: string) => prisma.waBroadcast.updateMany({ where: { id, status: 'SENDING' }, data: { status: 'PAUSED', pausedReason: reason.slice(0, 500) } });

type Sent = { conversationId?: number | null; contactId?: number | null; messageId?: number | null; wamid?: string };
type Rendered = ReturnType<typeof renderFor>;
type Sender = (r: { id: string; phone: string; name: string; leadId: string | null; attempts: number }, m: Rendered) => Promise<Sent>;

/** Header media is uploaded to Meta once per campaign and reused (ids live 30 days; renewed after 25). */
async function metaMedia(c: MetaConfig, b: WaBroadcast): Promise<MetaMedia | null> {
  if (!b.mediaUrl) return null;
  const type = (b.mediaType || 'IMAGE') as MetaMedia['type'];
  const filename = decodeURIComponent(new URL(b.mediaUrl).pathname.split('/').pop() || '');
  const doc = OWN_MEDIA.test(b.mediaUrl) ? `${b.name.replace(/[^\p{L}\p{N} _-]/gu, '').trim() || 'document'}.pdf` : filename;
  if (b.metaMediaId && b.metaMediaAt && Date.now() - b.metaMediaAt.getTime() < 25 * 864e5) return { type, id: b.metaMediaId, filename: doc };
  const id = await uploadMetaMedia(c, type, await loadMedia(b.mediaUrl));
  await prisma.waBroadcast.update({ where: { id: b.id }, data: { metaMediaId: id, metaMediaAt: new Date() } });
  return { type, id, filename: doc };
}

/** Everything needed to send a broadcast, prepared once per run (or test). Throws when nothing could be sent. */
export async function prepareSender(b: WaBroadcast, provider = b.provider): Promise<{ send: Sender; needsHeader: boolean }> {
  if (provider === 'META') {
    const c = await getMetaConfig();
    if (!metaReady(c)) throw new Error('Direct sending through Meta is switched off or not fully set up');
    const t = b.messageType === 'TEMPLATE' ? await prisma.waTemplate.findUnique({ where: { name_language: { name: b.templateName!, language: b.templateLanguage || 'en' } } }) : null;
    const media = await metaMedia(c, b);
    const needsHeader = t?.headerType === 'TEXT' && /\{\{/.test(t.header ?? '');
    const dyn = dynamicButtons(t?.buttons);
    return {
      needsHeader,
      send: async (r, m) => ({
        wamid: await sendMeta(c, {
          phone: r.phone,
          ref: r.id && `${r.id}:${r.attempts}`,
          ...(b.messageType === 'TEMPLATE'
            ? { template: { name: b.templateName!, language: b.templateLanguage || 'en', params: m.params, paramNames: t?.paramNames as any, headerParam: needsHeader ? m.header : null, media: !t || MEDIA_HEADERS.includes(t.headerType) ? media : null, buttons: dyn.map((x) => ({ index: x.index, type: x.type, value: m.buttons[x.index] ?? '' })) } }
            : { text: m.content, media }),
        }),
      }),
    };
  }
  const files = b.messageType === 'TEXT' && b.mediaUrl ? [await loadMedia(b.mediaUrl)] : undefined;
  return {
    needsHeader: false,
    send: async (r, m) => {
      const lead = r.leadId ? await prisma.lead.findUnique({ where: { id: r.leadId }, select: { chatwootConversationId: true } }) : null;
      return sendWhatsApp({
        phone: r.phone,
        name: r.name,
        content: m.content,
        conversationId: lead?.chatwootConversationId ?? null,
        template: b.messageType === 'TEMPLATE' && b.templateName ? { name: b.templateName, language: b.templateLanguage || 'en', category: b.templateCategory || 'MARKETING', params: m.params, media: b.mediaUrl ? { type: b.mediaType || 'IMAGE', url: b.mediaUrl } : null } : undefined,
        files,
      });
    },
  };
}

/** Automatic retries of one recipient after temporary Meta errors (2, 4 and 6 minutes later). */
const MAX_RETRIES = 3;
/** This many failures in a row with nothing sent means something is wrong with the campaign, not the contacts. */
const FAILURES_IN_A_ROW = 10;

async function processSlice(b: WaBroadcast, limit: number, pacedFrom: number | null) {
  const out = { sent: 0, failed: 0 };
  // Spread the slice over the run instead of sending it in one burst (protects the number's quality rating).
  const gap = pacedFrom ? Math.min(Math.floor(60_000 / Math.max(1, b.ratePerMinute)), Math.floor(RUN_BUDGET_MS / Math.max(1, limit))) : 0;
  const meta = b.provider === 'META';
  let sender: Awaited<ReturnType<typeof prepareSender>>;
  try {
    sender = await prepareSender(b);
  } catch (e: any) {
    // A passing problem at Meta (busy, no answer): try again next minute instead of stopping the campaign.
    if (!(e instanceof MetaError && ['THROTTLE', 'TRANSIENT', 'UNKNOWN'].includes(e.kind))) await pauseBroadcast(b.id, b.mediaUrl && !(e instanceof MetaError) ? `Media could not be loaded: ${e.message}` : e.message);
    return out;
  }
  let streak = 0;
  for (let i = 0; i < limit; i++) {
    if (pacedFrom && Date.now() - pacedFrom > RUN_BUDGET_MS) break;
    const rcp = await claimNext(b.id);
    if (!rcp) break;
    const fail = async (error: string, errorCode: number | null = null) => {
      await prisma.waBroadcastRecipient.updateMany({ where: { id: rcp.id, status: 'SENDING' }, data: { status: 'FAILED', error: error.slice(0, 500), errorCode } });
      out.failed++;
    };
    const requeue = (data: Prisma.WaBroadcastRecipientUpdateManyMutationInput = {}) => prisma.waBroadcastRecipient.updateMany({ where: { id: rcp.id, status: 'SENDING' }, data: { status: 'QUEUED', ...data } });
    if (await prisma.waOptOut.findUnique({ where: { phone: rcp.phone } })) {
      await prisma.waBroadcastRecipient.update({ where: { id: rcp.id }, data: { status: 'SKIPPED', error: 'Opted out' } });
      continue;
    }
    const msg = renderFor(b, rcp.vars as Record<string, unknown>);
    const empty = meta && b.messageType === 'TEMPLATE' ? emptyVariable(msg, sender.needsHeader) : null;
    if (empty) {
      await fail(`Not sent: ${empty} is empty for this contact. Use a fallback such as {{course|our courses}}.`);
      continue;
    }
    let res: Sent;
    try {
      res = await sender.send(rcp, msg);
    } catch (e: any) {
      if (e instanceof MetaError) {
        if (e.kind === 'PAUSE' || e.kind === 'THROTTLE') {
          // Not sent. Back in the queue; the campaign stops (staff must act) or continues with the next run.
          await requeue();
          if (e.kind === 'PAUSE') await pauseBroadcast(b.id, e.message);
          return out;
        }
        if (e.kind === 'TRANSIENT' && rcp.retries < MAX_RETRIES) {
          await requeue({ retries: { increment: 1 }, nextAttemptAt: new Date(Date.now() + (rcp.retries + 1) * 2 * 60_000), error: e.message, errorCode: e.metaCode });
          continue;
        }
        await fail(e.kind === 'UNKNOWN' ? `${e.message}. It may still have been delivered; the status updates itself if WhatsApp reports it.` : e.message, e.metaCode);
      } else if (e?.code === 'INTEGRATION_DISABLED' || e?.code === 'CHATWOOT_UNREACHABLE') {
        // Gateway-level problem: put the message back in the queue and pause so staff can fix it and resume.
        await requeue();
        await pauseBroadcast(b.id, String(e.message));
        return out;
      } else await fail(String(e?.message || e));
      if (++streak >= FAILURES_IN_A_ROW && !out.sent) {
        await pauseBroadcast(b.id, `The last ${streak} messages all failed: ${e?.message || e}`);
        return out;
      }
      if (gap && i < limit - 1) await sleep(gap);
      continue;
    }
    streak = 0;
    out.sent++;
    const at = new Date();
    try {
      await atomic(async (tx) => {
        await tx.waBroadcastRecipient.update({ where: { id: rcp.id }, data: { sentAt: at, error: null, errorCode: null, nextAttemptAt: null, conversationId: res.conversationId ?? null, messageId: res.messageId ?? null, wamid: res.wamid ?? null } });
        // A receipt can arrive before this line: never move DELIVERED / READ back to SENT.
        await tx.waBroadcastRecipient.updateMany({ where: { id: rcp.id, status: 'SENDING' }, data: { status: 'SENT' } });
        if (rcp.leadId) {
          await tx.leadActivity.create({ data: { leadId: rcp.leadId, type: 'WHATSAPP', direction: 'OUTBOUND', content: msg.content, userId: b.createdById, meta: { broadcastId: b.id, broadcast: b.name, ...(res.conversationId && { conversationId: res.conversationId }) } } });
          await tx.lead.update({ where: { id: rcp.leadId }, data: { lastActivityAt: at, ...(res.conversationId && { chatwootConversationId: res.conversationId }), ...(res.contactId && { chatwootContactId: res.contactId }) } });
        }
        if (rcp.studentId) await tx.studentHistory.create({ data: { studentId: rcp.studentId, type: 'COMMUNICATION', message: `WhatsApp broadcast "${b.name}": ${msg.content.slice(0, 120)}`, userId: b.createdById } });
      });
    } catch (e) {
      // The message IS out: record that much, so a timeline problem (e.g. a lead deleted meanwhile) never leads to a resend.
      console.error('[broadcast] sent, but not logged on the timeline', e);
      await prisma.waBroadcastRecipient.update({ where: { id: rcp.id }, data: { sentAt: at, error: null, errorCode: null, conversationId: res.conversationId ?? null, messageId: res.messageId ?? null, wamid: res.wamid ?? null } });
      await prisma.waBroadcastRecipient.updateMany({ where: { id: rcp.id, status: 'SENDING' }, data: { status: 'SENT' } });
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

export interface MetaStatus { id: string; status: string; timestamp?: string; biz_opaque_callback_data?: string; errors?: { code?: number; title?: string; message?: string; error_data?: { details?: string } }[] }

/**
 * Delivery / read / failed receipt from Meta. Matched by message id, or by our own reference (recipient:attempt)
 * when Meta's answer to the send call was lost or has not been stored yet. Receipts can arrive in any order and more
 * than once: every change is a compare-and-set that only moves a status forward.
 */
export async function onMetaStatus(s: MetaStatus) {
  let r = await prisma.waBroadcastRecipient.findFirst({ where: { wamid: s.id } });
  if (!r && s.biz_opaque_callback_data) {
    const [id, attempt] = s.biz_opaque_callback_data.split(':');
    r = await prisma.waBroadcastRecipient.findFirst({ where: { id, attempts: Number(attempt) || 0, wamid: null } });
  }
  if (!r) return false;
  const st = String(s.status).toUpperCase();
  const at = Number(s.timestamp) ? new Date(Number(s.timestamp) * 1000) : new Date();
  if (st === 'FAILED') {
    const e = s.errors?.[0];
    const code = e?.code != null ? Number(e.code) : null;
    const error = explainMeta(code, e?.error_data?.details || e?.message || e?.title || 'WhatsApp could not deliver this message').slice(0, 500);
    const n = await prisma.waBroadcastRecipient.updateMany({ where: { id: r.id, status: { in: ['SENDING', 'SENT'] } }, data: { status: 'FAILED', error, errorCode: code, wamid: s.id, sentAt: r.sentAt ?? at } });
    // Account-wide problems (payment, account locked, template paused) are often reported only here: stop the campaign.
    if (n.count && classifyMeta(code, e?.message) === 'PAUSE') await pauseBroadcast(r.broadcastId, error);
    return true;
  }
  if (!['SENT', 'DELIVERED', 'READ'].includes(st)) return true;
  const lower = ['FAILED', ...Object.keys(RANK).filter((k) => RANK[k] < RANK[st])];
  await prisma.waBroadcastRecipient.updateMany({
    where: { id: r.id, status: { in: lower } },
    data: { status: st, wamid: s.id, sentAt: r.sentAt ?? at, error: null, errorCode: null, ...(st === 'DELIVERED' && { deliveredAt: at }), ...(st === 'READ' && { readAt: at, deliveredAt: r.deliveredAt ?? at }) },
  });
  return true;
}

const STOP_WORDS = /^\s*(stop|stop all|stop promotions|unsubscribe|opt[\s-]?out)\s*[.!]*\s*$/i;
const START_WORDS = /^\s*(start|subscribe|opt[\s-]?in)\s*[.!]*\s*$/i;
export const OPT_OUT_REPLY = 'You have been unsubscribed from our WhatsApp updates. Reply START at any time to subscribe again.';
export const OPT_IN_REPLY = 'Welcome back! You will receive our WhatsApp updates again.';

/**
 * Inbound message: attribute replies to a broadcast and honour STOP / START keywords. With Meta connected the same
 * message can arrive twice (from Meta and from Chatwoot): every step has an effect only once.
 *  - `replyTo`: WhatsApp id of the message that was answered (exact match); otherwise the latest broadcast counts.
 *  - `answer`: sends the STOP / START confirmation when the message did not come from a Chatwoot conversation.
 * `keyword: true` tells the caller the message was a subscription keyword that Nexora already answered (the AI
 * chatbot then stays quiet).
 */
export async function onInboundMessage(
  phone: string | null, content: string, conversationId?: number | null, name?: string | null,
  o: { replyTo?: string | null; answer?: (text: string) => Promise<unknown> } = {},
): Promise<{ keyword?: boolean; optedOut?: boolean; optedIn?: boolean }> {
  const since = new Date(Date.now() - 7 * 864e5);
  const exact = o.replyTo ? await prisma.waBroadcastRecipient.findFirst({ where: { wamid: o.replyTo } }) : null;
  const last = exact ?? (phone ? await prisma.waBroadcastRecipient.findFirst({ where: { phone, sentAt: { gte: since } }, orderBy: { sentAt: 'desc' } }) : null);
  if (last && !last.repliedAt) await prisma.waBroadcastRecipient.updateMany({ where: { id: last.id, repliedAt: null }, data: { repliedAt: new Date() } });
  // Messages sent directly through Meta are not in the Chatwoot chat: show staff what the person is answering.
  if (last?.wamid && conversationId && !last.inboxNotedAt) {
    const won = await prisma.waBroadcastRecipient.updateMany({ where: { id: last.id, inboxNotedAt: null }, data: { inboxNotedAt: new Date(), conversationId } });
    if (won.count) {
      background(async () => {
        const b = await prisma.waBroadcast.findUnique({ where: { id: last.broadcastId } });
        if (b) await addPrivateNote(conversationId, `📣 Reply to broadcast "${b.name}" (${b.code}):\n\n${renderFor(b, last.vars as Record<string, unknown>).content}`);
      });
    }
  }

  const to = phone ?? exact?.phone;
  const reply = (text: string) => (conversationId ? replyToConversation(conversationId, text) : (o.answer?.(text) ?? Promise.resolve())).catch(() => undefined);
  if (to && STOP_WORDS.test(content)) {
    // Only the call that creates the row answers (the phone is the primary key).
    const added = await prisma.waOptOut.create({ data: { phone: to, name: name ?? null, source: 'KEYWORD', reason: `Replied "${content.trim().slice(0, 40)}"` } }).catch(async (e) => {
      if (await prisma.waOptOut.findUnique({ where: { phone: to } })) return null;
      throw e;
    });
    if (added) await reply(OPT_OUT_REPLY);
    return { keyword: true, optedOut: true };
  }
  if (to && START_WORDS.test(content)) {
    const del = await prisma.waOptOut.deleteMany({ where: { phone: to } });
    if (del.count) await reply(OPT_IN_REPLY);
    return { keyword: true, optedIn: del.count > 0 };
  }
  return {};
}

/**
 * Outgoing message seen on the Chatwoot webhook: was it sent by Nexora's broadcast engine (or an opt-out reply)?
 * Those must not count as a staff reply (which would hand the conversation over from the AI chatbot).
 * Broadcasts sent directly through Meta never appear in Chatwoot, so only Chatwoot ones are considered.
 * Matches by message id, or — because the webhook can arrive before the send call returns — by a recipient of
 * this phone that is being sent right now.
 */
export async function isNexoraOutgoing(messageId: number, content: string, phone: string | null): Promise<string | null> {
  if (content === OPT_OUT_REPLY || content === OPT_IN_REPLY) return 'system';
  if (Number.isFinite(messageId) && (await prisma.waBroadcastRecipient.findFirst({ where: { messageId }, select: { id: true } }))) return 'broadcast';
  if (phone) {
    const recent = new Date(Date.now() - 2 * 60_000);
    const r = await prisma.waBroadcastRecipient.findFirst({ where: { phone, broadcast: { provider: 'CHATWOOT' }, OR: [{ status: 'SENDING' }, { sentAt: { gte: recent } }] }, select: { id: true } });
    if (r) return 'broadcast';
  }
  return null;
}
