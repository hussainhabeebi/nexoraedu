/**
 * Recruitment (client document §5 HR, phase 7), mounted at /recruitment. HR and Admin only (hr:read / hr:manage).
 *   GET  /recruitment/meta                               stages, sources, modes; whether AI screening and e-mail are on
 *   GET/POST /recruitment/openings, GET/PUT /openings/:id  job openings (published OPEN ones show on the careers page)
 *   GET  /recruitment/applicants, POST /applicants         applicant list; HR adds a referral or walk-in (CV upload)
 *   GET/PUT /recruitment/applicants/:id                    details (every view is audit-logged), edit details
 *   GET  /recruitment/applicants/:id/cv                    the uploaded CV (audit-logged)
 *   POST /recruitment/applicants/:id/stage                 HR moves the applicant; kept in the stage history
 *   POST /recruitment/applicants/:id/screen                rule match; AI suggestion only after the privacy review
 *   POST /recruitment/applicants/:id/interviews            schedule a round; PUT /interviews/:id feedback or reschedule
 *   POST /recruitment/interviews/:id/invite-draft          draft (template or AI wording) for HR to review
 *   POST /recruitment/interviews/:id/invite-send           HR sends the reviewed invite (e-mail) or records it was sent
 *   GET  /recruitment/export                               applicants in Excel or PDF
 * AI only flags and suggests; every decision is made by a named person (§8).
 */
import { Router, type Request } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma';
import { atomic, type Tx } from '../lib/db';
import { ah, badRequest, conflict, notFound } from '../lib/http';
import { can } from '../lib/auth';
import { audit } from '../lib/audit';
import { getSettings } from '../lib/settings';
import { parseIsoDate } from '../lib/caldate';
import { normalizePhone } from '../lib/util';
import { ddmmyyyy, sendTable } from '../lib/exportFormats';
import { sendStoredFile, upload, verifyUploads } from '../lib/upload';
import { background } from '../lib/background';
import { aiConfigured } from '../services/chatbot/claude';
import { emailProvider, notifyRole, sendEmail } from '../services/notify';
import { EMPLOYMENT_TYPES } from '../services/hr';
import { createUserAccount, newUserSchema } from './admin';
import {
  CLOSED_STAGES, INTERVIEW_MODES, INTERVIEW_STATUSES, OPENING_STATUSES, RECOMMENDATIONS, SOURCES, STAGES, STAGE_LABELS,
  aiInvite, aiScreen, fillName, listOf, ruleInvite, ruleScreen, stageChangeProblem, type Stage,
} from '../services/recruitment';

const r = Router();
const READ = can('hr:read', 'hr:manage');
const MANAGE = can('hr:manage');

const ISO = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD').refine((s) => !!parseIsoDate(s), 'Not a real date');
const phrases = z.array(z.string().trim().min(1).max(120)).max(30);
const dmy = (v: unknown) => String(ddmmyyyy(v instanceof Date ? v.toISOString() : v) ?? '');

// ───────────── Shared: create an applicant (careers page and HR) ─────────────

export const applicantSchema = z.object({
  name: z.string().trim().min(2).max(120),
  email: z.string().trim().email().max(200).optional().or(z.literal('')),
  phone: z.string().trim().min(7).max(20).optional().or(z.literal('')),
  experienceYears: z.number().min(0).max(60).nullable().optional(),
  currentRole: z.string().trim().max(120).optional(),
  skills: z.string().trim().max(2000).optional(),
  cvText: z.string().trim().max(20000).optional(),
  coverNote: z.string().trim().max(2000).optional(),
});
export type ApplicantInput = z.infer<typeof applicantSchema>;

export function parseFormData(req: Request): unknown {
  try {
    return JSON.parse(String(req.body?.data || '{}'));
  } catch {
    throw badRequest('Invalid form data.');
  }
}

