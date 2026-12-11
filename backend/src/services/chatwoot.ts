/**
 * Chatwoot (app.aiingo.com) client — WhatsApp channel for Nexora (SRS §17.4, §19.4).
 *
 * All WhatsApp traffic is routed through a Chatwoot WhatsApp inbox:
 *   outgoing → Chatwoot API (contacts → conversations → messages)
 *   incoming → Chatwoot webhook → /api/v1/webhooks/chatwoot
 *
 * Credentials are stored encrypted in `settings` (key: integration.chatwoot) and can be
 * overridden by env vars. Every call is logged in integration_logs (INT-02).
 */
import { prisma } from '../lib/prisma';
import { config } from '../config';
import { decrypt, encrypt } from '../lib/util';
import { HttpError } from '../lib/http';

export interface ChatwootConfig {
  enabled: boolean;
  baseUrl: string;
  accountId: string;
  inboxId: string;
  apiToken: string;
  webhookSecret: string;
  autoCreateLeads: boolean;
}

const KEY = 'integration.chatwoot';

export async function getChatwootConfig(): Promise<ChatwootConfig> {
  const row = await prisma.setting.findUnique({ where: { key: KEY } });
  const v = (row?.value ?? {}) as any;
  let token = config.chatwoot.apiToken;
  if (v.apiTokenEnc) {
    try {
      token = decrypt(v.apiTokenEnc);
    } catch {
      /* key rotated — fall back to env */
    }
  }
  let secret = config.chatwoot.webhookSecret;
  if (v.webhookSecretEnc) {
    try {
      secret = decrypt(v.webhookSecretEnc);
    } catch {
      /* ignore */
    }
  }
  return {
    enabled: v.enabled ?? Boolean(token),
    baseUrl: (v.baseUrl || config.chatwoot.baseUrl).replace(/\/+$/, ''),
    accountId: String(v.accountId || config.chatwoot.accountId || ''),
    inboxId: String(v.inboxId || config.chatwoot.inboxId || ''),
    apiToken: token,
    webhookSecret: secret,
    autoCreateLeads: v.autoCreateLeads ?? true,
  };
}

export async function saveChatwootConfig(input: Partial<ChatwootConfig>) {
  const row = await prisma.setting.findUnique({ where: { key: KEY } });
  const cur = (row?.value ?? {}) as any;
  const next: any = {
    ...cur,
    enabled: input.enabled ?? cur.enabled ?? false,
    baseUrl: input.baseUrl ?? cur.baseUrl ?? config.chatwoot.baseUrl,
    accountId: input.accountId ?? cur.accountId ?? '',
    inboxId: input.inboxId ?? cur.inboxId ?? '',
    autoCreateLeads: input.autoCreateLeads ?? cur.autoCreateLeads ?? true,
  };
  if (input.apiToken) next.apiTokenEnc = encrypt(input.apiToken);
  if (input.webhookSecret) next.webhookSecretEnc = encrypt(input.webhookSecret);
  await prisma.setting.upsert({ where: { key: KEY }, create: { key: KEY, value: next }, update: { value: next } });
}

export async function publicChatwootConfig() {
  const c = await getChatwootConfig();
  return {
    enabled: c.enabled,
    baseUrl: c.baseUrl,
    accountId: c.accountId,
    inboxId: c.inboxId,
    autoCreateLeads: c.autoCreateLeads,
    hasToken: Boolean(c.apiToken),
    tokenHint: c.apiToken ? `••••${c.apiToken.slice(-4)}` : null,
    hasWebhookSecret: Boolean(c.webhookSecret),
    webhookUrl: `${config.apiBaseUrl}/api/v1/webhooks/chatwoot${c.webhookSecret ? '?token=<your-webhook-secret>' : ''}`,
  };
}

