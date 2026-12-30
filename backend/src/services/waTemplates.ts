/**
 * WhatsApp templates belong to ONE WhatsApp account. When another number is connected, the templates of the earlier
 * one must not be offered: WhatsApp would refuse them (error 132001). Every template row carries the account it is
 * for, and only those of the connected account can be sent.
 */
import { prisma } from '../lib/prisma';
import { badRequest } from '../lib/http';
import { clearCwCache, getChatwootConfig, getInbox } from './chatwoot';
import { getMetaConfig, metaHealth, metaReady, metaTemplates, readNumber, saveMetaConfig, type MetaConfig } from './metaWhatsApp';

/** Key of the connected account: the Meta account when connected directly, else the Chatwoot inbox. */
export async function templateAccount() {
  const m = await getMetaConfig();
  if (metaReady(m)) return `waba:${m.wabaId}`;
  const c = await getChatwootConfig();
  return `inbox:${c.accountId}:${c.inboxId}`;
}

/** Name and number shown to staff, or null when it cannot be read right now. */
export async function connectedNumber(): Promise<{ name: string | null; phone: string | null } | null> {
  try {
    const m = await getMetaConfig();
    if (metaReady(m)) {
      const h: any = await metaHealth(m);
      return h?.phone ? { name: h.name ?? null, phone: h.phone } : null;
    }
    const i = await getInbox();
    return i?.name || i?.phone_number ? { name: i.name ?? null, phone: i.phone_number ?? null } : null;
  } catch {
    return null;
  }
}

/** The connected account's template with this name and language, or null. */
export async function currentTemplate(name: string, language?: string | null) {
  return prisma.waTemplate.findUnique({ where: { account_name_language: { account: await templateAccount(), name, language: language || 'en' } } });
}

/**
 * The WhatsApp connection Chatwoot holds for its inbox (token, number and account), for submitting and syncing
 * templates without a second Meta app. Chatwoot shares it only with an administrator's access token. It is read when
 * needed and never stored, logged or returned: when Chatwoot renews the token, Nexora follows. Broadcasts are not
 * sent with it, because their delivery reports go to Chatwoot's Meta app.
 */
async function chatwootConnection(own: MetaConfig): Promise<MetaConfig | null> {
  const p = (await getInbox())?.provider_config;
  const [accessToken, phoneNumberId, wabaId] = [p?.api_key, p?.phone_number_id, p?.business_account_id].map((v) => String(v ?? '').trim());
  if (!accessToken || !/^\d+$/.test(phoneNumberId) || !/^\d+$/.test(wabaId)) return null;
  return { ...own, enabled: true, accessToken, phoneNumberId, wabaId, appId: '', appSecret: '', verifyToken: '' };
}

/** Connection for submitting and syncing templates: Nexora's own, else Chatwoot's when an administrator chose it, else null. */
export async function templateConnection(): Promise<MetaConfig | null> {
  const own = await getMetaConfig();
  if (metaReady(own)) return own;
  return own.templatesViaChatwoot ? chatwootConnection(own) : null;
}

/** Look for Chatwoot's WhatsApp connection, check that Meta accepts it, and use it for templates from now on. */
export async function detectFromChatwoot() {
  clearCwCache('inbox');
  const c = await chatwootConnection(await getMetaConfig());
  if (!c) throw badRequest('Chatwoot did not share its WhatsApp connection. The Chatwoot access token saved in Nexora must belong to an administrator, and the inbox must be a WhatsApp Cloud inbox.');
  const number = await readNumber(c);
  const templates = (await metaTemplates(c)).length;
  await saveMetaConfig({ templatesViaChatwoot: true });
  return { ok: true, number, templates };
}