/** Creates the applicant with its first stage row and rule screening. `by` is null for the careers page. */
export async function createApplicant(tx: Tx, openingId: string, d: ApplicantInput, file: Express.Multer.File | undefined, o: { source: keyof typeof SOURCES; byId: string | null; consent: boolean }) {
  const opening = await tx.jobOpening.findUnique({ where: { id: openingId } });
  if (!opening) throw notFound('Opening not found');
  const phoneNormalized = d.phone ? normalizePhone(d.phone) : null;
  const dup = phoneNormalized ? await tx.jobApplicant.findFirst({ where: { openingId, phoneNormalized, stage: { notIn: CLOSED_STAGES } }, select: { id: true } }) : null;
  const base = { name: d.name, experienceYears: d.experienceYears ?? null, currentRole: d.currentRole || null, skills: d.skills || null, cvText: d.cvText || null, coverNote: d.coverNote || null };
  const rule = ruleScreen(opening, base, dup ? ['Possible duplicate: the same phone number has an open application for this job'] : []);
  const a = await tx.jobApplicant.create({
    data: {
      openingId, ...base, email: d.email || null, phone: d.phone || null, phoneNormalized, source: o.source, consentAt: o.consent ? new Date() : null,
      cvFile: file?.filename ?? null, cvFileName: file?.originalname?.slice(0, 200) ?? null, screening: { rule } as any, createdById: o.byId,
    },
  });
  await tx.applicantStageChange.create({ data: { applicantId: a.id, fromStage: null, toStage: 'APPLIED', note: SOURCES[o.source], byId: o.byId } });
  return { applicant: a, opening, duplicate: !!dup };
}

// ───────────── Meta ─────────────

r.get('/meta', READ, ah(async (_req, res) => {
  const s = await getSettings();
  const interviewers = await prisma.user.findMany({ where: { isActive: true, roles: { some: { role: { key: { notIn: ['student', 'parent'] } } } } }, select: { id: true, name: true }, orderBy: { name: 'asc' } });
  res.json({
    stages: STAGES.map((value) => ({ value, label: STAGE_LABELS[value], closed: CLOSED_STAGES.includes(value) })),
    openingStatuses: OPENING_STATUSES, sources: Object.entries(SOURCES).map(([value, label]) => ({ value, label })),
    modes: Object.entries(INTERVIEW_MODES).map(([value, label]) => ({ value, label })), interviewStatuses: INTERVIEW_STATUSES, recommendations: RECOMMENDATIONS,
    employmentTypes: Object.entries(EMPLOYMENT_TYPES).map(([value, label]) => ({ value, label })),
    interviewers,
    ai: { configured: aiConfigured(), cvScreening: aiConfigured() && !!s.recruitment.aiCvScreeningEnabled, invites: aiConfigured() },
    emailReady: !!emailProvider(), careersPageEnabled: !!s.recruitment.careersPageEnabled,
  });
}));

// ───────────── Openings ─────────────

// No defaults here: a partial update must not reset fields it does not send. Create fills them in.
const openingFields = z.object({
  title: z.string().trim().min(3).max(150),
  department: z.string().trim().max(100).nullable().optional(),
  location: z.string().trim().max(150).nullable().optional(),
  employmentType: z.enum(Object.keys(EMPLOYMENT_TYPES) as [string, ...string[]]),
  description: z.string().trim().min(10).max(10000),
  requirements: phrases,
  niceToHave: phrases,
  minExperienceYears: z.number().min(0).max(40),
  vacancies: z.number().int().min(1).max(500),
  status: z.enum(OPENING_STATUSES),
  published: z.boolean(),
  closesOn: ISO.nullable().optional(),
});
const OPENING_DEFAULTS = { employmentType: 'FULL_TIME', requirements: [] as string[], niceToHave: [] as string[], minExperienceYears: 0, vacancies: 1, status: 'DRAFT' as const, published: false };
const openingCreate = openingFields.partial().required({ title: true, description: true });
const openingUpdate = openingFields.partial();

