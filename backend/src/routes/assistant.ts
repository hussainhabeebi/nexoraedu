/**
 * AI assistant (client document §7 "AI assistant on every screen", §8 governance, §5 policy help), mounted at /assistant:
 *   GET  /assistant/meta                      on/off, example questions, how much of the hourly allowance is left
 *   POST /assistant/ask                       ask in plain language; answered from data the person may see
 *   GET  /assistant/history                   the person's own recent questions
 *   POST /assistant/queries/:id/feedback      "was this helpful?"
 *   GET  /assistant/queries/:id/export        Excel/PDF of a report answer, re-run under current permissions
 *   GET  /assistant/usage                     usage, unanswered questions and feedback (Admin / audit)
 *   GET/POST/PUT /assistant/policies…         HR policy pages / staff handbook (published pages for all staff)
 * The AI only plans; the server runs reports with the user's own permissions. Nothing is changed by the assistant.
 */
import { Router, type Request } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma';
import { atomic } from '../lib/db';
import { ah, badRequest, conflict, forbidden, HttpError, notFound } from '../lib/http';
import { can, userCan } from '../lib/auth';
import { audit } from '../lib/audit';
import { getSettings } from '../lib/settings';
import { isoDate, toCalendarDate, zonedTimeToUtc } from '../lib/caldate';
import { sendTable } from '../lib/exportFormats';
import { aiConfigured } from '../services/chatbot/claude';
import { PAGES, answerPolicy, examplesFor, executeReportPlan, planQuestion } from '../services/assistant';
import { REPORTS } from './dashboard';

const r = Router();
const NOT_STAFF = ['student', 'parent'];
function staffOnly(req: Request) {
  if (!req.user!.roles.some((x) => !NOT_STAFF.includes(x))) throw forbidden('The assistant is for staff.');
}
const pagesFor = (req: Request) => PAGES.filter((p) => !p.perm || p.perm.some((x) => userCan(req, x)));
const reportsFor = (req: Request) => (userCan(req, 'reports:read') ? Object.entries(REPORTS).filter(([, v]) => v.perm.some((p) => userCan(req, p))).map(([key, v]) => ({ key, title: v.title, noDates: !!v.noDates })) : []);

async function limits(req: Request) {
  const s = await getSettings();
  const tz = s.academy.timeZone;
  const dayStart = zonedTimeToUtc(toCalendarDate(new Date(), tz), tz);
  const [mine, all] = await Promise.all([
    prisma.assistantQuery.count({ where: { userId: req.user!.id, createdAt: { gte: new Date(Date.now() - 3600_000) } } }),
    prisma.assistantQuery.count({ where: { createdAt: { gte: dayStart } } }),
  ]);
  return { cfg: s.assistant, tz, leftThisHour: Math.max(0, s.assistant.hourlyLimitPerUser - mine), leftToday: Math.max(0, s.assistant.dailyLimit - all) };
}

r.get('/meta', ah(async (req, res) => {
  staffOnly(req);
  const l = await limits(req);
  res.json({ enabled: l.cfg.enabled && aiConfigured(), configured: aiConfigured(), leftThisHour: l.leftThisHour, examples: examplesFor((p) => userCan(req, p)) });
}));

