/** Inbound integrations (SRS §26.10, API-09). */
import { Router } from 'express';
import crypto from 'crypto';
import { z } from 'zod';
import { prisma } from '../lib/prisma';
import { isHardened } from '../config';
import { ah, HttpError } from '../lib/http';
import { normalizePhone } from '../lib/util';
import { getChatwootConfig } from '../services/chatwoot';
import { notifyUser } from '../services/notify';
import { isNexoraOutgoing, onInboundMessage, onMessageStatus, onMetaStatus } from '../services/broadcast';
import { getMetaConfig, sendMeta, validMetaSignature } from '../services/metaWhatsApp';
import { createLead, findDuplicateLead } from './crm';
import { findOrCreateLeadForPhone, matchContact } from '../services/chatbot/contacts';
import { chatbotState, onOutgoingMessage, runBot } from '../services/chatbot/bot';
import { background } from '../lib/background';
import { recordPayment } from '../services/finance';
import { atomic } from '../lib/db';

const r = Router();

const safeEq = (a: string, b: string) => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

/**
 * Chatwoot webhook (Settings → Integrations → Webhooks in Chatwoot, events: message_created,
 * conversation_created, conversation_status_changed, message_updated).
 * URL: {API_BASE_URL}/api/v1/webhooks/chatwoot?token={webhookSecret}  (or header X-Webhook-Token)
 */
r.post('/chatwoot', ah(async (req, res) => {
  const c = await getChatwootConfig();
  // S16 / LOG-02: header preferred. The ?token= form is still accepted because Chatwoot webhooks may not support custom
  // headers (to be verified for the deployed Chatwoot version); our access/error logs strip query strings.
  const token = String(req.get('x-webhook-token') || req.query.token || '');
  if (c.webhookSecret && !safeEq(token, c.webhookSecret)) throw new HttpError(401, 'Invalid webhook token', 'UNAUTHORIZED');
  if (!c.webhookSecret && (isHardened || process.env.NODE_ENV === 'production')) throw new HttpError(401, 'Webhook secret not configured', 'UNAUTHORIZED');
  const e = req.body ?? {};
  const started = Date.now();
  try {
    const inboxId = String(e.inbox?.id ?? e.conversation?.inbox_id ?? '');
    if (inboxId && c.inboxId && inboxId !== c.inboxId) return res.json({ ignored: 'other inbox' });

    if (e.event === 'message_created' && (e.message_type === 'incoming' || e.message_type === 0) && !e.private) {
      const sender = e.sender ?? e.conversation?.meta?.sender ?? {};
      const rawPhone = sender.phone_number || e.conversation?.contact_inbox?.source_id;
      if (!rawPhone) return res.json({ ignored: 'no phone' });
      const phone = normalizePhone(String(rawPhone));
      const conversationId = Number(e.conversation?.id);
      const content = String(e.content ?? '');
      // Each Chatwoot message is processed once: a retried or duplicated event creates no second lead, activity,
      // notification or chatbot reply.
      let eventId: string | null = null;
      if (e.id != null && conversationId) {
        try {
          eventId = (await prisma.chatwootMessageEvent.create({ data: { chatwootMessageId: String(e.id), conversationId } })).id;
        } catch (err: any) {
          if (err?.code === 'P2002' || /UNIQUE constraint failed/i.test(String(err?.message))) {
            await prisma.integrationLog.create({ data: { name: 'chatwoot-webhook', method: 'POST', endpoint: 'message_created (duplicate)', status: 200, durationMs: Date.now() - started } });
            return res.json({ ok: true, duplicate: true });
          }
          throw err;
        }
      }
      const m = await matchContact(phone);
      let lead = m.lead;
      // Students and parents never become leads; a new number becomes ONE lead (per-phone lock).
      if (!lead && m.kind === 'UNKNOWN' && c.autoCreateLeads) {
        lead = (await findOrCreateLeadForPhone(phone, sender.name || null, content || '[attachment]', { chatwootContactId: Number(sender.id) || null, chatwootConversationId: conversationId || null })).lead;
      }
      if (lead) {
        const l = lead;
        await atomic(async (tx) => {
          await tx.leadActivity.create({ data: { leadId: l.id, type: 'WHATSAPP', direction: 'INBOUND', content: content || '[attachment]', meta: { conversationId, messageId: e.id } } });
          await tx.lead.update({ where: { id: l.id }, data: { lastActivityAt: new Date(), chatwootConversationId: conversationId || l.chatwootConversationId, chatwootContactId: Number(sender.id) || l.chatwootContactId } });
        });
        if (lead.ownerId) await notifyUser(lead.ownerId, `WhatsApp from ${lead.name}`, content.slice(0, 140), `/staff/leads/${lead.id}`);
      }
      const studentId = m.student?.id ?? m.guardian?.studentId ?? null;
      if (studentId) {
        await prisma.studentHistory.create({ data: { studentId, type: 'COMMUNICATION', message: `WhatsApp received${m.kind === 'PARENT' ? ' from parent / guardian' : ''}: ${content.slice(0, 200)}` } });
      }
      // Broadcast reply attribution + STOP / START opt-out keywords (answered here, so the AI assistant stays out of it)
      const kw = await onInboundMessage(phone, content, conversationId || null, sender.name ?? null, { replyTo: e.content_attributes?.in_reply_to_external_id ?? null });
      if (kw.optedOut && lead) await prisma.leadActivity.create({ data: { leadId: lead.id, type: 'SYSTEM', content: 'Opted out of WhatsApp broadcasts (replied STOP)' } });
      if (eventId) {
        const kind = m.kind === 'UNKNOWN' && lead ? 'LEAD' : m.kind;
        const state = await chatbotState();
        const bot = state.enabled && !kw.keyword;
        await prisma.chatwootMessageEvent.update({ where: { id: eventId }, data: { contactKind: kind, leadId: lead?.id ?? null, botStatus: bot ? 'PENDING' : state.enabled ? 'SKIPPED' : 'OFF', ...(state.enabled && kw.keyword && { botReason: 'Opt-out keyword (answered by Nexora)' }) } });
        // The AI reply runs after Chatwoot has its answer (waitUntil on Cloudflare), so the webhook stays fast.
        if (bot) background(() => runBot({ eventId: eventId!, conversationId, messageId: String(e.id), content, kind, leadId: lead?.id ?? null, phone }));
      }
    } else if (e.event === 'message_created' && (e.message_type === 'outgoing' || e.message_type === 1) && !e.private && e.conversation?.id) {
      // An outgoing message: Nexora's own (broadcast, opt-out confirmation), the chatbot's reply (ignored),
      // or a staff reply, which hands the conversation over.
      const rawTo = e.conversation?.meta?.sender?.phone_number || e.conversation?.contact_inbox?.source_id;
      const who = (await isNexoraOutgoing(Number(e.id), String(e.content ?? ''), rawTo ? normalizePhone(String(rawTo)) : null))
        ?? (await onOutgoingMessage(Number(e.conversation.id), String(e.id ?? ''), String(e.content ?? '')));
      await prisma.integrationLog.create({ data: { name: 'chatwoot-webhook', method: 'POST', endpoint: `message_created (outgoing, ${who})`, status: 200, durationMs: Date.now() - started } });
      return res.json({ ok: true, outgoing: who });
    } else if (e.event === 'message_updated' && e.id) {
      // Delivery/read status updates for messages we sent
      const status = String(e.status || '').toUpperCase();
      if (['SENT', 'DELIVERED', 'READ', 'FAILED'].includes(status)) {
        await prisma.notificationLog.updateMany({ where: { providerRef: { endsWith: `:${e.id}` } }, data: { status, error: e.content_attributes?.external_error ?? undefined } });
        await onMessageStatus(Number(e.id), status, e.content_attributes?.external_error ?? null);
      }
    }
    await prisma.integrationLog.create({ data: { name: 'chatwoot-webhook', method: 'POST', endpoint: String(e.event ?? 'unknown'), status: 200, durationMs: Date.now() - started } });
    res.json({ ok: true });
  } catch (err: any) {
    await prisma.integrationLog.create({ data: { name: 'chatwoot-webhook', method: 'POST', endpoint: String(e.event ?? 'unknown'), status: 500, durationMs: Date.now() - started, error: String(err?.message) } });
    throw err;
  }
}));