async function stageCounts(openingIds: string[]) {
  // D1 allows at most 100 bound parameters, so many openings are counted together and filtered here.
  const rows = await prisma.jobApplicant.groupBy({ by: ['openingId', 'stage'], ...(openingIds.length <= 80 && { where: { openingId: { in: openingIds } } }), _count: { _all: true } });
  const m = new Map<string, Record<string, number>>();
  for (const x of rows) { const c = m.get(x.openingId) ?? {}; c[x.stage] = x._count._all; m.set(x.openingId, c); }
  return m;
}

r.get('/openings', READ, ah(async (req, res) => {
  const status = typeof req.query.status === 'string' && (OPENING_STATUSES as readonly string[]).includes(req.query.status) ? req.query.status : undefined;
  const items = await prisma.jobOpening.findMany({ where: status ? { status } : {}, orderBy: [{ status: 'asc' }, { createdAt: 'desc' }], take: 300 });
  const counts = await stageCounts(items.map((o) => o.id));
  res.json({ items: items.map((o) => { const c = counts.get(o.id) ?? {}; return { ...o, counts: c, total: Object.values(c).reduce((s, n) => s + n, 0), open: Object.entries(c).filter(([k]) => !CLOSED_STAGES.includes(k as Stage)).reduce((s, [, n]) => s + n, 0) }; }) });
}));

r.post('/openings', MANAGE, ah(async (req, res) => {
  const d = { ...OPENING_DEFAULTS, ...openingCreate.parse(req.body) };
  if (d.published && d.status !== 'OPEN') throw badRequest('Only an open opening can be shown on the careers page.');
  const o = await atomic(async (tx) => {
    const o = await tx.jobOpening.create({ data: { ...d, department: d.department || null, location: d.location || null, closesOn: d.closesOn ?? null, createdById: req.user!.id } });
    await audit(tx, req, 'CREATE', 'job_opening', o.id, null, o);
    return o;
  });
  res.status(201).json(o);
}));

r.get('/openings/:id', READ, ah(async (req, res) => {
  const o = await prisma.jobOpening.findUnique({ where: { id: String(req.params.id) } });
  if (!o) throw notFound('Opening not found');
  res.json({ ...o, counts: (await stageCounts([o.id])).get(o.id) ?? {} });
}));

r.put('/openings/:id', MANAGE, ah(async (req, res) => {
  const before = await prisma.jobOpening.findUnique({ where: { id: String(req.params.id) } });
  if (!before) throw notFound('Opening not found');
  const d = openingUpdate.parse(req.body);
  const status = d.status ?? before.status;
  if (d.published && status !== 'OPEN') throw badRequest('Only an open opening can be shown on the careers page.');
  const next = { ...d, ...(status !== 'OPEN' && { published: false }) };
  const o = await atomic(async (tx) => {
    const o = await tx.jobOpening.update({ where: { id: before.id }, data: next });
    await audit(tx, req, 'UPDATE', 'job_opening', o.id, before, o);
    return o;
  });
  res.json(o);
}));

// ───────────── Applicants ─────────────

const listFields = {
  id: true, openingId: true, name: true, experienceYears: true, currentRole: true, source: true, stage: true, stageChangedAt: true, screening: true, createdAt: true, cvFile: true,
  opening: { select: { title: true } },
} as const;
const summarize = (a: any) => {
  const { screening, cvFile, ...rest } = a;
  const s = (screening ?? {}) as any;
  return { ...rest, hasCv: !!cvFile, rule: s.rule ? { score: s.rule.score, fit: s.rule.fit, flags: s.rule.flags?.length ?? 0 } : null, ai: s.ai ? { score: s.ai.score, fit: s.ai.fit } : null };
};

