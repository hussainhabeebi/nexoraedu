/**
 * Sales workspace (client document §3). The scoring, best-time and follow-up suggestions are plain rules that show
 * their reasons, so a caller can see why a lead is at the top of the list. AI is used only to draft messages (no lead
 * data is sent) and, when a Super Administrator has turned it on, to summarise a call note.
 *
 * Messages: every email or text is stored in sales_messages with recipient, text, sender and time before it is sent.
 * The opt-out list is checked for each message. Providers stay replaceable: email uses the configured provider
 * (Resend or SMTP); text messages need an SMS provider, and until one is set up they are recorded as not sent.
 */
import crypto from 'crypto';
import type { Lead, SalesMessage } from '#prisma';
import { prisma } from '../lib/prisma';
import { config } from '../config';
import { getSettings } from '../lib/settings';
import { toCalendarDate, zonedTimeToUtc } from '../lib/caldate';
import { normalizeEmail, normalizePhone } from '../lib/util';
import { emailProvider, sendEmail } from './notify';
import { sendSms, smsProblem, smsProvider, smsReady } from './sms';

export const OUTCOMES = {
  INTERESTED: { label: 'Interested', connected: true },
  FOLLOW_UP: { label: 'Talked, follow up later', connected: true },
  CALL_BACK: { label: 'Asked to call back', connected: true },
  ADMISSION_CONFIRMED: { label: 'Admission confirmed', connected: true },
  NOT_INTERESTED: { label: 'Not interested', connected: true },
  NO_ANSWER: { label: 'No answer', connected: false },
  BUSY: { label: 'Busy / cut the call', connected: false },
  SWITCHED_OFF: { label: 'Switched off / not reachable', connected: false },
  WRONG_NUMBER: { label: 'Wrong number', connected: false },
} as const;
export type Outcome = keyof typeof OUTCOMES;
export const OUTCOME_KEYS = Object.keys(OUTCOMES) as [Outcome, ...Outcome[]];
export const isConnected = (o?: string | null) => !!o && (OUTCOMES as any)[o]?.connected === true;

export const OBJECTIONS = { FEE: 'Fee', LOAN: 'Loan / finance', DISTANCE: 'Distance / travel', TIMING: 'Class timing', COURSE_FIT: 'Course fit', PARENTS: 'Parents to decide', OTHER: 'Other' } as const;
export type Objection = keyof typeof OBJECTIONS;
export const OBJECTION_KEYS = Object.keys(OBJECTIONS) as [Objection, ...Objection[]];