async function cw<T = any>(method: string, path: string, body?: unknown, retries = 2): Promise<T> {
  const c = await getChatwootConfig();
  if (!c.enabled || !c.apiToken || !c.accountId || !c.inboxId)
    throw new HttpError(503, 'WhatsApp (Chatwoot) integration is not configured or disabled.', 'INTEGRATION_DISABLED');
  const url = `${c.baseUrl}/api/v1/accounts/${c.accountId}${path}`;
  const isForm = typeof FormData !== 'undefined' && body instanceof FormData;
  for (let attempt = 0; ; attempt++) {
    const started = Date.now();
    let status: number | undefined;
    try {
      const res = await fetch(url, {
        method,
        headers: { ...(isForm ? {} : { 'Content-Type': 'application/json' }), api_access_token: c.apiToken },
        body: body ? (isForm ? (body as FormData) : JSON.stringify(body)) : undefined,
        signal: AbortSignal.timeout(isForm ? 60_000 : 15_000),
      });
      status = res.status;
      const text = await res.text();
      let data: any = {};
      try {
        data = text ? JSON.parse(text) : {};
      } catch {
        data = { message: text.slice(0, 200) };
      }
      await logCall(method, path.split('?')[0], status, started, res.ok ? undefined : text.slice(0, 500));
      if (res.ok) return data as T;
      if (status >= 500 && attempt < retries && !isForm) {
        await new Promise((r) => setTimeout(r, 500 * 2 ** attempt));
        continue;
      }
      throw new HttpError(502, `Chatwoot error (${status}): ${data?.message || data?.error || text.slice(0, 200)}`, 'CHATWOOT_ERROR');
    } catch (e: any) {
      if (e instanceof HttpError) throw e;
      await logCall(method, path.split('?')[0], status, started, String(e?.message || e));
      if (attempt < retries && !isForm) {
        await new Promise((r) => setTimeout(r, 500 * 2 ** attempt));
        continue;
      }
      throw new HttpError(502, `Could not reach Chatwoot: ${e?.message || e}`, 'CHATWOOT_UNREACHABLE');
    }
  }
}

function logCall(method: string, endpoint: string, status: number | undefined, started: number, error?: string) {
  return prisma.integrationLog
    .create({ data: { name: 'chatwoot', method, endpoint, status, durationMs: Date.now() - started, error } })
    .catch(() => undefined);
}

const digits = (p: string) => p.replace(/\D/g, '');

export async function testConnection() {
  const c = await getChatwootConfig();
  const inbox = await cw('GET', `/inboxes/${c.inboxId}`);
  return { ok: true, inbox: { id: inbox.id, name: inbox.name, channelType: inbox.channel_type, phone: inbox.phone_number } };
}

/** Find a Chatwoot contact by phone (or create it) and make sure it is attached to our WhatsApp inbox. */
export async function ensureContact(p: { name: string; phone: string; email?: string | null }) {
  const c = await getChatwootConfig();
  const inboxId = Number(c.inboxId);
  const phone = '+' + digits(p.phone);
  const search = await cw<{ payload: any[] }>('GET', `/contacts/search?q=${encodeURIComponent(phone)}&include_contact_inboxes=true`);
  let contact = search.payload?.find((x) => digits(x.phone_number || '') === digits(phone));
  if (!contact) {
    const created = await cw<any>('POST', '/contacts', {
      inbox_id: inboxId,
      name: p.name,
      phone_number: phone,
      email: p.email || undefined,
    });
    contact = created.payload?.contact ?? created.payload ?? created;
  }
  let ci = (contact.contact_inboxes || []).find((x: any) => Number(x.inbox?.id ?? x.inbox_id) === inboxId);
  if (!ci) {
    ci = await cw<any>('POST', `/contacts/${contact.id}/contact_inboxes`, { inbox_id: inboxId, source_id: digits(phone) });
  }
  return { contactId: Number(contact.id), sourceId: String(ci.source_id) };
}