r.get('/applicants', READ, ah(async (req, res) => {
  const q = z.object({ openingId: z.string().max(40).optional(), stage: z.enum(STAGES).optional(), open: z.enum(['1', '0']).optional(), q: z.string().max(100).optional() }).parse(req.query);
  const where: any = {};
  if (q.openingId) where.openingId = q.openingId;
  if (q.stage) where.stage = q.stage;
  else if (q.open === '1') where.stage = { notIn: CLOSED_STAGES };
  if (q.q?.trim()) where.OR = [{ name: { contains: q.q.trim() } }, { currentRole: { contains: q.q.trim() } }, { skills: { contains: q.q.trim() } }];
  const items = await prisma.jobApplicant.findMany({ where, select: listFields, orderBy: { createdAt: 'desc' }, take: 500 });
  res.json({ items: items.map(summarize) });
}));

r.post('/applicants', MANAGE, upload.single('cv'), verifyUploads, ah(async (req, res) => {
  const raw = req.is('multipart/form-data') ? parseFormData(req) : req.body;
  const d = applicantSchema.extend({ openingId: z.string().min(1).max(40), source: z.enum(Object.keys(SOURCES) as [keyof typeof SOURCES, ...(keyof typeof SOURCES)[]]).default('REFERRAL') }).parse(raw);
  if (!d.email && !d.phone) throw badRequest('Give an e-mail address or a phone number.');
  const out = await atomic(async (tx) => {
    const out = await createApplicant(tx, d.openingId, d, req.file, { source: d.source, byId: req.user!.id, consent: false });
    await audit(tx, req, 'CREATE', 'job_applicant', out.applicant.id, null, { openingId: d.openingId, source: d.source, name: d.name });
    return out;
  });
  res.status(201).json({ id: out.applicant.id, duplicate: out.duplicate });
}));

async function loadApplicant(id: string) {
  const a = await prisma.jobApplicant.findUnique({
    where: { id },
    include: { opening: true, stageChanges: { orderBy: { createdAt: 'asc' } }, interviews: { orderBy: { scheduledAt: 'asc' } } },
  });
  if (!a) throw notFound('Applicant not found');
  return a;
}

r.get('/applicants/:id', READ, ah(async (req, res) => {
  const a = await loadApplicant(String(req.params.id));
  // Applicant personal data: every view is in the audit log (client document §5).
  await audit(prisma, req, 'VIEW', 'job_applicant', a.id, null, null);
  const ids = [...new Set([...a.stageChanges.map((x) => x.byId), ...a.interviews.flatMap((i) => [i.inviteSentById, ...listOf(i.interviewers)])].filter((x): x is string => !!x))];
  const users = Object.fromEntries((await prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]));
  const { cvFile, ...rest } = a;
  res.json({ ...rest, hasCv: !!cvFile, users, stageLabel: STAGE_LABELS[a.stage as Stage] ?? a.stage });
}));

r.put('/applicants/:id', MANAGE, ah(async (req, res) => {
  const before = await prisma.jobApplicant.findUnique({ where: { id: String(req.params.id) }, include: { opening: true } });
  if (!before) throw notFound('Applicant not found');
  const d = applicantSchema.partial().extend({ notes: z.string().trim().max(4000).nullable().optional() }).parse(req.body);
  const data: any = { ...d };
  for (const k of ['email', 'phone', 'currentRole', 'skills', 'cvText', 'coverNote'] as const) if (k in d) data[k] = (d as any)[k] || null;
  if ('phone' in d) data.phoneNormalized = d.phone ? normalizePhone(d.phone) : null;
  const merged = { ...before, ...data };
  // Details used for matching changed: refresh the rule match (the AI suggestion, if any, is left as it was).
  const s = (before.screening ?? {}) as any;
  data.screening = { ...s, rule: ruleScreen(before.opening, merged) };
  const a = await atomic(async (tx) => {
    const a = await tx.jobApplicant.update({ where: { id: before.id }, data });
    await audit(tx, req, 'UPDATE', 'job_applicant', a.id, { ...before, opening: undefined, screening: undefined, cvText: before.cvText ? '(cv text)' : null }, { ...d, cvText: d.cvText ? '(cv text)' : undefined });
    return a;
  });
  res.json({ id: a.id });
}));

