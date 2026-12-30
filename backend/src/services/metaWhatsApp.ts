/**
 * Meta Graph API client (WhatsApp Cloud API) — WhatsApp broadcasts are sent directly from Nexora to Meta.
 *
 *   outgoing → POST graph.facebook.com/{version}/{phone-number-id}/messages
 *   receipts → Meta webhook → /api/v1/webhooks/meta (signed with the app secret)
 *
 * Chatwoot stays the staff inbox (1:1 chats). Credentials are stored encrypted in `settings`
 * (key: integration.meta). Every call is logged in integration_logs (INT-02), never with phone numbers or tokens.
 */
import crypto from 'crypto';
import { prisma } from '../lib/prisma';
import { config } from '../config';
import { decrypt, encrypt } from '../lib/util';
import { badRequest, HttpError } from '../lib/http';
import type { WaFile } from './chatwoot';

const KEY = 'integration.meta';
const GRAPH = 'https://graph.facebook.com';
export const DEFAULT_GRAPH_VERSION = 'v25.0';
export const DEFAULT_HOURLY_LIMIT = 250;

export interface MetaConfig {
  enabled: boolean;
  phoneNumberId: string;
  wabaId: string;
  appId: string;
  accessToken: string;
  appSecret: string;
  verifyToken: string;
  graphVersion: string;
  /** Messages per rolling hour across all broadcasts (Meta's own daily limit applies as well). */
  hourlyLimit: number;
  /** Submit and sync templates with the WhatsApp connection stored in Chatwoot (see services/waTemplates.ts). */
  templatesViaChatwoot: boolean;
}

const dec = (v?: string) => {
  if (!v) return '';
  try {
    return decrypt(v);
  } catch {
    return ''; // encryption key rotated: must be entered again
  }
};

export async function getMetaConfig(): Promise<MetaConfig> {
  const v = ((await prisma.setting.findUnique({ where: { key: KEY } }))?.value ?? {}) as any;
  return {
    enabled: v.enabled ?? false,
    phoneNumberId: v.phoneNumberId ?? '',
    wabaId: v.wabaId ?? '',
    appId: v.appId ?? '',
    accessToken: dec(v.accessTokenEnc),
    appSecret: dec(v.appSecretEnc),
    verifyToken: dec(v.verifyTokenEnc),
    graphVersion: v.graphVersion || DEFAULT_GRAPH_VERSION,
    hourlyLimit: v.hourlyLimit ?? DEFAULT_HOURLY_LIMIT,
    templatesViaChatwoot: v.templatesViaChatwoot ?? false,
  };
}

/** Meta is the broadcast channel when it is switched on and complete. */
export const metaReady = (c: MetaConfig) => Boolean(c.enabled && c.accessToken && c.phoneNumberId && c.wabaId);

export async function saveMetaConfig(input: Partial<MetaConfig>) {
  const cur = ((await prisma.setting.findUnique({ where: { key: KEY } }))?.value ?? {}) as any;
  const { accessToken, appSecret, verifyToken, ...plain } = input;
  const next: any = { ...cur, ...plain };
  if (accessToken) next.accessTokenEnc = encrypt(accessToken);
  if (appSecret) next.appSecretEnc = encrypt(appSecret);
  if (verifyToken) next.verifyTokenEnc = encrypt(verifyToken);
  await prisma.setting.upsert({ where: { key: KEY }, create: { key: KEY, value: next }, update: { value: next } });
  health = null;
}

export const metaWebhookUrl = () => `${config.apiBaseUrl.replace(/\/$/, '')}/api/v1/webhooks/meta`;

