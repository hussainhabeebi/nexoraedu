/**
 * Recruitment (client document §5 HR: "Openings, applicants, interview stages — AI: Screen CVs against the job
 * description; draft interview invites"), governed by §8:
 *  - AI only flags and suggests. HR moves every applicant from stage to stage, and each move is kept with the
 *    name of the person who made it.
 *  - The rule-based match (requirements and experience against the CV text) is always available and sends nothing out.
 *  - AI screening reads the CV text with the applicant's name, e-mail addresses and phone numbers masked, and only
 *    when a Super Administrator has recorded the data-privacy review (settings → recruitment.aiCvScreeningEnabled).
 *  - Interview invites are drafted from the job, date, time and place only (the name is filled in on the server);
 *    HR reviews and edits every invite before it is sent, and drafts and sends are in the audit log.
 */
import * as z from 'zod/v4';
import { aiSuggest } from './teachingAi';
import { redact } from './assistant';

export const STAGES = ['APPLIED', 'SCREENING', 'SHORTLISTED', 'INTERVIEW', 'OFFERED', 'HIRED', 'REJECTED', 'WITHDRAWN'] as const;
export type Stage = (typeof STAGES)[number];
export const STAGE_LABELS: Record<Stage, string> = {
  APPLIED: 'Applied', SCREENING: 'Screening', SHORTLISTED: 'Shortlisted', INTERVIEW: 'Interview', OFFERED: 'Offered', HIRED: 'Hired', REJECTED: 'Rejected', WITHDRAWN: 'Withdrawn',
};
export const CLOSED_STAGES: Stage[] = ['HIRED', 'REJECTED', 'WITHDRAWN'];
export const OPENING_STATUSES = ['DRAFT', 'OPEN', 'ON_HOLD', 'CLOSED'] as const;
export const SOURCES = { CAREERS: 'Careers page', REFERRAL: 'Referral', WALK_IN: 'Walk-in', JOB_PORTAL: 'Job portal', OTHER: 'Other' } as const;
export const INTERVIEW_MODES = { IN_PERSON: 'In person', VIDEO: 'Video call', PHONE: 'Phone call' } as const;
export const INTERVIEW_STATUSES = ['SCHEDULED', 'DONE', 'CANCELLED', 'NO_SHOW'] as const;
export const RECOMMENDATIONS = ['HIRE', 'MAYBE', 'NO'] as const;

/** Why a stage change is refused, or null when HR may make it. Notes are required when closing an applicant. */
export function stageChangeProblem(from: string, to: Stage, note: string | null | undefined): string | null {
  if (from === to) return 'The applicant is already at this stage.';
  if (from === 'HIRED') return 'A hired applicant cannot be moved.';
  if ((to === 'REJECTED' || to === 'WITHDRAWN') && !(note ?? '').trim()) return 'Please add a short reason when closing an applicant.';
  return null;
}

// ───────────── Rule-based match (always available, nothing leaves the server) ─────────────

/** Lower-case words of a text (letters, digits and + # . inside words, so "c++", "c#" and "node.js" survive). */
export function words(text: string): string[] {
  if (typeof text !== 'string') return [];
  const s = text.slice(0, 20000).toLowerCase();
  const out: string[] = [];
  let cur = '';
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    const keep = (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c === '+' || c === '#' || (c === '.' && cur.length > 0);
    if (keep) cur += c;
    else { if (cur) out.push(cur.endsWith('.') ? cur.slice(0, -1) : cur); cur = ''; }
  }
  if (cur) out.push(cur.endsWith('.') ? cur.slice(0, -1) : cur);
  return out.filter(Boolean);
}
const STOP = new Set(['and', 'or', 'the', 'of', 'in', 'with', 'for', 'a', 'an', 'to', 'on', 'at', 'as', 'by', 'is', 'be', 'good', 'strong', 'knowledge', 'experience', 'skills', 'skill', 'ability', 'years', 'year']);

export type RequirementMatch = { requirement: string; match: 'YES' | 'PARTIAL' | 'NO' };
export type RuleScreening = {
  score: number | null; fit: 'STRONG' | 'POSSIBLE' | 'WEAK' | 'UNKNOWN';
  required: RequirementMatch[]; niceToHave: RequirementMatch[];
  experience: { years: number | null; minimum: number; meets: boolean | null };
  flags: string[]; reasons: string[]; at: string;
};

function matchRequirement(req: string, hay: Set<string>, hayText: string): RequirementMatch['match'] {
  const phrase = req.trim().toLowerCase();
  if (!phrase) return 'NO';
  if (phrase.length >= 4 && hayText.includes(phrase)) return 'YES';
  const ws = words(phrase).filter((w) => !STOP.has(w));
  if (!ws.length) return 'NO';
  const found = ws.filter((w) => hay.has(w)).length;
  if (found === ws.length) return 'YES';
  return found * 2 >= ws.length ? 'PARTIAL' : 'NO';
}

