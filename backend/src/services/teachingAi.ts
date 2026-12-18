/**
 * AI suggestions for teaching work (client document, Faculty modules 3–9). One shared call path:
 *  - Claude Haiku 5.5 only (the same model as the WhatsApp assistant), low effort, structured output.
 *  - Suggest, never decide: the result is returned to the teacher, who edits it; nothing is saved here.
 *  - Syllabus drafts send only course, subject, module, topic, duration or the teacher's own link title and
 *    description — no student or staff data. The remark summary is the one feature that reads student data, and it
 *    stays off until a Super Administrator records that the data-privacy review is done (settings).
 *  - The key comes only from the Worker secret ANTHROPIC_API_KEY. Each call is logged without its content.
 */
import Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import * as z from 'zod/v4';
import { prisma } from '../lib/prisma';
import { badRequest } from '../lib/http';
import { CHATBOT_MODEL, aiConfigured } from './chatbot/claude';

const SYSTEM = 'You help teachers at Nexora Academy, a vocational training institute in Kerala, India. Write practical, concise content in plain English. Do not invent facts about the academy, its fees, staff or students.';

export async function aiSuggest<S extends z.ZodType>(label: string, schema: S, prompt: string, maxTokens = 2000, system = SYSTEM): Promise<z.infer<S>> {
  if (!aiConfigured()) throw badRequest('AI suggestions are not available: the AI key is not configured.');
  const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY!, maxRetries: 1, timeout: 25_000, fetch: (url: any, init?: any) => fetch(url, init) });
  const started = Date.now();
  let status: number | undefined;
  let error: string | undefined;
  try {
    const res = await client.messages.parse({
      model: CHATBOT_MODEL,
      max_tokens: maxTokens,
      output_config: { effort: 'low', format: zodOutputFormat(schema) },
      system,
      messages: [{ role: 'user', content: prompt }],
    });
    status = 200;
    if (res.stop_reason === 'refusal' || !res.parsed_output) throw badRequest('The AI could not make a suggestion for this. Please write it yourself.');
    return res.parsed_output as z.infer<S>;
  } catch (e: any) {
    status = e instanceof Anthropic.APIError ? e.status : status;
    error = (e instanceof Anthropic.APIError ? `Anthropic ${e.status ?? ''} ${e.name}` : String(e?.message ?? e)).slice(0, 300);
    if (e instanceof Anthropic.APIError) throw badRequest('The AI service is busy or unavailable. Please try again in a minute, or write it yourself.');
    // An answer that does not fit the expected shape (e.g. a report the user may not run) is refused, not a crash.
    if (e instanceof Anthropic.AnthropicError) throw badRequest('The AI could not give a usable answer for this. Please rephrase it, or do it yourself.');
    throw e;
  } finally {
    await prisma.integrationLog.create({ data: { name: 'anthropic', method: 'POST', endpoint: `/v1/messages (${label})`, status: status ?? null, durationMs: Date.now() - started, error: error ?? null } }).catch(() => undefined);
  }
}

export type Syllabus = { course: string; subject?: string | null; module?: string | null; topic: string; durationMin?: number | null };
const syllabusText = (s: Syllabus) => [`Course: ${s.course}`, s.subject && `Subject: ${s.subject}`, s.module && `Module: ${s.module}`, `Topic: ${s.topic}`, s.durationMin && `Duration: ${s.durationMin} minutes`].filter(Boolean).join('\n');

export const PracticalSuggestion = z.object({
  aim: z.string().describe('One sentence: what students will be able to do'),
  instructions: z.string().describe('Step-by-step practical exercise, one step per line, fitting the duration'),
  vivaQuestions: z.string().describe('5 short viva questions, one per line'),
});
export const suggestPractical = (s: Syllabus) => aiSuggest('practical suggestion', PracticalSuggestion, `${syllabusText(s)}\n\nSuggest a hands-on practical exercise and viva questions for this topic.`);

export const AssignmentDraft = z.object({
  brief: z.string().describe('The assignment or project brief for students: task, deliverables, constraints'),
  rubric: z.string().describe('Marking rubric: 3-5 criteria with marks, one per line, adding up to the maximum marks'),
});
export const draftAssignment = (s: Syllabus & { kind: 'ASSIGNMENT' | 'PROJECT'; maxMarks: number }) =>
  aiSuggest('assignment draft', AssignmentDraft, `${syllabusText(s)}\nType: ${s.kind === 'PROJECT' ? 'Project' : 'Assignment'}\nMaximum marks: ${s.maxMarks}\n\nDraft the brief and the marking rubric.`);

export const RecordingSummary = z.object({
  summary: z.string().describe('2-3 sentence summary of what the class recording covers'),
  tags: z.array(z.string()).describe('3-6 short topic tags, lowercase'),
});
export const summarizeRecording = (r: { course: string; subject?: string | null; title: string; description?: string | null }) =>
  aiSuggest('recording summary', RecordingSummary, `Course: ${r.course}${r.subject ? `\nSubject: ${r.subject}` : ''}\nRecording title: ${r.title}${r.description ? `\nDescription: ${r.description}` : ''}\n\nWrite a short summary and topic tags based only on the title and description above.`, 800);

export const ActivitySuggestions = z.object({
  activities: z.array(z.object({
    type: z.enum(['DISCUSSION', 'QUIZ', 'GROUP_WORK', 'DEMO', 'PRESENTATION', 'ROLE_PLAY', 'OTHER']),
    title: z.string(),
    description: z.string().describe('How to run it in class, 1-3 sentences'),
  })).describe('3 class activities'),
});
export const suggestActivities = (s: Syllabus) => aiSuggest('activity suggestions', ActivitySuggestions, `${syllabusText(s)}\n\nSuggest 3 class activities matched to this topic.`, 1200);

export const RemarkSummary = z.object({
  summary: z.string().describe('3-5 sentence neutral summary of the remark history'),
  strengths: z.string().describe('Strengths mentioned, one per line, or an empty string'),
  concerns: z.string().describe('Concerns to follow up, one per line, or an empty string'),
});
/** Remarks only (dates, categories, text) — never the student's name, code, contact or any other record. */
export const summarizeRemarks = (remarks: { date: string; category: string; text: string }[]) =>
  aiSuggest('remark summary', RemarkSummary, `Teacher remarks about one student, oldest first:\n${remarks.map((r) => `- ${r.date} [${r.category}] ${r.text}`).join('\n')}\n\nSummarise them for the student's counsellor. Be neutral and factual; do not guess at causes or diagnose.`, 1000);