r.get('/applicants/:id/cv', READ, ah(async (req, res) => {
  const a = await prisma.jobApplicant.findUnique({ where: { id: String(req.params.id) }, select: { id: true, cvFile: true, cvFileName: true } });
  if (!a?.cvFile) throw notFound('No CV uploaded');
  await audit(prisma, req, 'VIEW_CV', 'job_applicant', a.id, null, null);
  const safe = (a.cvFileName || 'cv').split('"').join('').split('\\').join('').slice(0, 120);
  res.setHeader('Content-Disposition', `inline; filename="${safe}"`);
  if (!(await sendStoredFile(res, a.cvFile))) throw notFound('The CV file is missing');
}));

r.post('/applicants/:id/stage', MANAGE, ah(async (req, res) => {
  const d = z.object({ stage: z.enum(STAGES), note: z.string().trim().max(1000).optional() }).parse(req.body);
  const id = String(req.params.id);
  const out = await atomic(async (tx) => {
    await tx.lock(`applicant:${id}`);
    const a = await tx.jobApplicant.findUnique({ where: { id }, include: { opening: { select: { title: true } } } });
    if (!a) throw notFound('Applicant not found');
    const problem = stageChangeProblem(a.stage, d.stage, d.note);
    if (problem) throw (a.stage === d.stage ? conflict(problem) : badRequest(problem));
    const u = await tx.jobApplicant.update({ where: { id }, data: { stage: d.stage, stageChangedAt: new Date() } });
    await tx.applicantStageChange.create({ data: { applicantId: id, fromStage: a.stage, toStage: d.stage, note: d.note || null, byId: req.user!.id } });
    await audit(tx, req, 'STAGE', 'job_applicant', id, { stage: a.stage }, { stage: d.stage, note: d.note || null });
    return u;
  });
  res.json({ id: out.id, stage: out.stage });
}));

r.post('/applicants/:id/screen', MANAGE, ah(async (req, res) => {
  const d = z.object({ ai: z.boolean().default(false) }).parse(req.body ?? {});
  const a = await prisma.jobApplicant.findUnique({ where: { id: String(req.params.id) }, include: { opening: true } });
  if (!a) throw notFound('Applicant not found');
  const s = (a.screening ?? {}) as any;
  const dupFlags = (s.rule?.flags ?? []).filter((f: string) => f.startsWith('Possible duplicate'));
  const next: any = { ...s, rule: ruleScreen(a.opening, a, dupFlags) };
  if (d.ai) {
    if (!(await getSettings()).recruitment.aiCvScreeningEnabled) throw badRequest('AI screening of CVs is off until the data-privacy review is completed. A Super Administrator can turn it on in Settings → Recruitment. The rule-based match is still shown.');
    if (!a.cvText?.trim() && !a.skills?.trim()) throw badRequest('Paste the CV text (or the skills) into the applicant first; the AI reads text, not the uploaded file.');
    const ai = await aiScreen(a.opening, a);
    next.ai = { ...ai, score: Math.max(0, Math.min(100, Math.round(ai.score))), strengths: ai.strengths.slice(0, 5), gaps: ai.gaps.slice(0, 5), questions: ai.questions.slice(0, 5), at: new Date().toISOString(), byId: req.user!.id };
  }
  await atomic(async (tx) => {
    await tx.jobApplicant.update({ where: { id: a.id }, data: { screening: next } });
    await audit(tx, req, d.ai ? 'AI_SCREEN' : 'SCREEN', 'job_applicant', a.id, null, { rule: { score: next.rule.score, fit: next.rule.fit }, ...(d.ai && { ai: { score: next.ai.score, fit: next.ai.fit } }) });
  });
  res.json(next);
}));

// ───────────── Interviews and invites ─────────────

const interviewFields = z.object({
  scheduledAt: z.coerce.date(),
  durationMin: z.number().int().min(10).max(480),
  mode: z.enum(Object.keys(INTERVIEW_MODES) as [keyof typeof INTERVIEW_MODES, ...(keyof typeof INTERVIEW_MODES)[]]),
  location: z.string().trim().max(300).nullable().optional(),
  interviewers: z.array(z.string().max(40)).max(10),
});
const interviewCreate = interviewFields.partial().required({ scheduledAt: true });

