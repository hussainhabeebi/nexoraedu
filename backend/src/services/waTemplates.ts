/**
 * WhatsApp templates belong to ONE WhatsApp account. When another number is connected, the templates of the earlier
 * one must not be offered: WhatsApp would refuse them (error 132001). Every template row carries the account it is
 * for, and only those of the connected account can be sent.
 */
import { prisma } from '../lib/prisma';
import { getChatwootConfig, getInbox } from './chatwoot';
import { getMetaConfig, metaHealth, metaReady } from './metaWhatsApp';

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