export async function publicMetaConfig() {
  const c = await getMetaConfig();
  return {
    enabled: c.enabled, ready: metaReady(c), phoneNumberId: c.phoneNumberId, wabaId: c.wabaId, appId: c.appId, graphVersion: c.graphVersion, hourlyLimit: c.hourlyLimit, templatesViaChatwoot: c.templatesViaChatwoot,
    hasToken: Boolean(c.accessToken), tokenHint: c.accessToken ? `••••${c.accessToken.slice(-4)}` : null, hasAppSecret: Boolean(c.appSecret), hasVerifyToken: Boolean(c.verifyToken),
    webhookUrl: metaWebhookUrl(),
  };
}

// ───────────────────────────── Errors ─────────────────────────────

/**
 * What a broadcast does with an error:
 *  PAUSE      the whole campaign would fail (token, account, payment, template): stop and tell staff
 *  THROTTLE   Meta's rate limit: put the message back and continue in the next run
 *  TRANSIENT  Meta had a temporary problem: retry this recipient later
 *  RECIPIENT  only this message failed
 *  UNKNOWN    no usable answer: the message MAY have been accepted, so it is never resent automatically
 */
export type MetaErrorKind = 'PAUSE' | 'THROTTLE' | 'TRANSIENT' | 'RECIPIENT' | 'UNKNOWN';

const PAUSE = new Set([0, 3, 10, 190, 368, 131005, 131031, 131037, 131042, 131045, 131048, 132000, 132001, 132007, 132015, 132016, 133010]);
const THROTTLE = new Set([4, 613, 80007, 130429]);
const TRANSIENT = new Set([1, 2, 131000, 131016, 131056, 131057, 133004]);
/** Sending again cannot help: not on WhatsApp / cannot receive, or the person stopped marketing messages. */
export const PERMANENT_CODES = [131026, 131050];

const EXPLAIN: Record<number, string> = {
  190: 'The Meta access token is invalid or expired. Create a new permanent token and save it in Settings → WhatsApp',
  10: 'The Meta access token is missing the whatsapp_business_messaging permission',
  368: 'Meta has temporarily blocked this account for policy violations. Check WhatsApp Manager',
  130429: 'Meta’s sending rate limit was reached',
  130472: 'Meta did not deliver this marketing message because the contact is part of an experiment',
  131026: 'This number cannot receive the message (not on WhatsApp, or an old WhatsApp version)',
  131030: 'This number is not in the allowed list of Meta’s test phone number',
  131031: 'The WhatsApp Business account is locked. Check WhatsApp Manager',
  131037: 'The display name of the WhatsApp number is not approved yet',
  131042: 'There is a payment problem with the WhatsApp Business account. Add or fix the payment method in Meta Business settings',
  131045: 'The WhatsApp number is not registered for the Cloud API',
  131047: 'More than 24 hours since this contact’s last message: use an approved template',
  131048: 'Meta is limiting this number because recipients blocked or reported it. Check its quality rating in WhatsApp Manager before continuing',
  131049: 'Meta limits how many marketing messages a person receives and did not deliver this one. Try again after a day or more',
  131050: 'This person has stopped marketing messages from your business on WhatsApp',
  131056: 'Too many messages to this number in a short time',
  132000: 'The number of variables does not match the approved template. Sync templates and check the broadcast',
  132001: 'This template does not exist on WhatsApp in this language, or is not approved. Sync templates',
  132007: 'The template content breaks a WhatsApp policy',
  132012: 'A variable or the header does not match the format of the approved template',
  132015: 'WhatsApp paused this template because of low quality',
  132016: 'WhatsApp disabled this template permanently because of low quality',
  133010: 'The WhatsApp number is not registered for the Cloud API',
};

export function classifyMeta(code: number | null, message = '', subcode?: number, httpStatus?: number): MetaErrorKind {
  if (code == null) return 'UNKNOWN';
  if (PAUSE.has(code) || (code >= 200 && code <= 299)) return 'PAUSE';
  // Wrong phone number ID / no access to it, or an app secret that does not match the token.
  if (code === 100 && (subcode === 33 || /appsecret_proof/i.test(message))) return 'PAUSE';
  if (THROTTLE.has(code) || httpStatus === 429) return 'THROTTLE';
  if (TRANSIENT.has(code)) return 'TRANSIENT';
  return 'RECIPIENT';
}