export async function ensureConversation(contactId: number, sourceId: string) {
  const c = await getChatwootConfig();
  const inboxId = Number(c.inboxId);
  const list = await cw<{ payload: any[] }>('GET', `/contacts/${contactId}/conversations`);
  const existing = (list.payload || [])
    .filter((x) => Number(x.inbox_id) === inboxId)
    .sort((a, b) => (b.last_activity_at || 0) - (a.last_activity_at || 0))[0];
  if (existing) return Number(existing.id);
  const conv = await cw<any>('POST', '/conversations', { source_id: sourceId, inbox_id: inboxId, contact_id: contactId, status: 'open' });
  return Number(conv.id);
}

export interface WaTemplate {
  name: string;
  language?: string;
  category?: string;
  params?: string[];
  /** Media header (IMAGE / VIDEO / DOCUMENT templates) — must be a public HTTPS URL WhatsApp can fetch */
  media?: { type: string; url: string } | null;
}

/**
 * Chatwoot template_params. Plain templates use the classic flat form ({"1": "…"}) that every Chatwoot
 * version understands; media-header templates use the structured form (body / header) of newer releases.
 */
export function templateParams(t: WaTemplate) {
  const body = Object.fromEntries((t.params || []).map((v, i) => [String(i + 1), v]));
  return {
    name: t.name,
    category: t.category || 'UTILITY',
    language: t.language || 'en',
    processed_params: t.media?.url ? { body, header: { media_url: t.media.url, media_type: t.media.type.toLowerCase() } } : body,
  };
}

export type WaFile = { buffer: Buffer; mimetype: string; originalname: string };

/**
 * Send a WhatsApp message through Chatwoot. Free-form content works inside the 24-hour
 * customer-service window; outside it pass `template` (an approved WhatsApp template).
 */
export async function sendWhatsApp(p: {
  phone: string;
  name: string;
  email?: string | null;
  content: string;
  template?: WaTemplate;
  conversationId?: number | null;
  files?: WaFile[];
}) {
  let conversationId = p.conversationId ?? null;
  let contactId: number | null = null;
  if (!conversationId) {
    const ct = await ensureContact(p);
    contactId = ct.contactId;
    conversationId = await ensureConversation(ct.contactId, ct.sourceId);
  }
  if (p.files?.length && !p.template) {
    const m = await sendConversationMessage(conversationId, { content: p.content, files: p.files });
    return { conversationId, contactId, messageId: m.id };
  }
  const body: any = { content: p.content, message_type: 'outgoing', private: false };
  if (p.template) body.template_params = templateParams(p.template);
  const msg = await cw<any>('POST', `/conversations/${conversationId}/messages`, body);
  return { conversationId, contactId, messageId: Number(msg.id) };
}

export async function addPrivateNote(conversationId: number, content: string) {
  return cw('POST', `/conversations/${conversationId}/messages`, { content, message_type: 'outgoing', private: true });
}

/** Reply directly inside an existing conversation (contacts not yet linked to a lead/student). */
export async function replyToConversation(conversationId: number, content: string, template?: WaTemplate) {
  const body: any = { content, message_type: 'outgoing', private: false };
  if (template) body.template_params = templateParams(template);
  const msg = await cw<any>('POST', `/conversations/${conversationId}/messages`, body);
  return { conversationId, messageId: Number(msg.id) };
}

// ───────────────────────────── Inbox (4-column workspace) ─────────────────────────────

const ts = (v: any) => (v ? new Date(Number(v) * 1000).toISOString() : null);
const MSG_TYPE: Record<number, string> = { 0: 'incoming', 1: 'outgoing', 2: 'activity', 3: 'template' };