r.post('/applicants/:id/interviews', MANAGE, ah(async (req, res) => {
  const p = interviewCreate.parse(req.body);
  const d = { durationMin: 30, mode: 'IN_PERSON' as const, interviewers: [] as string[], ...p };
  if (isNaN(d.scheduledAt.getTime())) throw badRequest('Choose the interview date and time.');
  const id = String(req.params.id);
  const out = await atomic(async (tx) => {
    await tx.lock(`applicant:${id}`);
    const a = await tx.jobApplicant.findUnique({ where: { id }, include: { opening: { select: { title: true } } } });
    if (!a) throw notFound('Applicant not found');
    if (CLOSED_STAGES.includes(a.stage as Stage)) throw badRequest('This applicant is closed.');
    const round = (await tx.applicantInterview.count({ where: { applicantId: id, status: { not: 'CANCELLED' } } })) + 1;
    const iv = await tx.applicantInterview.create({ data: { applicantId: id, round, scheduledAt: d.scheduledAt, durationMin: d.durationMin, mode: d.mode, location: d.location || null, interviewers: d.interviewers, createdById: req.user!.id } });
    // Scheduling an interview is HR's decision to interview: record the stage move with their name.
    if (['APPLIED', 'SCREENING', 'SHORTLISTED'].includes(a.stage)) {
      await tx.jobApplicant.update({ where: { id }, data: { stage: 'INTERVIEW', stageChangedAt: new Date() } });
      await tx.applicantStageChange.create({ data: { applicantId: id, fromStage: a.stage, toStage: 'INTERVIEW', note: `Interview round ${round} scheduled`, byId: req.user!.id } });
    }
    await audit(tx, req, 'CREATE', 'applicant_interview', iv.id, null, iv);
    if (d.interviewers.length) {
      const when = iv.scheduledAt;
      background(() => prisma.notification.createMany({ data: d.interviewers.map((userId) => ({ userId, title: 'Interview scheduled', body: `${a.opening.title}: round ${round} on ${dmy(when)}`, link: `/staff/recruitment?applicant=${id}` })) }));
    }
    return iv;
  });
  res.status(201).json(out);
}));

r.put('/interviews/:id', MANAGE, ah(async (req, res) => {
  const before = await prisma.applicantInterview.findUnique({ where: { id: String(req.params.id) } });
  if (!before) throw notFound('Interview not found');
  const d = interviewFields.partial().extend({
    status: z.enum(INTERVIEW_STATUSES).optional(), feedback: z.string().trim().max(4000).nullable().optional(),
    rating: z.number().int().min(1).max(5).nullable().optional(), recommendation: z.enum(RECOMMENDATIONS).nullable().optional(),
  }).parse(req.body);
  const moved = (!!d.scheduledAt && d.scheduledAt.getTime() !== before.scheduledAt.getTime()) || (!!d.mode && d.mode !== before.mode) || ('location' in d && (d.location || null) !== before.location) || (!!d.durationMin && d.durationMin !== before.durationMin);
  if (before.inviteSentAt && moved) {
    throw badRequest('The invite for this time has been sent. Cancel this round and schedule a new one to change the time or mode.');
  }
  const data: any = { ...d };
  if ('location' in d) data.location = d.location || null;
  // A changed time or place makes the unsent draft stale.
  if (!before.inviteSentAt && moved) Object.assign(data, { inviteSubject: null, inviteBody: null, inviteSource: null });
  const iv = await atomic(async (tx) => {
    const iv = await tx.applicantInterview.update({ where: { id: before.id }, data });
    await audit(tx, req, 'UPDATE', 'applicant_interview', iv.id, before, d);
    return iv;
  });
  res.json(iv);
}));

