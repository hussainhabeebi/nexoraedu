/**
 * Notification engine (SRS §17): in-app, email (SMTP), WhatsApp (via Chatwoot).
 * Template-based (FR-NTF-02) and every send is logged with status (FR-NTF-03).
 */
import nodemailer, { type Transporter } from 'nodemailer';
import { sendSms } from './sms';
import { prisma } from '../lib/prisma';
import { config } from '../config';
import { render } from '../lib/util';
import { sendWhatsApp } from './chatwoot';
import { background } from '../lib/background';

export type Channel = 'IN_APP' | 'EMAIL' | 'WHATSAPP' | 'SMS';
/** SENT; SKIPPED = channel not configured (not retried); NO_ADDRESS = recipient has no address on it; FAILED = retryable. */
export interface DeliveryResult { status: 'SENT' | 'SKIPPED' | 'NO_ADDRESS' | 'FAILED'; error?: string }

export interface Recipient {
  userId?: string | null;
  name?: string;
  email?: string | null;
  phone?: string | null;
  conversationId?: number | null;
}

/**
 * Email delivery. Resend's HTTPS API (RESEND_API_KEY secret) is used when configured — it works on Cloudflare
 * Workers without raw SMTP sockets. SMTP (SMTP_HOST …) remains as a fallback. Neither → emails are SKIPPED.
 */
export const emailProvider = () => (process.env.RESEND_API_KEY ? 'resend' : config.smtp.host ? 'smtp' : null);

export async function sendEmail(to: string, subject: string, text: string): Promise<{ id: string }> {
  const key = process.env.RESEND_API_KEY;
  if (key) {
    const r = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: config.smtp.from, to: [to], subject, text }),
    });
    const j: any = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(`Resend ${r.status}: ${j?.message ?? j?.name ?? 'request failed'}`);
    return { id: `resend:${j.id}` };
  }
  const m = mailer();
  if (!m) throw Object.assign(new Error('Email is not configured'), { code: 'EMAIL_NOT_CONFIGURED' });
  const info = await m.sendMail({ from: config.smtp.from, to, subject, text });
  return { id: info.messageId };
}

let transport: Transporter | null = null;
function mailer() {
  if (!config.smtp.host) return null;
  if (!transport) transport = nodemailer.createTransport(process.env.SMTP_URL || { host: config.smtp.host, port: Number(process.env.SMTP_PORT || 587), auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } : undefined });
  return transport;
}

function placeholders(tpl: string) {
  return [...tpl.matchAll(/\{\{\s*([\w.]+)\s*\}\}/g)].map((m) => m[1]);
}

/**
 * opts.sensitive: the message carries a credential (activation / reset link). It is never stored in an in-app
 * notification, and the notification log keeps a redacted body (LOG-02) — the log is readable by administrators.
 */
export async function notify(templateKey: string, to: Recipient, vars: Record<string, unknown>, opts: { channels?: Channel[]; link?: string; sensitive?: boolean } = {}) {
  const tpl = await prisma.notificationTemplate.findUnique({ where: { key: templateKey } });
  if (!tpl || !tpl.isActive) return {} as Record<string, DeliveryResult>;
  const body = render(tpl.body, vars);
  const subject = render(tpl.subject || tpl.name, vars);
  const channels = (opts.channels ?? (tpl.channels as Channel[])).filter((c) => (tpl.channels as Channel[]).includes(c) && !(opts.sensitive && c === 'IN_APP'));
  const results: Record<string, DeliveryResult> = {};
  const logBody = opts.sensitive ? `[redacted: ${templateKey} contains a single-use link]` : body;

  for (const ch of channels) {
    try {
      if (ch === 'IN_APP') {
        if (!to.userId) {
          results[ch] = { status: 'NO_ADDRESS' };
          continue;
        }
        await prisma.notification.create({ data: { userId: to.userId, title: subject, body, link: opts.link } });
        await log(ch, to.userId, templateKey, logBody, 'SENT');
      } else if (ch === 'EMAIL') {
        if (!to.email) {
          results[ch] = { status: 'NO_ADDRESS' };
          continue;
        }
        if (!emailProvider()) {
          await log(ch, to.email, templateKey, logBody, 'SKIPPED', 'Email not configured');
          results[ch] = { status: 'SKIPPED', error: 'Email not configured' };
          continue;
        }
        const sent = await sendEmail(to.email, subject, body);
        await log(ch, to.email, templateKey, logBody, 'SENT', undefined, sent.id);
      } else if (ch === 'SMS') {
        if (!to.phone) {
          results[ch] = { status: 'NO_ADDRESS' };
          continue;
        }
        const sent = await sendSms(to.phone, body);
        await log(ch, to.phone, templateKey, logBody, 'SENT', undefined, sent.id);
      } else if (ch === 'WHATSAPP') {
        if (!to.phone) {
          results[ch] = { status: 'NO_ADDRESS' };
          continue;
        }
        const r = await sendWhatsApp({
          phone: to.phone,
          name: to.name || to.phone,
          email: to.email,
          content: body,
          conversationId: to.conversationId,
          template: tpl.waTemplateName
            ? { name: tpl.waTemplateName, language: tpl.waLanguage, category: tpl.waCategory, params: placeholders(tpl.body).map((k) => render(`{{${k}}}`, vars)) }
            : undefined,
        });
        await log(ch, to.phone, templateKey, logBody, 'SENT', undefined, `cw:${r.conversationId}:${r.messageId}`);
      }
      results[ch] = { status: 'SENT' };
    } catch (e: any) {
      const skipped = e?.code === 'INTEGRATION_DISABLED';
      results[ch] = { status: skipped ? 'SKIPPED' : 'FAILED', error: String(e?.message || e).slice(0, 300) };
      await log(ch, to.phone || to.email || to.userId || '-', templateKey, logBody, skipped ? 'SKIPPED' : 'FAILED', String(e?.message || e));
    }
  }
  return results;
}

/** Fire-and-forget wrapper so business transactions never fail because of a gateway. */
export function notifyLater(...args: Parameters<typeof notify>) {
  background(() => notify(...args).catch((e) => console.error('notify failed', e)));
}

/** In-app notification to every active user holding a role. */
export async function notifyRole(roleKey: string, title: string, body: string, link?: string) {
  const users = await prisma.user.findMany({ where: { isActive: true, roles: { some: { role: { key: roleKey } } } }, select: { id: true } });
  if (users.length) await prisma.notification.createMany({ data: users.map((u) => ({ userId: u.id, title, body, link })) });
}

export async function notifyUser(userId: string, title: string, body: string, link?: string) {
  await prisma.notification.create({ data: { userId, title, body, link } });
}

function log(channel: string, recipient: string, templateKey: string, body: string, status: string, error?: string, providerRef?: string) {
  return prisma.notificationLog.create({ data: { channel, recipient, templateKey, body, status, error, providerRef } });
}