export function mapMessage(m: any) {
  const type = typeof m.message_type === 'number' ? MSG_TYPE[m.message_type] ?? String(m.message_type) : String(m.message_type);
  return {
    id: Number(m.id),
    content: m.content ?? null,
    type,
    private: Boolean(m.private),
    status: m.status ?? null,
    error: m.content_attributes?.external_error ?? null,
    createdAt: ts(m.created_at) ?? new Date().toISOString(),
    sender: m.sender ? { name: m.sender.name ?? m.sender.available_name ?? null, type: m.sender_type ?? m.sender.type ?? null, thumbnail: m.sender.thumbnail || null } : null,
    attachments: (m.attachments || []).map((a: any) => ({
      id: a.id,
      type: a.file_type as string,
      url: a.data_url as string,
      thumb: a.thumb_url || null,
      name: a.file_name || (a.data_url ? decodeURIComponent(String(a.data_url).split('/').pop()?.split('?')[0] || 'file') : 'file'),
      size: a.file_size ?? null,
    })),
    isTemplate: Boolean(m.additional_attributes?.template_params || m.content_attributes?.template_params),
  };
}

export function mapConversation(x: any) {
  const sender = x.meta?.sender ?? {};
  const msgs: any[] = x.messages ?? [];
  const last = x.last_non_activity_message ?? msgs.filter((m) => m.message_type !== 2).slice(-1)[0] ?? null;
  return {
    id: Number(x.id),
    status: x.status as string,
    priority: x.priority ?? null,
    unread: Number(x.unread_count || 0),
    labels: (x.labels || []) as string[],
    canReply: x.can_reply ?? null,
    snoozedUntil: ts(x.snoozed_until),
    createdAt: ts(x.created_at),
    lastActivityAt: ts(x.last_activity_at || x.timestamp),
    agentLastSeenAt: ts(x.agent_last_seen_at),
    contact: { id: sender.id ? Number(sender.id) : null, name: sender.name || null, phone: sender.phone_number || null, email: sender.email || null, thumbnail: sender.thumbnail || null },
    assignee: x.meta?.assignee ? { id: Number(x.meta.assignee.id), name: x.meta.assignee.available_name || x.meta.assignee.name } : null,
    team: x.meta?.team ? { id: Number(x.meta.team.id), name: x.meta.team.name } : null,
    lastMessage: last
      ? { content: last.content ?? null, type: MSG_TYPE[last.message_type] ?? 'incoming', private: Boolean(last.private), attachment: last.attachments?.[0]?.file_type ?? null, status: last.status ?? null }
      : null,
  };
}

export type AssigneeFilter = 'all' | 'unassigned' | 'mine';

/** Conversation list for the inbox. "mine" means assigned to the Chatwoot agent linked to the staff user (matched by email). */
export async function listInboxConversations(q: { status?: string; assignee?: AssigneeFilter; agentId?: number | null; label?: string; query?: string; page?: number; sort?: string }) {
  const c = await getChatwootConfig();
  const page = q.page || 1;
  const status = q.status || 'open';
  let raw: any;
  if (q.query) {
    raw = await cw<any>('GET', `/conversations/search?${new URLSearchParams({ q: q.query, page: String(page) })}`);
  } else if (q.assignee === 'mine') {
    if (!q.agentId) return { counts: {}, items: [], hasMore: false };
    const payload: any[] = [
      { attribute_key: 'inbox_id', filter_operator: 'equal_to', values: [Number(c.inboxId)], query_operator: 'and' },
      { attribute_key: 'assignee_id', filter_operator: 'equal_to', values: [q.agentId], query_operator: status === 'all' ? null : 'and' },
    ];
    if (status !== 'all') payload.push({ attribute_key: 'status', filter_operator: 'equal_to', values: [status], query_operator: null });
    raw = await cw<any>('POST', `/conversations/filter?page=${page}`, { payload });
  } else {
    const params = new URLSearchParams({ inbox_id: c.inboxId, status, page: String(page), assignee_type: q.assignee === 'unassigned' ? 'unassigned' : 'all' });
    if (q.label) params.append('labels[]', q.label);
    if (q.sort) params.set('sort_by', q.sort);
    raw = await cw<any>('GET', `/conversations?${params}`);
  }
  let items: any[] = raw.data?.payload ?? raw.payload ?? [];
  if (q.query) items = items.filter((x) => !x.inbox_id || String(x.inbox_id) === c.inboxId);
  const meta = raw.data?.meta ?? raw.meta ?? {};
  return { counts: meta, items: items.map(mapConversation), hasMore: items.length >= 20 };
}