/** Meta checks the callback URL once with the verify token (Settings → WhatsApp → Direct sending). */
r.get('/meta', ah(async (req, res) => {
  const c = await getMetaConfig();
  if (req.query['hub.mode'] !== 'subscribe' || !c.verifyToken || !safeEq(String(req.query['hub.verify_token'] ?? ''), c.verifyToken)) throw new HttpError(403, 'Invalid verify token', 'FORBIDDEN');
  res.type('text/plain').send(String(req.query['hub.challenge'] ?? '').replace(/[^\w.-]/g, ''));
}));

/** Text of an incoming Meta message, including taps on template and interactive buttons. */
const metaText = (m: any) => String(m.text?.body ?? m.button?.text ?? m.interactive?.button_reply?.title ?? m.interactive?.list_reply?.title ?? m[m.type]?.caption ?? '');

/**
 * Meta webhook for broadcasts: delivery receipts, replies (attribution, STOP / START) and template approvals.
 * Leads, chat history and the AI chatbot stay with the Chatwoot webhook, so nothing is processed twice.
 * Everything here is idempotent: Meta repeats an event until it gets a 200.
 */
r.post('/meta', ah(async (req: any, res) => {
  const c = await getMetaConfig();
  if (!validMetaSignature(c, req.rawBody ?? '', String(req.get('x-hub-signature-256') || ''))) throw new HttpError(401, 'Invalid signature', 'UNAUTHORIZED');
  const started = Date.now();
  let error: string | undefined;
  try {
    for (const entry of req.body?.entry ?? []) {
      if (String(entry.id) !== c.wabaId) continue;
      for (const { field, value: v } of entry.changes ?? []) {
        if (field === 'message_template_status_update') {
          const status = v.event === 'REINSTATED' ? 'APPROVED' : String(v.event ?? '').toUpperCase();
          if (['APPROVED', 'PENDING', 'REJECTED', 'PAUSED', 'DISABLED', 'IN_APPEAL', 'DELETED'].includes(status))
            await prisma.waTemplate.updateMany({ where: { account: `waba:${c.wabaId}`, name: String(v.message_template_name), language: String(v.message_template_language) }, data: { status, rejectedReason: v.reason && v.reason !== 'NONE' ? String(v.reason).slice(0, 300) : null } });
        }
        if (field !== 'messages' || String(v.metadata?.phone_number_id) !== c.phoneNumberId) continue;
        for (const s of v.statuses ?? []) await onMetaStatus(s);
        for (const m of v.messages ?? []) {
          // `from` can be missing for people who use a WhatsApp username; the reply is then matched by message id.
          const phone = m.from ? normalizePhone(`+${m.from}`) : null;
          const name = v.contacts?.find((x: any) => x.wa_id === m.from)?.profile?.name ?? null;
          await onInboundMessage(phone, metaText(m), null, name, {
            replyTo: m.context?.id ?? null,
            answer: phone ? (text) => sendMeta(c, { phone, text, replyTo: m.id }) : undefined,
          });
        }
      }
    }
    res.json({ ok: true });
  } catch (e: any) {
    error = String(e?.message).slice(0, 500);
    throw e;
  } finally {
    await prisma.integrationLog.create({ data: { name: 'meta-webhook', method: 'POST', endpoint: String(req.body?.entry?.[0]?.changes?.[0]?.field ?? 'unknown').slice(0, 60), status: error ? 500 : 200, durationMs: Date.now() - started, error } }).catch(() => undefined);
  }
}));