export function explainMeta(code: number | null, raw: string): string {
  const e = code != null ? EXPLAIN[code] : undefined;
  return e ? `${e} (Meta error ${code})` : code != null ? `${raw} (Meta error ${code})` : raw;
}

export class MetaError extends HttpError {
  constructor(message: string, public metaCode: number | null, public kind: MetaErrorKind) {
    super(502, message, 'META_ERROR');
  }
}

// ───────────────────────────── HTTP ─────────────────────────────

function log(method: string, endpoint: string, status: number | undefined, started: number, error?: string) {
  return prisma.integrationLog.create({ data: { name: 'meta', method, endpoint, status, durationMs: Date.now() - started, error } }).catch(() => undefined);
}

async function graph<T = any>(c: MetaConfig, method: 'GET' | 'POST', path: string, o: { query?: Record<string, string>; json?: unknown; body?: FormData | Uint8Array<ArrayBuffer>; headers?: Record<string, string>; token?: string } = {}): Promise<T> {
  const token = o.token ?? c.accessToken;
  const url = new URL(`${GRAPH}/${c.graphVersion}/${path}`);
  for (const [k, v] of Object.entries(o.query ?? {})) url.searchParams.set(k, v);
  if (c.appSecret) url.searchParams.set('appsecret_proof', crypto.createHmac('sha256', c.appSecret).update(token).digest('hex'));
  const started = Date.now();
  let res: Response;
  let text: string;
  try {
    res = await fetch(url.toString(), {
      method,
      headers: { Authorization: `Bearer ${token}`, ...(o.json !== undefined && { 'Content-Type': 'application/json' }), ...o.headers },
      body: o.json !== undefined ? JSON.stringify(o.json) : o.body,
      signal: AbortSignal.timeout(o.body ? 60_000 : 20_000),
    });
    text = await res.text();
  } catch (e: any) {
    await log(method, path, undefined, started, String(e?.message || e).slice(0, 300));
    throw new MetaError(`No answer from Meta: ${e?.message || e}`, null, 'UNKNOWN');
  }
  let data: any = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    /* not JSON: handled below */
  }
  if (res.ok && data) {
    await log(method, path, res.status, started);
    return data as T;
  }
  const err = data?.error;
  const code = err?.code != null ? Number(err.code) : null;
  const raw = String(err?.error_user_msg || err?.error_data?.details || err?.message || `Meta answered with status ${res.status}`);
  await log(method, path, res.status, started, `code ${code ?? '-'}/${err?.error_subcode ?? '-'} ${err?.type ?? ''} trace ${err?.fbtrace_id ?? '-'}`);
  throw new MetaError(explainMeta(code, raw).slice(0, 500), code, classifyMeta(code, err?.message, err?.error_subcode, res.status));
}

const requireReady = (c: MetaConfig) => {
  if (!metaReady(c)) throw new HttpError(503, 'Direct sending through Meta is switched off or not fully set up (Settings → WhatsApp)', 'INTEGRATION_DISABLED');
};

// ───────────────────────────── Messages ─────────────────────────────

export type MetaButton = { type: string; text?: string; url?: string; path?: string; phone_number?: string };
export interface MetaTemplate {
  name: string;
  language: string;
  params: string[];
  paramNames?: { body?: string[]; header?: string } | null;
  headerParam?: string | null;
  media?: MetaMedia | null;
  buttons?: { index: number; type: 'URL' | 'COPY_CODE'; value: string }[];
}
export type MetaMedia = { type: 'IMAGE' | 'VIDEO' | 'DOCUMENT'; id: string; filename?: string };