export async function getConversation(id: number) {
  const c = await getChatwootConfig();
  const x = await cw<any>('GET', `/conversations/${id}`);
  if (x.inbox_id && String(x.inbox_id) !== c.inboxId) throw new HttpError(404, 'Conversation not found in the WhatsApp inbox', 'NOT_FOUND');
  return mapConversation(x);
}

/** Messages, newest page by default; pass `before` (a message id) to load older history. */
export async function listMessages(conversationId: number, before?: number) {
  const r = await cw<any>('GET', `/conversations/${conversationId}/messages${before ? `?before=${before}` : ''}`);
  return (r.payload || []).map(mapMessage);
}

export async function toggleConversationStatus(conversationId: number, status: 'open' | 'resolved' | 'pending' | 'snoozed', snoozedUntil?: Date) {
  return cw('POST', `/conversations/${conversationId}/toggle_status`, { status, ...(snoozedUntil && { snoozed_until: Math.floor(snoozedUntil.getTime() / 1000) }) });
}
export const markRead = (id: number) => cw('POST', `/conversations/${id}/update_last_seen`);
export const markUnread = (id: number) => cw('POST', `/conversations/${id}/unread`);
export const setPriority = (id: number, priority: string | null) => cw('POST', `/conversations/${id}/toggle_priority`, { priority });
export async function assignConversation(id: number, a: { assigneeId?: number | null; teamId?: number | null }) {
  if (a.assigneeId !== undefined) await cw('POST', `/conversations/${id}/assignments`, { assignee_id: a.assigneeId ?? 0 });
  if (a.teamId !== undefined) await cw('POST', `/conversations/${id}/assignments`, { team_id: a.teamId ?? 0 });
}
export async function setConversationLabels(id: number, labels: string[]) {
  const r = await cw<any>('POST', `/conversations/${id}/labels`, { labels });
  return (r.payload ?? labels) as string[];
}

/** Send a reply / private note / template, optionally with file attachments (multipart). */
export async function sendConversationMessage(
  conversationId: number,
  p: { content: string; private?: boolean; template?: WaTemplate; files?: WaFile[] },
) {
  let body: any;
  if (p.files?.length) {
    const form = new FormData();
    form.append('content', p.content || '');
    form.append('message_type', 'outgoing');
    form.append('private', String(Boolean(p.private)));
    for (const f of p.files) form.append('attachments[]', new Blob([new Uint8Array(f.buffer)], { type: f.mimetype }), f.originalname);
    body = form;
  } else {
    body = { content: p.content, message_type: 'outgoing', private: Boolean(p.private) };
    if (p.template && !p.private) body.template_params = templateParams(p.template);
  }
  const msg = await cw<any>('POST', `/conversations/${conversationId}/messages`, body);
  return mapMessage(msg);
}

// Small in-memory cache for account metadata (agents, teams, labels, inbox) — refreshed every minute.
const cache = new Map<string, { at: number; v: any }>();
async function cached<T>(key: string, ttlMs: number, fn: () => Promise<T>): Promise<T> {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < ttlMs) return hit.v as T;
  const v = await fn();
  cache.set(key, { at: Date.now(), v });
  return v;
}
export const clearCwCache = (key?: string) => (key ? cache.delete(key) : cache.clear());

export const listAgents = () =>
  cached('agents', 60_000, async () => {
    const r = await cw<any>('GET', '/agents');
    return ((Array.isArray(r) ? r : r.payload) || []).map((a: any) => ({ id: Number(a.id), name: a.available_name || a.name, email: String(a.email || '').toLowerCase(), role: a.role, availability: a.availability_status, thumbnail: a.thumbnail || null }));
  });