r.post('/ask', ah(async (req, res) => {
  staffOnly(req);
  const d = z.object({ question: z.string().trim().min(3).max(300), page: z.string().max(120).optional() }).parse(req.body);
  const l = await limits(req);
  if (!l.cfg.enabled) throw badRequest('The assistant is switched off. An administrator can turn it on in Settings.');
  if (!aiConfigured()) throw badRequest('The assistant needs the AI key, which is not configured.');
  if (!l.leftThisHour) throw new HttpError(429, 'You have asked a lot of questions this hour. Please try again a little later.', 'ASSISTANT_LIMIT');
  if (!l.leftToday) throw new HttpError(429, 'The assistant has reached today\'s limit for the academy. It will be back tomorrow.', 'ASSISTANT_LIMIT');
  const today = isoDate(toCalendarDate(new Date(), l.tz));
  const reports = reportsFor(req);
  const pages = pagesFor(req);
  const policies = await prisma.policyPage.findMany({ where: { published: true }, select: { slug: true, title: true, category: true, body: true }, orderBy: { title: 'asc' } });
  const plan = await planQuestion(d.question, today, { reports, pages, policies, page: d.page });

  let out: any = { intent: plan.intent, answerable: false, explanation: plan.explanation };
  let stored: any = { intent: plan.intent };
  let summary = plan.explanation;
  if (plan.intent === 'REPORT' && reports.some((x) => x.key === plan.report)) {
    const ans = await executeReportPlan(req, plan, l.tz, 500);
    stored = { intent: 'REPORT', report: plan.report, from: ans.used.from, to: ans.used.to, filters: plan.filters, sortColumn: plan.sortColumn, sortDescending: plan.sortDescending, limit: plan.limit };
    summary = `${ans.used.rowsMatching} of ${ans.used.rowsInReport} rows in "${ans.title}" (${ans.used.period})${ans.used.filters.length ? ` where ${ans.used.filters.join('; ')}` : ''}`;
    out = { intent: 'REPORT', answerable: true, explanation: plan.explanation, summary, used: ans.used, columns: ans.columns, rows: ans.rows.slice(0, 50), shown: Math.min(50, ans.rows.length) };
  } else if (plan.intent === 'POLICY') {
    const chosen = policies.filter((p) => plan.policySlugs.includes(p.slug)).slice(0, 3);
    if (chosen.length) {
      const a = await answerPolicy(d.question, chosen);
      const sources = chosen.filter((p) => a.sources.includes(p.slug)).map((p) => ({ slug: p.slug, title: p.title }));
      const src = sources.length ? sources : chosen.map((p) => ({ slug: p.slug, title: p.title }));
      stored = { intent: 'POLICY', policySlugs: chosen.map((p) => p.slug), sources: src.map((x) => x.slug) };
      summary = a.answer;
      out = { intent: 'POLICY', answerable: a.answered, answer: a.answer, sources: src, explanation: a.answered ? 'From the published policy pages. The policy page is the final word.' : 'The policy pages do not cover this. Please ask HR.' };
    } else {
      out = { intent: 'POLICY', answerable: false, explanation: policies.length ? 'No published policy page covers this. Please ask HR.' : 'HR has not published any policy pages yet. Please ask HR.' };
    }
  } else if (plan.intent === 'NAVIGATE') {
    const p = pages.find((x) => x.path === plan.pagePath);
    if (p) {
      stored = { intent: 'NAVIGATE', path: p.path };
      out = { intent: 'NAVIGATE', answerable: true, page: { path: p.path, label: p.label }, explanation: plan.explanation };
    } else out = { intent: 'NAVIGATE', answerable: false, explanation: 'That is not something your role can open. Ask your administrator if you need it.' };
  } else if (plan.intent === 'REPORT') {
    out = { intent: 'REPORT', answerable: false, explanation: 'None of the reports you can see answers this.' };
  }
  const q = await atomic(async (tx) => {
    const q = await tx.assistantQuery.create({ data: { userId: req.user!.id, question: d.question, page: d.page ?? null, intent: out.answerable ? out.intent : 'UNANSWERABLE', answerable: !!out.answerable, plan: stored, summary: summary?.slice(0, 1000) ?? null } });
    // Traceable (§8): the question and what the answer used — never the rows.
    await audit(tx, req, 'AI_ASSISTANT', 'assistant_query', q.id, null, { question: d.question, intent: q.intent, used: out.used ?? stored });
    return q;
  });
  res.json({ id: q.id, question: d.question, ...out, leftThisHour: l.leftThisHour - 1 });
}));

r.get('/history', ah(async (req, res) => {
  staffOnly(req);
  const items = await prisma.assistantQuery.findMany({ where: { userId: req.user!.id }, orderBy: { createdAt: 'desc' }, take: 20, select: { id: true, question: true, intent: true, answerable: true, summary: true, helpful: true, createdAt: true, plan: true } });
  res.json({ items });
}));

async function ownQuery(req: Request) {
  const q = await prisma.assistantQuery.findUnique({ where: { id: req.params.id } });
  if (!q || q.userId !== req.user!.id) throw notFound('Question not found');
  return q;
}

r.post('/queries/:id/feedback', ah(async (req, res) => {
  staffOnly(req);
  const q = await ownQuery(req);
  const { helpful } = z.object({ helpful: z.boolean() }).parse(req.body);
  await prisma.assistantQuery.update({ where: { id: q.id }, data: { helpful } });
  res.json({ ok: true });
}));