/** Two-hour calling slots in the academy's time zone. */
export const SLOTS = [9, 11, 13, 15, 17, 19] as const;
const slotLabel = (h: number) => `${String(h).padStart(2, '0')}:00–${String(h + 2).padStart(2, '0')}:00`;
export const hourIn = (d: Date, tz: string) => Number(new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', hour12: false }).format(d)) % 24;
const slotOf = (h: number): number | null => SLOTS.find((s) => h >= s && h < s + 2) ?? null;

type Call = { leadId: string; outcome: string | null; createdAt: Date };

/** Connected rate per slot over recent calls by the whole team: the fallback "best time" for a lead never reached. */
export function slotRates(calls: Call[], tz: string) {
  const m = new Map<number, { calls: number; connected: number }>();
  for (const c of calls) {
    const s = slotOf(hourIn(c.createdAt, tz));
    if (s == null || !c.outcome || !(c.outcome in OUTCOMES)) continue;
    const x = m.get(s) ?? { calls: 0, connected: 0 };
    x.calls++;
    if (isConnected(c.outcome)) x.connected++;
    m.set(s, x);
  }
  return m;
}

/** Best time to call one lead: when this lead answered before; otherwise when most leads answer. */
export function bestTime(leadCalls: Call[], rates: Map<number, { calls: number; connected: number }>, tz: string) {
  const answered = new Map<number, number>();
  for (const c of leadCalls) if (isConnected(c.outcome)) { const s = slotOf(hourIn(c.createdAt, tz)); if (s != null) answered.set(s, (answered.get(s) ?? 0) + 1); }
  if (answered.size) {
    const [s, n] = [...answered.entries()].sort((a, b) => b[1] - a[1])[0];
    return { slot: s, label: slotLabel(s), basis: `Answered ${n} time${n > 1 ? 's' : ''} at this time before` };
  }
  const unanswered = new Set(leadCalls.filter((c) => !isConnected(c.outcome)).map((c) => slotOf(hourIn(c.createdAt, tz))));
  const best = [...rates.entries()].filter(([, v]) => v.calls >= 5).map(([s, v]) => ({ s, rate: v.connected / v.calls }))
    .sort((a, b) => Number(unanswered.has(a.s)) - Number(unanswered.has(b.s)) || b.rate - a.rate)[0];
  if (!best) return null;
  return { slot: best.s, label: slotLabel(best.s), basis: `${Math.round(best.rate * 100)}% of leads answer at this time${unanswered.has(best.s) ? '' : unanswered.size ? '; not tried yet for this lead' : ''}` };
}

const STAGE_POINTS: Record<string, number> = { NEW: 20, CONTACTED: 25, INTERESTED: 45, COUNSELLED: 55, APPLICATION: 65 };

/** Lead score 0–100 from stage, follow-up due, freshness, last answer and unanswered calls, with the reasons. */
export function leadScore(lead: Pick<Lead, 'status' | 'createdAt' | 'nextFollowUpAt' | 'courseId' | 'lastActivityAt'>, calls: Call[], now = Date.now()) {
  const reasons: string[] = [];
  let score = STAGE_POINTS[lead.status] ?? 0;
  reasons.push(`Stage: ${lead.status.toLowerCase().replace('_', ' ')}`);
  if (lead.nextFollowUpAt && lead.nextFollowUpAt.getTime() <= now) { score += 15; reasons.push('Follow-up due'); }
  if (now - lead.createdAt.getTime() < 48 * 3600_000) { score += 10; reasons.push('New in the last 2 days'); }
  if (lead.courseId) { score += 5; reasons.push('Course chosen'); }
  const sorted = [...calls].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  const last = sorted[0];
  if (last && (last.outcome === 'INTERESTED' || last.outcome === 'CALL_BACK') && now - last.createdAt.getTime() < 14 * 864e5) { score += 10; reasons.push(last.outcome === 'CALL_BACK' ? 'Asked for a call back' : 'Said interested on the last call'); }
  let missed = 0;
  for (const c of sorted) { if (isConnected(c.outcome)) break; if (c.outcome && c.outcome in OUTCOMES) missed++; }
  if (missed) { score -= Math.min(20, missed * 5); reasons.push(`${missed} unanswered call${missed > 1 ? 's' : ''} in a row`); }
  if (!last && lead.status === 'NEW') reasons.push('Not called yet');
  return { score: Math.max(0, Math.min(100, Math.round(score))), reasons };
}

/** Suggested next follow-up from the call outcome (the caller can change or clear it). */
export function suggestFollowUp(outcome: Outcome, now = new Date(), tz = 'Asia/Kolkata') {
  const at = (days: number, hour?: number) => {
    const d = new Date(now.getTime() + days * 864e5);
    return hour == null ? d : zonedTimeToUtc(toCalendarDate(d, tz), tz, hour);
  };
  switch (outcome) {
    case 'NO_ANSWER': case 'BUSY': return { at: at(1), reason: 'Try again tomorrow at a different time' };
    case 'SWITCHED_OFF': return { at: at(1, 11), reason: 'Try again tomorrow morning' };
    case 'CALL_BACK': return { at: new Date(now.getTime() + 4 * 3600_000), reason: 'Call back later today (change to the time they asked)' };
    case 'INTERESTED': return { at: at(2, 11), reason: 'Follow up in 2 days while interest is fresh' };
    case 'FOLLOW_UP': return { at: at(3, 11), reason: 'Follow up in 3 days' };
    default: return null; // admission confirmed, not interested, wrong number
  }
}

// ── Templates and messages ──

export const PLACEHOLDERS = ['name', 'fullName', 'course', 'caller', 'academy'] as const;
export function renderTemplate(text: string, v: Record<string, string>) {
  return text.replace(/\{\{\s*(\w+)\s*\}\}/g, (m, k) => (k in v ? v[k] : m));
}
export const leadVars = (lead: { name: string; course?: { name: string } | null }, caller: string, academy: string) => ({
  name: lead.name.split(/\s+/)[0] ?? lead.name, fullName: lead.name, course: lead.course?.name ?? 'our courses', caller, academy,
});

export const addressFor = (channel: string, lead: { email: string | null; phone: string }) =>
  channel === 'EMAIL' ? normalizeEmail(lead.email) : lead.phone ? normalizePhone(lead.phone) : null;

/** SMS provider (services/sms.ts: Twilio or MSG91), or null when text messages cannot be sent. */
export const textProvider = (): string | null => (smsReady() ? smsProvider() : null);
export const channelReady = (channel: string) => (channel === 'EMAIL' ? !!emailProvider() : smsReady());

const sign = (id: string) => crypto.createHmac('sha256', config.jwtSecret || 'unset').update(`optout:${id}`).digest('base64url').slice(0, 32);
export const verifyUnsubscribe = (id: string, sig: string) => {
  const a = Buffer.from(sign(id)), b = Buffer.from(sig);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};
export const unsubscribeLink = (messageId: string) => `${config.apiBaseUrl.replace(/\/$/, '')}/api/v1/public/unsubscribe?m=${messageId}&s=${sign(messageId)}`;

/** Send one stored message. Claimed with a compare-and-set so overlapping runs never send it twice. */
export async function deliver(m: SalesMessage) {
  const claimed = await prisma.salesMessage.updateMany({ where: { id: m.id, status: 'QUEUED' }, data: { status: 'SENDING', attempts: { increment: 1 } } });
  if (!claimed.count) return null;
  const done = (status: string, extra: { error?: string | null; providerRef?: string | null } = {}) =>
    prisma.salesMessage.update({ where: { id: m.id }, data: { status, error: extra.error ?? null, providerRef: extra.providerRef ?? null, ...(status === 'SENT' && { sentAt: new Date() }) } });
  if (!m.toAddress) return done('SKIPPED', { error: m.channel === 'EMAIL' ? 'No email address on the lead' : 'No phone number on the lead' });
  if (await prisma.salesOptOut.findUnique({ where: { channel_address: { channel: m.channel, address: m.toAddress } } })) return done('OPTED_OUT', { error: 'On the opt-out list' });
  try {
    if (m.channel === 'EMAIL') {
      if (!emailProvider()) return done('SKIPPED', { error: 'Email sending is not set up' });
      const footer = `\n\n—\nTo stop receiving these emails: ${unsubscribeLink(m.id)}`;
      const r = await sendEmail(m.toAddress, m.subject || (await getSettings()).academy.name, m.body + footer);
      const sent = await done('SENT', { providerRef: r.id });
      await prisma.leadActivity.create({ data: { leadId: m.leadId, type: 'EMAIL', direction: 'OUTBOUND', content: `${m.subject ? `${m.subject}\n\n` : ''}${m.body}`.slice(0, 5000), userId: m.sentById, meta: { salesMessageId: m.id, aiDrafted: m.aiDrafted } } });
      await prisma.lead.update({ where: { id: m.leadId }, data: { lastActivityAt: new Date() } });
      return sent;
    }
    if (!smsReady()) return done('SKIPPED', { error: smsProblem() ?? 'Text messages are not set up' });
    const r = await sendSms(m.toAddress, m.body);
    const sent = await done('SENT', { providerRef: r.id });
    await prisma.leadActivity.create({ data: { leadId: m.leadId, type: 'SMS', direction: 'OUTBOUND', content: m.body.slice(0, 5000), userId: m.sentById, meta: { salesMessageId: m.id, aiDrafted: m.aiDrafted } } });
    await prisma.lead.update({ where: { id: m.leadId }, data: { lastActivityAt: new Date() } });
    return sent;
  } catch (e: any) {
    const err = String(e?.message ?? e).slice(0, 300);
    // Retried by the worker up to three times, then left as FAILED.
    return prisma.salesMessage.update({ where: { id: m.id }, data: { status: m.attempts + 1 >= 3 ? 'FAILED' : 'QUEUED', error: err } });
  }
}

/** Cron (every minute): send the next queued messages, oldest first. */
export async function runSalesMessages(limit = 40) {
  const next = await prisma.salesMessage.findMany({ where: { status: 'QUEUED' }, orderBy: { createdAt: 'asc' }, take: limit });
  let n = 0;
  for (const m of next) if (await deliver(m)) n++;
  return n;
}