/** Meta rejects parameters with new lines, tabs or long runs of spaces. */
const clean = (s: string) => s.replace(/\s+/g, ' ').trim();
const mediaObject = (m: MetaMedia) => ({ id: m.id, ...(m.type === 'DOCUMENT' && { filename: m.filename || 'document.pdf' }) });

export function templatePayload(t: MetaTemplate) {
  const components: any[] = [];
  const text = (v: string, name?: string) => ({ type: 'text', ...(name && { parameter_name: name }), text: clean(v) });
  if (t.media) {
    const type = t.media.type.toLowerCase();
    components.push({ type: 'header', parameters: [{ type, [type]: mediaObject(t.media) }] });
  } else if (t.headerParam) components.push({ type: 'header', parameters: [text(t.headerParam, t.paramNames?.header)] });
  if (t.params.length) components.push({ type: 'body', parameters: t.params.map((p, i) => text(p, t.paramNames?.body?.[i])) });
  for (const b of t.buttons ?? [])
    components.push({ type: 'button', sub_type: b.type.toLowerCase(), index: String(b.index), parameters: [b.type === 'URL' ? { type: 'text', text: clean(b.value) } : { type: 'coupon_code', coupon_code: clean(b.value) }] });
  return { name: t.name, language: { code: t.language }, ...(components.length && { components }) };
}

/**
 * Send one message; returns the WhatsApp message id. `ref` comes back in every status webhook
 * (biz_opaque_callback_data), so a receipt finds its recipient even when our answer from Meta was lost.
 */
export async function sendMeta(c: MetaConfig, p: { phone: string; text?: string; media?: MetaMedia | null; template?: MetaTemplate; ref?: string; replyTo?: string }): Promise<string> {
  requireReady(c);
  let msg: any;
  if (p.template) msg = { type: 'template', template: templatePayload(p.template) };
  else if (p.media) {
    const type = p.media.type.toLowerCase();
    msg = { type, [type]: { ...mediaObject(p.media), ...(p.text && { caption: p.text }) } };
  } else msg = { type: 'text', text: { body: p.text, preview_url: true } };
  const r = await graph(c, 'POST', `${c.phoneNumberId}/messages`, {
    json: { messaging_product: 'whatsapp', recipient_type: 'individual', to: p.phone.replace(/\D/g, ''), ...(p.replyTo && { context: { message_id: p.replyTo } }), ...msg, ...(p.ref && { biz_opaque_callback_data: p.ref }) },
  });
  const id = r.messages?.[0]?.id;
  if (!id) throw new MetaError('Meta did not return a message id', null, 'UNKNOWN');
  return String(id);
}

const MAX_MEDIA: Record<string, number> = { IMAGE: 5, VIDEO: 16, DOCUMENT: 16 };
export function checkMedia(type: string, f: Pick<WaFile, 'mimetype' | 'buffer'>) {
  const ok = type === 'IMAGE' ? ['image/jpeg', 'image/png'] : type === 'VIDEO' ? ['video/mp4', 'video/3gpp'] : ['application/pdf'];
  if (!ok.includes(f.mimetype)) throw badRequest(`WhatsApp needs ${type === 'IMAGE' ? 'a JPG or PNG image' : type === 'VIDEO' ? 'an MP4 video' : 'a PDF'} here, but this link is ${f.mimetype}`);
  if (f.buffer.length > MAX_MEDIA[type] * 1024 * 1024) throw badRequest(`The ${type.toLowerCase()} is larger than WhatsApp’s ${MAX_MEDIA[type]} MB limit`);
}

/** Upload media once and send it by id: faster than a link, and a broken file is found before anyone is messaged. */
export async function uploadMetaMedia(c: MetaConfig, type: string, f: WaFile): Promise<string> {
  requireReady(c);
  checkMedia(type, f);
  const form = new FormData();
  form.append('messaging_product', 'whatsapp');
  form.append('type', f.mimetype);
  form.append('file', new Blob([new Uint8Array(f.buffer)], { type: f.mimetype }), f.originalname);
  return String((await graph(c, 'POST', `${c.phoneNumberId}/media`, { body: form })).id);
}