export const listTeams = () =>
  cached('teams', 60_000, async () => {
    const r = await cw<any>('GET', '/teams');
    return ((Array.isArray(r) ? r : r.payload) || []).map((t: any) => ({ id: Number(t.id), name: t.name }));
  }).catch(() => [] as { id: number; name: string }[]);
export const listLabels = () =>
  cached('labels', 60_000, async () => {
    const r = await cw<any>('GET', '/labels');
    return ((Array.isArray(r) ? r : r.payload) || []).map((l: any) => ({ id: Number(l.id), title: String(l.title), color: l.color || '#64748b', description: l.description || '' }));
  });
export async function createLabel(title: string, color: string) {
  await cw('POST', '/labels', { title, color, show_on_sidebar: true });
  clearCwCache('labels');
}
export const getInbox = () =>
  cached('inbox', 5 * 60_000, async () => {
    const c = await getChatwootConfig();
    return cw<any>('GET', `/inboxes/${c.inboxId}`);
  });

export async function listCannedResponses() {
  const r = await cw<any>('GET', '/canned_responses');
  return ((Array.isArray(r) ? r : r.payload) || []).map((x: any) => ({ id: Number(x.id), shortCode: String(x.short_code), content: String(x.content) }));
}
export const createCannedResponse = (shortCode: string, content: string) => cw('POST', '/canned_responses', { short_code: shortCode, content });
export const deleteCannedResponse = (id: number) => cw('DELETE', `/canned_responses/${id}`);

export async function getContact(id: number) {
  const r = await cw<any>('GET', `/contacts/${id}`);
  const x = r.payload ?? r;
  return {
    id: Number(x.id),
    name: x.name || null,
    phone: x.phone_number || null,
    email: x.email || null,
    thumbnail: x.thumbnail || null,
    createdAt: ts(x.created_at),
    lastActivityAt: ts(x.last_activity_at),
    city: x.additional_attributes?.city || null,
    attributes: x.custom_attributes || {},
  };
}
export async function updateContact(id: number, d: { name?: string; email?: string | null }) {
  await cw('PUT', `/contacts/${id}`, { ...(d.name && { name: d.name }), ...(d.email !== undefined && { email: d.email || null }) });
}
export async function contactConversations(id: number) {
  const r = await cw<any>('GET', `/contacts/${id}/conversations`);
  return ((r.payload ?? []) as any[]).map(mapConversation);
}

/** WhatsApp message templates synced by Chatwoot from Meta (WhatsApp Cloud inboxes). */
export async function inboxTemplates() {
  clearCwCache('inbox');
  const inbox = await getInbox();
  const list: any[] = inbox.message_templates ?? inbox.channel?.message_templates ?? inbox.provider_config?.message_templates ?? [];
  return list.map((t) => {
    const comp = (type: string) => (t.components || []).find((x: any) => String(x.type).toUpperCase() === type);
    const body = String(comp('BODY')?.text ?? '');
    const params = new Set([...body.matchAll(/\{\{\s*(\d+)\s*\}\}/g)].map((m) => Number(m[1])));
    return {
      name: String(t.name),
      language: String(t.language || 'en'),
      category: String(t.category || 'MARKETING').toUpperCase(),
      status: String(t.status || 'APPROVED').toUpperCase(),
      body,
      headerType: comp('HEADER') ? String(comp('HEADER').format || 'TEXT').toUpperCase() : 'NONE',
      header: comp('HEADER')?.text ? String(comp('HEADER').text) : null,
      headerMediaUrl: comp('HEADER')?.example?.header_handle?.[0] ?? null,
      footer: comp('FOOTER')?.text ? String(comp('FOOTER').text) : null,
      buttons: comp('BUTTONS')?.buttons ?? null,
      paramCount: params.size ? Math.max(...params) : 0,
    };
  });
}