async function interviewFacts(id: string) {
  const iv = await prisma.applicantInterview.findUnique({ where: { id }, include: { applicant: { include: { opening: { select: { title: true } } } } } });
  if (!iv) throw notFound('Interview not found');
  const tz = (await getSettings()).academy.timeZone || 'Asia/Kolkata';
  return { iv, facts: { title: iv.applicant.opening.title, round: iv.round, scheduledAt: iv.scheduledAt, durationMin: iv.durationMin, mode: iv.mode, location: iv.location, timeZone: tz } };
}

r.post('/interviews/:id/invite-draft', MANAGE, ah(async (req, res) => {
  const d = z.object({ ai: z.boolean().default(false) }).parse(req.body ?? {});
  const { iv, facts } = await interviewFacts(String(req.params.id));
  if (iv.inviteSentAt) throw conflict('The invite has already been sent.');
  if (iv.status !== 'SCHEDULED') throw badRequest('Only a scheduled interview needs an invite.');
  const draft = d.ai ? await aiInvite(facts) : ruleInvite(facts);
  const subject = fillName(draft.subject, iv.applicant.name), body = fillName(draft.body, iv.applicant.name);
  await atomic(async (tx) => {
    await tx.applicantInterview.update({ where: { id: iv.id }, data: { inviteSubject: subject, inviteBody: body, inviteSource: d.ai ? 'AI' : 'RULE' } });
    // AI-drafted messages are in the audit log (client document §8).
    await audit(tx, req, d.ai ? 'AI_DRAFT' : 'DRAFT', 'applicant_interview', iv.id, null, { subject, source: d.ai ? 'AI' : 'RULE' });
  });
  res.json({ subject, body, source: d.ai ? 'AI' : 'RULE', to: iv.applicant.email, emailReady: !!emailProvider() });
}));

r.post('/interviews/:id/invite-send', MANAGE, ah(async (req, res) => {
  const d = z.object({ subject: z.string().trim().min(3).max(200), body: z.string().trim().min(20).max(5000), channel: z.enum(['EMAIL', 'MANUAL']), reviewed: z.literal(true, { message: 'Confirm that you have read the invite before sending.' }) }).parse(req.body);
  const { iv } = await interviewFacts(String(req.params.id));
  if (iv.inviteSentAt) throw conflict('The invite has already been sent.');
  if (iv.status !== 'SCHEDULED') throw badRequest('Only a scheduled interview can get an invite.');
  if (d.body.includes('{name}')) throw badRequest('Replace {name} with the applicant\'s name before sending.');
  if (d.channel === 'EMAIL') {
    if (!iv.applicant.email) throw badRequest('This applicant has no e-mail address. Send the invite yourself and record it as sent.');
    if (!emailProvider()) throw badRequest('E-mail sending is not set up. Send the invite yourself and record it as sent.');
  }
  // Claim the send first so a double click cannot send twice; the trigger keeps a sent invite as it was sent.
  const claimed = await prisma.applicantInterview.updateMany({ where: { id: iv.id, inviteSentAt: null }, data: { inviteSubject: d.subject, inviteBody: d.body, inviteSentAt: new Date(), inviteSentById: req.user!.id, inviteChannel: d.channel } });
  if (!claimed.count) throw conflict('The invite has already been sent.');
  let error: string | null = null;
  if (d.channel === 'EMAIL') {
    try {
      await sendEmail(iv.applicant.email!, d.subject, d.body);
    } catch (e: any) {
      error = String(e?.message ?? e).slice(0, 200);
    }
  }
  await audit(prisma, req, 'INVITE_SENT', 'applicant_interview', iv.id, null, { channel: d.channel, subject: d.subject, source: iv.inviteSource, editedAfterDraft: d.body !== iv.inviteBody, ok: !error, error });
  if (error) {
    // Nothing went out: release the claim so HR can try again or record a manual send (the text stays as reviewed).
    await prisma.applicantInterview.update({ where: { id: iv.id }, data: { inviteSentAt: null, inviteSentById: null, inviteChannel: null } });
    throw badRequest(`The e-mail could not be sent (${error}). Nothing was sent; try again or send it yourself and record it as sent.`);
  }
  res.json({ sent: true, channel: d.channel });
}));

