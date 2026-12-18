/**
 * AI help for callers (client document §3). Suggest, never decide: drafts and summaries are shown to the caller, who
 * edits them; nothing is sent or saved here.
 *  - Message drafts get only the channel, course name, lead stage and purpose. No name, phone or other lead data is
 *    sent; the draft uses placeholders ({{name}}, {{course}}, {{caller}}) that the server fills in when sending.
 *  - Call-note summaries send the note text and stay off until a Super Administrator records that the data-privacy
 *    review is done (Settings → CRM).
 */
import * as z from 'zod/v4';
import { aiSuggest } from './teachingAi';
import { OBJECTION_KEYS } from './sales';

const SYSTEM = 'You help admission counsellors at Nexora Academy, a vocational training institute in Kerala, India (BVoc, diploma and certificate courses). Write warm, honest, concise messages in plain English. Never invent fees, discounts, scholarships, placement guarantees, dates or facts about the academy.';

export const MessageDraft = z.object({
  subject: z.string().describe('Email subject line (empty for a text message)'),
  body: z.string().describe('Message body using the placeholders {{name}}, {{course}} and {{caller}} where natural'),
});

export function draftMessage(p: { channel: 'EMAIL' | 'TEXT'; course?: string | null; stage?: string | null; purpose: string }) {
  const limit = p.channel === 'TEXT' ? 'one short text message of at most 300 characters, no links' : 'a short email of at most 150 words';
  return aiSuggest('sales message draft', MessageDraft, [
    `Write ${limit} from an admission counsellor to a prospective student.`,
    `Course: ${p.course || 'not chosen yet (use {{course}})'}`,
    `Lead stage: ${p.stage || 'new enquiry'}`,
    `Purpose: ${p.purpose}`,
    'Address the person as {{name}} and sign off as {{caller}}, Nexora Academy. Do not use any other placeholders.',
  ].join('\n'), 700, SYSTEM);
}

export const NoteSummary = z.object({
  summary: z.string().describe('One or two sentences: what was discussed and what happens next'),
  objection: z.enum([...OBJECTION_KEYS, 'NONE']).describe('Main objection raised, or NONE'),
});

export function summarizeNote(note: string) {
  return aiSuggest('call note summary', NoteSummary, `Summarise this counsellor's call note and tag the main objection (FEE, LOAN, DISTANCE, TIMING, COURSE_FIT, PARENTS, OTHER or NONE).\n\nNote:\n${note}`, 400, SYSTEM);
}