// ───────────────────────────── Connection ─────────────────────────────

export interface MetaHealth { name: string | null; phone: string | null; quality: string | null; dailyLimit: string | null }

export async function readNumber(c: MetaConfig): Promise<MetaHealth> {
  const n = await graph(c, 'GET', c.phoneNumberId, { query: { fields: 'display_phone_number,verified_name,quality_rating' } });
  // Asked separately: tokens without business access cannot read the limit, which must not fail the check.
  const lim = await graph(c, 'GET', c.phoneNumberId, { query: { fields: 'whatsapp_business_manager_messaging_limit' } }).catch(() => null);
  return { name: n.verified_name ?? null, phone: n.display_phone_number ?? null, quality: n.quality_rating ?? null, dailyLimit: lim?.whatsapp_business_manager_messaging_limit ?? null };
}

let health: { at: number; v: MetaHealth | { error: string } } | null = null;
/** Number, quality and daily limit for the broadcasts page (kept 5 minutes). */
export async function metaHealth(c: MetaConfig) {
  if (!health || Date.now() - health.at > 5 * 60_000) health = { at: Date.now(), v: await readNumber(c).catch((e) => ({ error: String(e.message) })) };
  return health.v;
}

/** Checks token, number, account and whether delivery reports reach Nexora. */
export async function testMetaConnection() {
  const c = await getMetaConfig();
  if (!c.accessToken || !c.phoneNumberId || !c.wabaId) throw badRequest('Save the phone number ID, WhatsApp Business account ID and access token first.');
  const number = await readNumber(c);
  const numbers = await graph(c, 'GET', `${c.wabaId}/phone_numbers`, { query: { fields: 'id', limit: '100' } });
  if (!(numbers.data ?? []).some((x: any) => String(x.id) === c.phoneNumberId)) throw badRequest('This phone number ID does not belong to this WhatsApp Business account ID.');
  const apps = await graph(c, 'GET', `${c.wabaId}/subscribed_apps`);
  const subscribed = Boolean(c.appId) && (apps.data ?? []).some((x: any) => String(x.whatsapp_business_api_data?.id) === c.appId);
  health = null;
  return { ok: true, number, webhookReady: subscribed && Boolean(c.appSecret && c.verifyToken) };
}

/**
 * Point the Meta app's WhatsApp webhook at Nexora and subscribe the app to the account. An app has ONE callback
 * URL, so an app that already reports somewhere else (e.g. the one Chatwoot uses) is refused, never taken over.
 */
export async function subscribeMetaWebhook() {
  const c = await getMetaConfig();
  if (!c.appId || !c.appSecret || !c.verifyToken || !c.accessToken || !c.wabaId) throw badRequest('Save the app ID, app secret, verify token, account ID and access token first.');
  const token = `${c.appId}|${c.appSecret}`;
  const url = metaWebhookUrl();
  const cur = (await graph(c, 'GET', `${c.appId}/subscriptions`, { token })).data?.find((s: any) => s.object === 'whatsapp_business_account');
  if (cur?.callback_url && cur.callback_url !== url) throw new HttpError(409, `This Meta app already sends its WhatsApp events to ${new URL(cur.callback_url).host}. Create a separate Meta app for Nexora, so that the other system (for example Chatwoot) keeps receiving messages.`, 'CONFLICT');
  const fields = [...new Set([...(cur?.fields ?? []).map((f: any) => String(f.name ?? f)), 'messages', 'message_template_status_update'])];
  await graph(c, 'POST', `${c.appId}/subscriptions`, { token, json: { object: 'whatsapp_business_account', callback_url: url, verify_token: c.verifyToken, fields: fields.join(',') } });
  await graph(c, 'POST', `${c.wabaId}/subscribed_apps`);
  return { ok: true };
}

