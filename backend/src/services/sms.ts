/**
 * Text messages (SMS), kept behind one function so the provider stays replaceable (client document §7).
 * Choose the provider with the Worker variable SMS_PROVIDER and put its keys in Cloudflare secrets:
 *   twilio  TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, and TWILIO_FROM (a number) or TWILIO_MESSAGING_SERVICE_SID
 *   msg91   MSG91_AUTH_KEY, MSG91_TEMPLATE_ID (a DLT-approved flow template with one variable, ##message##)
 * Indian numbers need DLT registration for business SMS; the template ID must be the approved one.
 * Keys are read only from the environment and never logged.
 */
import { normalizePhone } from '../lib/util';

export type SmsProvider = 'twilio' | 'msg91';

export function smsProvider(): SmsProvider | null {
  const p = String(process.env.SMS_PROVIDER || '').trim().toLowerCase();
  return p === 'twilio' || p === 'msg91' ? p : null;
}

/** Why text messages cannot be sent, or null when they can. */
export function smsProblem(): string | null {
  const raw = String(process.env.SMS_PROVIDER || '').trim();
  if (!raw) return 'No text-message (SMS) provider is set up yet';
  const p = smsProvider();
  if (!p) return `Text provider "${raw.slice(0, 30)}" is not supported (use twilio or msg91)`;
  if (p === 'twilio' && !(process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN && (process.env.TWILIO_FROM || process.env.TWILIO_MESSAGING_SERVICE_SID))) return 'Twilio keys are incomplete';
  if (p === 'msg91' && !(process.env.MSG91_AUTH_KEY && process.env.MSG91_TEMPLATE_ID)) return 'MSG91 keys are incomplete';
  return null;
}
export const smsReady = () => smsProblem() === null;

export async function sendSms(to: string, text: string): Promise<{ id: string }> {
  const problem = smsProblem();
  if (problem) throw Object.assign(new Error(problem), { code: 'INTEGRATION_DISABLED' });
  const phone = normalizePhone(to);
  if (phone.replace(/\D/g, '').length < 10) throw new Error('Not a valid phone number');
  const body = text.slice(0, 1000);
  if (smsProvider() === 'twilio') {
    const sid = process.env.TWILIO_ACCOUNT_SID!;
    const form = new URLSearchParams({ To: phone, Body: body });
    if (process.env.TWILIO_MESSAGING_SERVICE_SID) form.set('MessagingServiceSid', process.env.TWILIO_MESSAGING_SERVICE_SID);
    else form.set('From', process.env.TWILIO_FROM!);
    const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}/Messages.json`, {
      method: 'POST',
      headers: { Authorization: `Basic ${Buffer.from(`${sid}:${process.env.TWILIO_AUTH_TOKEN}`).toString('base64')}`, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form.toString(),
    });
    const j: any = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`Twilio ${res.status}: ${String(j?.message ?? 'error').slice(0, 150)}`);
    return { id: String(j.sid ?? '') };
  }
  const res = await fetch('https://control.msg91.com/api/v5/flow', {
    method: 'POST',
    headers: { authkey: process.env.MSG91_AUTH_KEY!, 'Content-Type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ template_id: process.env.MSG91_TEMPLATE_ID, short_url: '0', recipients: [{ mobiles: phone.replace('+', ''), message: body }] }),
  });
  const j: any = await res.json().catch(() => ({}));
  if (!res.ok || j?.type === 'error') throw new Error(`MSG91 ${res.status}: ${String(j?.message ?? 'error').slice(0, 150)}`);
  return { id: String(j?.message ?? j?.request_id ?? '') };
}