/** CRM-02: website / landing-page enquiry form. Header: X-API-Key = WEBSITE_LEADS_API_KEY */
r.post('/website-leads', ah(async (req, res) => {
  const key = process.env.WEBSITE_LEADS_API_KEY;
  if (!key || !safeEq(String(req.get('x-api-key') || ''), key)) throw new HttpError(401, 'Invalid API key', 'UNAUTHORIZED');
  const d = z.object({ name: z.string().min(2), phone: z.string().min(7), email: z.string().email().optional(), course: z.string().optional(), message: z.string().optional(), source: z.string().default('website') }).parse(req.body);
  const course = d.course ? await prisma.course.findFirst({ where: { OR: [{ code: d.course.toUpperCase() }, { slug: d.course }, { id: d.course }] } }) : null;
  const dup = await findDuplicateLead(prisma, d.phone, d.email);
  if (dup) {
    await prisma.leadActivity.create({ data: { leadId: dup.id, type: 'SYSTEM', content: `Repeat enquiry via ${d.source}: ${d.message ?? ''}` } });
    return res.json({ ok: true, duplicate: true });
  }
  await atomic((tx) => createLead(tx, { name: d.name, phone: d.phone, email: d.email, courseId: course?.id, source: d.source, notes: d.message }));
  res.status(201).json({ ok: true });
}));

/**
 * Payment gateway confirmation. Signature: HMAC-SHA256(secret, `${timestamp}.${rawBody}`) in X-Signature,
 * timestamp in X-Timestamp (±5 min). Matched/deduplicated by transaction reference.
 */
r.post('/payment', ah(async (req: any, res) => {
  const secret = process.env.PAYMENT_WEBHOOK_SECRET;
  const ts = String(req.get('x-timestamp') || '');
  const sig = String(req.get('x-signature') || '');
  if (!secret) throw new HttpError(503, 'Payment webhook not configured', 'DISABLED');
  if (!ts || Math.abs(Date.now() / 1000 - Number(ts)) > 300) throw new HttpError(401, 'Stale timestamp', 'UNAUTHORIZED');
  const expected = crypto.createHmac('sha256', secret).update(`${ts}.${req.rawBody ?? ''}`).digest('hex');
  if (!safeEq(sig, expected)) throw new HttpError(401, 'Invalid signature', 'UNAUTHORIZED');
  const d = z.object({ transactionId: z.string(), studentCode: z.string(), amount: z.number().positive(), status: z.enum(['SUCCESS', 'FAILED']), method: z.string().optional() }).parse(req.body);
  if (d.status !== 'SUCCESS') return res.json({ ok: true, ignored: true });
  const st = await prisma.student.findUnique({ where: { studentCode: d.studentCode } });
  if (!st) throw new HttpError(404, 'Unknown student', 'NOT_FOUND');
  const existing = await prisma.payment.findUnique({ where: { gatewayRef: d.transactionId } });
  if (existing) return res.json({ ok: true, duplicate: true, receipt: existing.receiptNumber });
  const p = await atomic((tx) => recordPayment(tx, { studentId: st.id, amount: d.amount, mode: 'ONLINE', reference: d.transactionId, gatewayRef: d.transactionId, payer: st.fullName }));
  res.json({ ok: true, receipt: p.receiptNumber });
}));

export default r;