export type OpeningForScreen = { title: string; description: string; requirements: unknown; niceToHave: unknown; minExperienceYears: number };
export type ApplicantForScreen = { name: string; experienceYears: number | null; currentRole: string | null; skills: string | null; cvText: string | null; coverNote: string | null };
export const listOf = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.trim() !== '').map((x) => x.trim()) : []);

export function ruleScreen(o: OpeningForScreen, a: ApplicantForScreen, extraFlags: string[] = []): RuleScreening {
  const text = [a.currentRole, a.skills, a.cvText, a.coverNote].filter(Boolean).join('\n');
  const hayText = text.slice(0, 20000).toLowerCase();
  const hay = new Set(words(text));
  const required = listOf(o.requirements).map((r) => ({ requirement: r, match: matchRequirement(r, hay, hayText) }));
  const niceToHave = listOf(o.niceToHave).map((r) => ({ requirement: r, match: matchRequirement(r, hay, hayText) }));
  const min = Number(o.minExperienceYears) || 0;
  const years = a.experienceYears == null ? null : Number(a.experienceYears);
  const meets = min <= 0 ? true : years == null ? null : years >= min;
  const frac = (l: RequirementMatch[]) => l.reduce((s, x) => s + (x.match === 'YES' ? 1 : x.match === 'PARTIAL' ? 0.5 : 0), 0) / l.length;

  const parts: [number, number][] = [];
  if (required.length) parts.push([60, frac(required)]);
  if (niceToHave.length) parts.push([20, frac(niceToHave)]);
  if (min > 0 && years != null) parts.push([20, Math.min(1, years / min)]);
  else if (min <= 0 && parts.length) parts.push([20, 1]);
  const score = text.trim() && parts.length ? Math.round((parts.reduce((s, [w, f]) => s + w * f, 0) / parts.reduce((s, [w]) => s + w, 0)) * 100) : null;
  const fit = score == null ? 'UNKNOWN' : score >= 70 ? 'STRONG' : score >= 45 ? 'POSSIBLE' : 'WEAK';

  const flags = [...extraFlags];
  if (!text.trim()) flags.push('No CV text or skills to match — read the CV and screen by hand');
  if (!required.length) flags.push('The opening lists no requirements, so the match is rough');
  const missing = required.filter((r) => r.match === 'NO').map((r) => r.requirement);
  if (missing.length) flags.push(`Not found in the CV: ${missing.join(', ')}`);
  if (meets === false) flags.push(`Experience ${years} years, below the ${min} asked for`);
  if (meets === null) flags.push(`Experience not given (${min} years asked for)`);

  const reasons: string[] = [];
  const yes = required.filter((r) => r.match === 'YES').map((r) => r.requirement);
  const part = required.filter((r) => r.match === 'PARTIAL').map((r) => r.requirement);
  if (required.length) reasons.push(`${yes.length} of ${required.length} requirements found${yes.length ? `: ${yes.join(', ')}` : ''}`);
  if (part.length) reasons.push(`Partly found: ${part.join(', ')}`);
  const nice = niceToHave.filter((r) => r.match !== 'NO').map((r) => r.requirement);
  if (nice.length) reasons.push(`Also has: ${nice.join(', ')}`);
  if (years != null) reasons.push(`${years} years of experience${min > 0 ? ` (${min} asked for)` : ''}`);
  return { score, fit, required, niceToHave, experience: { years, minimum: min, meets }, flags, reasons, at: new Date().toISOString() };
}

// ───────────── AI screening (gated by the data-privacy review) ─────────────

/** Replaces each part of the applicant's name with [name] (case-insensitive, linear scans), then masks contacts. */
export function maskPersonal(text: string, name: string, max = 6000): string {
  if (typeof text !== 'string') return '';
  let out = text.slice(0, max);
  const parts = (typeof name === 'string' ? name.slice(0, 200) : '').split(' ').map((p) => p.trim()).filter((p) => p.length >= 3).slice(0, 6);
  for (const p of parts) {
    const lower = out.toLowerCase(), needle = p.toLowerCase();
    let res = '', i = 0;
    for (;;) {
      const at = lower.indexOf(needle, i);
      if (at < 0) break;
      res += out.slice(i, at) + '[name]';
      i = at + needle.length;
    }
    out = res + out.slice(i);
  }
  return redact(out, max + 200);
}

export const AiScreening = z.object({
  fit: z.enum(['STRONG', 'POSSIBLE', 'WEAK']).describe('How well the CV fits the job description, judged only on skills, qualifications and experience'),
  score: z.number().int().describe('0 to 100'),
  strengths: z.array(z.string()).describe('Up to 5 short points from the CV that match the job'),
  gaps: z.array(z.string()).describe('Up to 5 requirements the CV does not show'),
  questions: z.array(z.string()).describe('Up to 5 interview questions to check the gaps'),
  summary: z.string().describe('Two sentences for HR. This is a suggestion; HR decides'),
});
export type AiScreeningResult = z.infer<typeof AiScreening>;