r.get('/queries/:id/export', ah(async (req, res) => {
  staffOnly(req);
  const q = await ownQuery(req);
  const { format } = z.object({ format: z.enum(['xlsx', 'pdf']) }).parse(req.query);
  const p = q.plan as any;
  if (q.intent !== 'REPORT' || !p?.report) throw badRequest('Only report answers can be exported.');
  const { tz } = await limits(req);
  // Re-run with the user's permissions as they are now (a removed permission removes the export too).
  const ans = await executeReportPlan(req, p, tz, 5000);
  await audit(prisma, req, 'AI_ASSISTANT_EXPORT', 'assistant_query', q.id, null, { report: p.report, format, rows: ans.rows.length });
  return sendTable(res, format, { filename: `answer-${p.report}-${ans.today}`, title: ans.title, subtitle: `Question: ${q.question} · ${ans.used.period}${ans.used.filters.length ? ` · ${ans.used.filters.join('; ')}` : ''}`, rows: ans.rows, columns: ans.columns });
}));

r.get('/usage', can('audit:read', 'settings:manage'), ah(async (_req, res) => {
  const since = new Date(Date.now() - 30 * 864e5);
  const qs = await prisma.assistantQuery.findMany({ where: { createdAt: { gte: since } }, select: { question: true, intent: true, answerable: true, helpful: true, createdAt: true }, orderBy: { createdAt: 'desc' } });
  const by = (k: string) => qs.filter((q) => q.intent === k).length;
  res.json({
    since, total: qs.length, byIntent: { REPORT: by('REPORT'), POLICY: by('POLICY'), NAVIGATE: by('NAVIGATE'), UNANSWERABLE: by('UNANSWERABLE') },
    helpful: qs.filter((q) => q.helpful === true).length, notHelpful: qs.filter((q) => q.helpful === false).length,
    // Questions it could not answer, to see which reports or policy pages are missing.
    unanswered: qs.filter((q) => !q.answerable).slice(0, 30).map((q) => ({ question: q.question, at: q.createdAt })),
  });
}));

// ───────────── Policy pages / staff handbook ─────────────

r.get('/policies', ah(async (req, res) => {
  staffOnly(req);
  const all = userCan(req, 'hr:manage');
  const items = await prisma.policyPage.findMany({ where: all ? {} : { published: true }, select: { id: true, slug: true, title: true, category: true, published: true, version: true, updatedAt: true }, orderBy: [{ category: 'asc' }, { title: 'asc' }] });
  res.json({ items, canEdit: all });
}));

r.get('/policies/:slug', ah(async (req, res) => {
  staffOnly(req);
  const p = await prisma.policyPage.findUnique({ where: { slug: req.params.slug } });
  if (!p || (!p.published && !userCan(req, 'hr:manage'))) throw notFound('Policy page not found');
  const by = p.updatedById ? await prisma.user.findUnique({ where: { id: p.updatedById }, select: { name: true } }) : null;
  res.json({ ...p, updatedBy: by?.name ?? null });
}));

const policyInput = z.object({ title: z.string().trim().min(3).max(120), category: z.string().trim().min(2).max(60), body: z.string().trim().min(10).max(20000), published: z.boolean() });
function slugify(s: string) {
  const parts = s.toLowerCase().split(/[^a-z0-9]/).filter(Boolean);
  return parts.join('-').slice(0, 60) || 'policy';
}

r.post('/policies', can('hr:manage'), ah(async (req, res) => {
  const d = policyInput.parse(req.body);
  const slug = slugify(d.title);
  if (await prisma.policyPage.findUnique({ where: { slug } })) throw conflict('A policy page with this title already exists.');
  const p = await atomic(async (tx) => {
    const p = await tx.policyPage.create({ data: { ...d, slug, updatedById: req.user!.id } });
    await audit(tx, req, 'CREATE', 'policy_page', p.id, null, { slug, title: d.title, published: d.published });
    return p;
  });
  res.status(201).json(p);
}));

r.put('/policies/:slug', can('hr:manage'), ah(async (req, res) => {
  const before = await prisma.policyPage.findUnique({ where: { slug: req.params.slug } });
  if (!before) throw notFound('Policy page not found');
  const d = policyInput.parse(req.body);
  if (d.published && /^TEMPLATE\b/.test(d.body)) throw badRequest('Remove the "TEMPLATE" line and check the text before publishing.');
  const p = await atomic(async (tx) => {
    const p = await tx.policyPage.update({ where: { id: before.id }, data: { ...d, version: before.version + 1, updatedById: req.user!.id } });
    await audit(tx, req, 'UPDATE', 'policy_page', p.id, { title: before.title, body: before.body, published: before.published, version: before.version }, { title: p.title, body: p.body, published: p.published, version: p.version });
    return p;
  });
  res.json(p);
}));

export default r;
