/**
 * AI draft of a lesson plan (Faculty step 3, client document: "Draft a plan from syllabus topic and class duration").
 * Suggest, never decide: the draft is shown to the teacher, who edits and saves it; nothing is stored here.
 * Only syllabus information is sent (course, subject, module, topic, duration) — no student or staff data.
 * Same model and safeguards as the WhatsApp assistant: Claude Haiku 5.5 only, key from the Worker secret, call logged
 * without the prompt or the key.
 */
import Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import * as z from 'zod/v4';
import { prisma } from '../lib/prisma';
import { CHATBOT_MODEL } from './chatbot/claude';

export const LessonDraft = z.object({
  objectives: z.string().describe('2-4 learning objectives, one per line'),
  plan: z.string().describe('Class flow with approximate minutes per step, one step per line, fitting the duration'),
  resources: z.string().describe('Materials or tools needed, one per line'),
  homework: z.string().describe('A short practice task, or an empty string'),
});
export type LessonDraft = z.infer<typeof LessonDraft>;

export async function draftLessonPlan(input: { course: string; subject: string; module?: string | null; topic: string; durationMin: number }) {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) throw new Error('ANTHROPIC_API_KEY is not configured');
  const client = new Anthropic({ apiKey, maxRetries: 1, timeout: 25_000, fetch: (url: any, init?: any) => fetch(url, init) });
  const started = Date.now();
  let status: number | undefined;
  let error: string | undefined;
  try {
    const res = await client.messages.parse({
      model: CHATBOT_MODEL,
      max_tokens: 2000,
      output_config: { effort: 'low', format: zodOutputFormat(LessonDraft) },
      system: 'You help teachers at Nexora Academy, a vocational training institute in Kerala, plan one class. Write practical, concise plans in plain English for the given topic and duration. Do not invent facts about the academy, its fees or its students.',
      messages: [{ role: 'user', content: `Course: ${input.course}\nSubject: ${input.subject}${input.module ? `\nModule: ${input.module}` : ''}\nTopic: ${input.topic}\nClass duration: ${input.durationMin} minutes\n\nDraft the lesson plan.` }],
    });
    status = 200;
    if (res.stop_reason === 'refusal' || !res.parsed_output) throw new Error('The AI could not draft this plan. Please write it manually.');
    return res.parsed_output;
  } catch (e: any) {
    status = e instanceof Anthropic.APIError ? e.status : status;
    error = (e instanceof Anthropic.APIError ? `Anthropic ${e.status ?? ''} ${e.name}` : String(e?.message ?? e)).slice(0, 300);
    throw e;
  } finally {
    await prisma.integrationLog.create({ data: { name: 'anthropic', method: 'POST', endpoint: '/v1/messages (lesson plan draft)', status: status ?? null, durationMs: Date.now() - started, error: error ?? null } }).catch(() => undefined);
  }
}