const SCREEN_SYSTEM = 'You help the HR team of Nexora Academy, a vocational training institute in Kerala, India, screen CVs against a job description. You only suggest; HR decides. Judge only job-related skills, qualifications and experience. Ignore and never mention age, gender, religion, caste, marital status, nationality, health, photos or the name. Never invent facts that are not in the CV.';

export function aiScreen(o: OpeningForScreen, a: ApplicantForScreen) {
  const cv = maskPersonal([a.currentRole && `Current role: ${a.currentRole}`, a.skills && `Skills: ${a.skills}`, a.cvText && `CV:\n${a.cvText}`].filter(Boolean).join('\n'), a.name, 6000);
  const prompt = `JOB: ${o.title.slice(0, 200)}\n${o.description.slice(0, 3000)}\nRequired: ${listOf(o.requirements).join('; ') || '(none listed)'}\nNice to have: ${listOf(o.niceToHave).join('; ') || '(none)'}\nMinimum experience: ${Number(o.minExperienceYears) || 0} years\n\nAPPLICANT (contact details and name removed)\nExperience: ${a.experienceYears ?? 'not given'} years\n${cv || '(no CV text)'}`;
  return aiSuggest('cv screening', AiScreening, prompt, 1200, SCREEN_SYSTEM);
}

// ───────────── Interview invites (HR reviews before sending) ─────────────

export type InviteFacts = { title: string; round: number; scheduledAt: Date; durationMin: number; mode: keyof typeof INTERVIEW_MODES | string; location: string | null; timeZone: string };

export function inviteWhen(at: Date, tz: string) {
  const date = new Intl.DateTimeFormat('en-GB', { timeZone: tz, day: '2-digit', month: '2-digit', year: 'numeric' }).format(at).split('/').join('-');
  const time = new Intl.DateTimeFormat('en-IN', { timeZone: tz, hour: '2-digit', minute: '2-digit', hour12: true }).format(at).toUpperCase();
  return { date, time };
}

function modeLine(f: InviteFacts) {
  if (f.mode === 'VIDEO') return `Mode: Video call${f.location ? ` — ${f.location}` : ' (we will send the link before the interview)'}`;
  if (f.mode === 'PHONE') return 'Mode: Phone call — we will call you on the number you gave us';
  return `Mode: In person${f.location ? ` at ${f.location}` : ' at Nexora Academy'}`;
}

/** The plain template, always available. {name} is filled in by fillName. */
export function ruleInvite(f: InviteFacts) {
  const { date, time } = inviteWhen(f.scheduledAt, f.timeZone);
  const subject = `Interview for ${f.title} at Nexora Academy — ${date}`;
  const body = `Dear {name},

Thank you for applying for the ${f.title} position at Nexora Academy. We would like to invite you to ${f.round > 1 ? `round ${f.round} of the interviews` : 'an interview'}.

Date: ${date}
Time: ${time} (IST)
Duration: about ${f.durationMin} minutes
${modeLine(f)}

Please reply to confirm, or tell us if you need a different time.

Regards,
HR Team, Nexora Academy`;
  return { subject, body };
}

export const InviteDraft = z.object({
  subject: z.string().describe('E-mail subject, at most 90 characters'),
  body: z.string().describe('The e-mail body in plain text. Start with "Dear {name}," exactly; keep {name} as written'),
});

/** AI wording from the job, date, time and place only — no applicant data is sent. */
export async function aiInvite(f: InviteFacts) {
  const { date, time } = inviteWhen(f.scheduledAt, f.timeZone);
  const prompt = `Write a short, warm and professional interview invitation e-mail from the HR team of Nexora Academy.\nJob: ${f.title.slice(0, 200)}\nRound: ${f.round}\nDate: ${date}\nTime: ${time} (IST)\nDuration: about ${f.durationMin} minutes\n${modeLine(f)}\nAsk the applicant to reply to confirm. Use {name} for the applicant's name. Do not add any other facts, names, salaries or documents to bring.`;
  const d = await aiSuggest('interview invite', InviteDraft, prompt, 700);
  let body = d.body.trim();
  // The facts must be in the invite whatever the wording: add them if the draft left the date out.
  if (!body.includes(date)) body += `\n\nDate: ${date}\nTime: ${time} (IST)\n${modeLine(f)}`;
  if (!body.includes('{name}')) body = `Dear {name},\n\n${body}`;
  return { subject: d.subject.trim().slice(0, 150) || ruleInvite(f).subject, body };
}

export const fillName = (text: string, name: string) => text.split('{name}').join(name);