// ───────────── Hired → staff account ─────────────

// Admin creates the staff account for a hired applicant: same rules as Users & roles (activation link, no password,
// privileged roles wait for approval), plus an HR record with the job's employment type and joining date.
r.post('/applicants/:id/create-account', can('users:manage'), ah(async (req, res) => {
  const a = await prisma.jobApplicant.findUnique({ where: { id: String(req.params.id) }, include: { opening: true } });
  if (!a) throw notFound('Applicant not found');
  if (a.stage !== 'HIRED') throw badRequest('Move the applicant to Hired first.');
  if (a.hiredUserId) throw conflict('A staff account has already been created for this applicant.');
  const d = newUserSchema().pick({ username: true, roles: true, departmentId: true, designation: true, joiningDate: true }).extend({ email: z.string().email().optional() }).parse(req.body);
  const email = d.email || a.email;
  if (!email) throw badRequest('Give an e-mail address for the account (the activation link is sent there).');
  const joining = d.joiningDate ?? null;
  const tz = (await getSettings()).academy.timeZone || 'Asia/Kolkata';
  const out = await createUserAccount(req, { name: a.name, email, username: d.username, phone: a.phone ?? undefined, designation: d.designation ?? a.opening.title, departmentId: d.departmentId ?? null, joiningDate: joining, roles: d.roles }, async (tx, userId) => {
    await tx.jobApplicant.update({ where: { id: a.id }, data: { hiredUserId: userId } });
    await tx.staffRecord.create({ data: { userId, employmentType: a.opening.employmentType, contractStart: joining ? new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(joining) : null } });
    await audit(tx, req, 'HIRE_ACCOUNT', 'job_applicant', a.id, null, { userId, roles: d.roles });
  });
  res.status(201).json(out);
}));

// ───────────── Export ─────────────

r.get('/export', READ, ah(async (req, res) => {
  const q = z.object({ format: z.enum(['xlsx', 'pdf']).default('xlsx'), openingId: z.string().max(40).optional() }).parse(req.query);
  const items = await prisma.jobApplicant.findMany({ where: q.openingId ? { openingId: q.openingId } : {}, include: { opening: { select: { title: true } } }, orderBy: [{ openingId: 'asc' }, { createdAt: 'asc' }], take: 5000 });
  await audit(prisma, req, 'EXPORT', 'job_applicant', q.openingId ?? null, null, { format: q.format, rows: items.length });
  const rows = items.map((a) => {
    const s = (a.screening ?? {}) as any;
    return { Opening: a.opening.title, Applicant: a.name, Phone: a.phone ?? '', Email: a.email ?? '', 'Experience (years)': a.experienceYears ?? '', Source: (SOURCES as any)[a.source] ?? a.source, Stage: STAGE_LABELS[a.stage as Stage] ?? a.stage, 'Rule match': s.rule?.score ?? '', 'AI fit (suggestion)': s.ai?.fit ?? '', Applied: dmy(a.createdAt) };
  });
  sendTable(res, q.format, { filename: 'applicants', title: 'Applicants', subtitle: `Exported ${dmy(new Date())}`, rows, columns: ['Opening', 'Applicant', 'Phone', 'Email', 'Experience (years)', 'Source', 'Stage', 'Rule match', 'AI fit (suggestion)', 'Applied'] });
}));

export default r;

/** Notifies HR of a careers-page application (titles only, no applicant details in the notification). */
export const notifyHrOfApplication = (title: string, applicantId: string) =>
  background(async () => {
    await notifyRole('hr_manager', 'New job application', `A new application for ${title}`, `/staff/recruitment?applicant=${applicantId}`);
    await notifyRole('admin', 'New job application', `A new application for ${title}`, `/staff/recruitment?applicant=${applicantId}`);
  });