// ───────────────────────────── Templates ─────────────────────────────

const VAR = /\{\{\s*([\w.]+)\s*\}\}/g;
/** Named variables become {{1}}, {{2}}… (what the rest of Nexora uses); their names are kept for sending. */
function numbered(text: string, named: boolean) {
  if (!named) return { text, names: undefined as string[] | undefined };
  const names: string[] = [];
  const out = text.replace(VAR, (_, k) => {
    if (!names.includes(k)) names.push(k);
    return `{{${names.indexOf(k) + 1}}}`;
  });
  return { text: out, names: names.length ? names : undefined };
}

export function mapMetaTemplate(t: any) {
  const comps: any[] = t.components ?? [];
  const comp = (type: string) => comps.find((x) => String(x.type).toUpperCase() === type);
  const named = String(t.parameter_format ?? '').toUpperCase() === 'NAMED';
  const body = numbered(String(comp('BODY')?.text ?? ''), named);
  const header = comp('HEADER');
  const headerType = header ? String(header.format || 'TEXT').toUpperCase() : 'NONE';
  const headerText = numbered(String(header?.text ?? ''), named);
  const n = [...body.text.matchAll(/\{\{\s*(\d+)\s*\}\}/g)].map((m) => Number(m[1]));
  const category = String(t.category || 'MARKETING').toUpperCase();
  return {
    name: String(t.name),
    language: String(t.language),
    category,
    status: String(t.status || 'PENDING').toUpperCase(),
    body: body.text,
    headerType,
    header: headerText.text || null,
    headerMediaUrl: (header?.example?.header_handle?.[0] ?? null) as string | null,
    footer: comp('FOOTER')?.text ? String(comp('FOOTER').text) : null,
    buttons: (comp('BUTTONS')?.buttons ?? null) as MetaButton[] | null,
    paramCount: n.length ? Math.max(...n) : 0,
    paramNames: body.names || headerText.names ? { body: body.names, header: headerText.names?.[0] } : null,
    metaId: t.id ? String(t.id) : null,
    quality: t.quality_score?.score ? String(t.quality_score.score) : null,
    rejectedReason: t.rejected_reason && t.rejected_reason !== 'NONE' ? String(t.rejected_reason) : null,
    /** Layouts a broadcast cannot fill (carousels, offers, location headers, one-time codes). */
    supported: ['NONE', 'TEXT', 'IMAGE', 'VIDEO', 'DOCUMENT'].includes(headerType) && category !== 'AUTHENTICATION' && comps.every((x) => ['HEADER', 'BODY', 'FOOTER', 'BUTTONS'].includes(String(x.type).toUpperCase())),
  };
}

/** Every template of the WhatsApp Business account. */
export async function metaTemplates(c: MetaConfig) {
  requireReady(c);
  const out: ReturnType<typeof mapMetaTemplate>[] = [];
  let after: string | undefined;
  for (let page = 0; page < 50; page++) {
    const r = await graph(c, 'GET', `${c.wabaId}/message_templates`, { query: { fields: 'id,name,language,status,category,parameter_format,components,quality_score,rejected_reason', limit: '100', ...(after && { after }) } });
    out.push(...(r.data ?? []).map(mapMetaTemplate));
    after = r.paging?.next ? r.paging?.cursors?.after : undefined;
    if (!after) return out;
  }
  throw new HttpError(502, 'Too many templates on this WhatsApp account to sync.', 'META_ERROR');
}

/** Headers and buttons may not contain emoji or formatting. */
const plain = (s: string) => clean(s.replace(/[\p{Extended_Pictographic}\u{FE0F}\u{200D}*_~`]/gu, ''));

/** Sends a template to Meta for approval (or again, with changes, after a rejection). */
export async function submitMetaTemplate(
  c: MetaConfig,
  t: { name: string; language: string; category: string; body: string; headerType: string; header: string | null; footer: string | null; buttons: MetaButton[] | null; metaId: string | null; paramCount: number },
  o: { examples: string[]; media?: WaFile; phone: string },
) {
  requireReady(c);
  const body = t.body.trim();
  if (/^\{\{[^}]*\}\}|\{\{[^}]*\}\}$/.test(body)) throw badRequest('WhatsApp does not accept a message that starts or ends with a variable. Add some text before or after it.');
  if (new Set([...body.matchAll(/\{\{\s*(\d+)\s*\}\}/g)].map((m) => m[1])).size !== t.paramCount) throw badRequest('Number the variables without gaps: {{1}}, {{2}}, {{3}}…');
  const components: any[] = [];
  let header = t.header;
  if (t.headerType === 'TEXT' && t.header) {
    header = plain(t.header);
    components.push({ type: 'HEADER', format: 'TEXT', text: header, ...(/\{\{/.test(header) && { example: { header_text: ['Example'] } }) });
  } else if (['IMAGE', 'VIDEO', 'DOCUMENT'].includes(t.headerType)) {
    if (!o.media) throw badRequest(`Add a default ${t.headerType.toLowerCase()} to this template first: WhatsApp reviews it together with the text.`);
    // A connection read from Chatwoot has no app ID: ask Meta which app the token belongs to.
    const appId = c.appId || String((await graph(c, 'GET', 'app', { query: { fields: 'id' } }).catch(() => null))?.id ?? '');
    if (!appId) throw badRequest('Add the Meta app ID in Settings → WhatsApp to submit templates with media.');
    checkMedia(t.headerType, o.media);
    const session = await graph(c, 'POST', `${appId}/uploads`, { query: { file_name: o.media.originalname, file_length: String(o.media.buffer.length), file_type: o.media.mimetype } });
    const up = await graph(c, 'POST', String(session.id), { headers: { Authorization: `OAuth ${c.accessToken}`, file_offset: '0' }, body: new Uint8Array(o.media.buffer) });
    components.push({ type: 'HEADER', format: t.headerType, example: { header_handle: [up.h] } });
  }
  components.push({ type: 'BODY', text: body, ...(t.paramCount && { example: { body_text: [Array.from({ length: t.paramCount }, (_, i) => o.examples[i] || 'Example')] } }) });
  if (t.footer) components.push({ type: 'FOOTER', text: t.footer });
  const site = config.publicAppUrl.replace(/\/$/, '');
  const buttons = t.buttons?.length
    ? t.buttons.map((b) => {
        const { path, ...rest } = b;
        const text = b.text && plain(b.text);
        if (b.type === 'URL') return { ...rest, text, url: b.url || `${site}${path ?? ''}`, ...(b.url && /\{\{/.test(b.url) && { example: [b.url.replace(VAR, 'example')] }) };
        if (b.type === 'PHONE_NUMBER') return { ...rest, text, phone_number: b.phone_number || o.phone.replace(/[^\d+]/g, '') };
        return { ...rest, text };
      })
    : null;
  if (buttons) components.push({ type: 'BUTTONS', buttons });
  const r = t.metaId
    ? await graph(c, 'POST', t.metaId, { json: { category: t.category, components } })
    : await graph(c, 'POST', `${c.wabaId}/message_templates`, { json: { name: t.name, language: t.language, category: t.category, components } });
  return { metaId: String(r.id ?? t.metaId), status: String(r.status ?? 'PENDING').toUpperCase(), category: String(r.category ?? t.category), header, buttons };
}

/** Webhook signature: HMAC-SHA256 of the raw body with the app secret (X-Hub-Signature-256). */
export function validMetaSignature(c: MetaConfig, rawBody: string, signature: string) {
  if (!c.appSecret) return false;
  const a = Buffer.from(`sha256=${crypto.createHmac('sha256', c.appSecret).update(rawBody).digest('hex')}`);
  const b = Buffer.from(signature);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
