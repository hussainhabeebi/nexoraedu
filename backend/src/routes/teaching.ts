/**
 * Faculty step 3: lesson plans (per batch and subject) and daily work updates (one per teacher per academy day).
 *
 * - Teachers (attendance:mark) work only on their own batches; Academic Managers (academics:manage) on all.
 * - A lesson plan can start from an AI draft (Claude Haiku, syllabus information only); the teacher reviews and saves.
 * - The daily update is pre-filled from the teacher's classes that day (batch, subject, attendance count, the lesson
 *   plan planned for it); the teacher edits and submits it. It can be changed until the end of the next academy day.
 *   Lesson plans linked from an update are marked as taught on that day.
 * - Academic and Admin staff see every teacher's updates for a day, and who had classes but sent no update.
 * Every create, change, AI draft and export is audit-logged; daily updates are never deleted.
 */
import { Router, type Request } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma';
import { ah, badRequest, forbidden, notFound } from '../lib/http';
import { can, userCan } from '../lib/auth';
import { audit } from '../lib/audit';
import { atomic } from '../lib/db';
import { getSettings } from '../lib/settings';
import { batchScopeIds, canAccessBatch } from '../lib/policy';
import { toCsv } from '../lib/util';
import { formatDate, isoDate, parseIsoDate, toCalendarDate, zonedTimeToUtc } from '../lib/caldate';
import { aiConfigured } from '../services/chatbot/claude';
import { draftLessonPlan } from '../services/lessonPlanDraft';

const r = Router();

export async function academyDay() {
  const s = await getSettings();
  const tz = s.academy.timeZone;
  const today = isoDate(toCalendarDate(new Date(), tz));
  const y = new Date(zonedTimeToUtc(parseIsoDate(today)!, tz).getTime() - 12 * 3600_000);
  return { tz, today, yesterday: isoDate(toCalendarDate(y, tz)) };
}
export function dayRange(date: string, tz: string) {
  const c = parseIsoDate(date);
  if (!c) throw badRequest('Use a date in the form YYYY-MM-DD.');
  const from = zonedTimeToUtc(c, tz);
  return { from, to: new Date(from.getTime() + 864e5) };
}

/** The batch exists, the user may work on it, the subject belongs to its course and the module to the subject. */
export async function checkSyllabus(req: Request, batchId: string, subjectId?: string | null, moduleId?: string | null) {
  const batch = await prisma.batch.findUnique({ where: { id: batchId }, select: { id: true, code: true, courseId: true, course: { select: { name: true } } } });
  if (!batch || !(await canAccessBatch(req.user!, batchId))) throw notFound('Batch not found');
  const subject = subjectId ? await prisma.subject.findUnique({ where: { id: subjectId } }) : null;
  if (subjectId && (!subject || subject.courseId !== batch.courseId)) throw badRequest("That subject is not part of this batch's course.");
  const module = moduleId ? await prisma.module.findUnique({ where: { id: moduleId } }) : null;
  if (moduleId && (!module || module.subjectId !== subjectId)) throw badRequest('That module is not part of the subject.');
  return { batch, subject, module };
}

const isManager = (req: Request) => userCan(req, 'academics:manage');

// ── Lesson plans ──

const planInput = z.object({
  batchId: z.string(), subjectId: z.string(), moduleId: z.string().nullable().optional(),
  topic: z.string().trim().min(2).max(200), plannedDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  durationMin: z.coerce.number().int().min(10).max(480).default(60),
  objectives: z.string().max(4000).nullable().optional(), plan: z.string().trim().min(5).max(8000),
  resources: z.string().max(4000).nullable().optional(), homework: z.string().max(4000).nullable().optional(),
  aiDrafted: z.boolean().optional(),
});

r.get('/lesson-plans', can('academics:read', 'attendance:mark'), ah(async (req, res) => {
  const scope = await batchScopeIds(req.user!);
  const where: any = {};
  if (scope) where.batchId = { in: scope };
  if (req.query.batchId) {
    if (scope && !scope.includes(String(req.query.batchId))) throw notFound('Batch not found');
    where.batchId = String(req.query.batchId);
  }
  if (req.query.subjectId) where.subjectId = String(req.query.subjectId);
  if (req.query.status) where.status = String(req.query.status);
  if (req.query.mine === 'true') where.teacherId = req.user!.id;
  const items = await prisma.lessonPlan.findMany({ where, orderBy: [{ plannedDate: 'desc' }, { createdAt: 'desc' }], take: 300 });
  const [batches, subjects, modules, teachers] = await Promise.all([
    prisma.batch.findMany({ where: { id: { in: [...new Set(items.map((i) => i.batchId))] } }, select: { id: true, code: true, name: true } }),
    prisma.subject.findMany({ where: { id: { in: [...new Set(items.map((i) => i.subjectId))] } }, select: { id: true, name: true, code: true } }),
    prisma.module.findMany({ where: { id: { in: items.map((i) => i.moduleId).filter(Boolean) as string[] } }, select: { id: true, name: true } }),
    prisma.user.findMany({ where: { id: { in: [...new Set(items.map((i) => i.teacherId))] } }, select: { id: true, name: true } }),
  ]);
  const by = <T extends { id: string }>(xs: T[], id: string | null) => xs.find((x) => x.id === id) ?? null;
  res.json({ items: items.map((i) => ({ ...i, batch: by(batches, i.batchId), subject: by(subjects, i.subjectId), module: by(modules, i.moduleId), teacher: by(teachers, i.teacherId), canEdit: i.teacherId === req.user!.id || isManager(req) })) });
}));

r.post('/lesson-plans', can('attendance:mark', 'academics:manage'), ah(async (req, res) => {
  const d = planInput.parse(req.body);
  await checkSyllabus(req, d.batchId, d.subjectId, d.moduleId);
  const p = await atomic(async (tx) => {
    const p = await tx.lessonPlan.create({ data: { ...d, moduleId: d.moduleId || null, plannedDate: d.plannedDate || null, aiDrafted: !!d.aiDrafted, teacherId: req.user!.id } });
    await audit(tx, req, 'CREATE', 'lesson_plan', p.id, null, { batchId: d.batchId, subjectId: d.subjectId, topic: d.topic, plannedDate: d.plannedDate, aiDrafted: !!d.aiDrafted });
    return p;
  });
  res.status(201).json(p);
}));

async function ownPlan(req: Request, id: string) {
  const p = await prisma.lessonPlan.findUnique({ where: { id } });
  if (!p || !(await canAccessBatch(req.user!, p.batchId))) throw notFound('Lesson plan not found');
  if (p.teacherId !== req.user!.id && !isManager(req)) throw forbidden('Only the teacher who wrote this plan (or the Academic Manager) can change it.');
  return p;
}

r.patch('/lesson-plans/:id', can('attendance:mark', 'academics:manage'), ah(async (req, res) => {
  const before = await ownPlan(req, req.params.id);
  const d = planInput.partial().extend({ status: z.enum(['PLANNED', 'TAUGHT']).optional(), taughtOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional() }).parse(req.body);
  if (d.batchId || d.subjectId || d.moduleId !== undefined) await checkSyllabus(req, d.batchId ?? before.batchId, d.subjectId ?? before.subjectId, d.moduleId === undefined ? before.moduleId : d.moduleId);
  const { today } = await academyDay();
  const data: any = { ...d };
  if (d.status === 'TAUGHT' && !before.taughtOn && !d.taughtOn) data.taughtOn = today;
  if (d.status === 'PLANNED') data.taughtOn = null;
  const p = await atomic(async (tx) => {
    const p = await tx.lessonPlan.update({ where: { id: before.id }, data });
    await audit(tx, req, 'UPDATE', 'lesson_plan', p.id, { topic: before.topic, status: before.status }, d);
    return p;
  });
  res.json(p);
}));

r.delete('/lesson-plans/:id', can('attendance:mark', 'academics:manage'), ah(async (req, res) => {
  const p = await ownPlan(req, req.params.id);
  if (p.status !== 'PLANNED') throw badRequest('A plan that has been taught is kept as a record and cannot be deleted.');
  if (await prisma.dailyUpdateItem.count({ where: { lessonPlanId: p.id } })) throw badRequest('This plan is used in a daily update and cannot be deleted.');
  await atomic(async (tx) => {
    await tx.lessonPlan.delete({ where: { id: p.id } });
    await audit(tx, req, 'DELETE', 'lesson_plan', p.id, { topic: p.topic, batchId: p.batchId, subjectId: p.subjectId }, null);
  });
  res.json({ ok: true });
}));

// AI draft from the syllabus topic and class duration. Returns text only; nothing is saved until the teacher saves.
r.post('/lesson-plans/draft', can('attendance:mark', 'academics:manage'), ah(async (req, res) => {
  const d = z.object({ batchId: z.string(), subjectId: z.string(), moduleId: z.string().nullable().optional(), topic: z.string().trim().min(2).max(200), durationMin: z.coerce.number().int().min(10).max(480).default(60) }).parse(req.body);
  if (!aiConfigured()) throw badRequest('AI drafting is not available: the AI key is not configured.');
  const { batch, subject, module } = await checkSyllabus(req, d.batchId, d.subjectId, d.moduleId);
  const draft = await draftLessonPlan({ course: batch.course.name, subject: subject!.name, module: module?.name, topic: d.topic, durationMin: d.durationMin });
  await audit(prisma, req, 'AI_DRAFT', 'lesson_plan', null, null, { batchId: d.batchId, subjectId: d.subjectId, topic: d.topic });
  res.json({ ...draft, aiDrafted: true });
}));

/** Batches the user can plan for, with their course's subjects and modules (for the lesson-plan form). */
r.get('/options', can('academics:read', 'attendance:mark'), ah(async (req, res) => {
  const scope = await batchScopeIds(req.user!);
  const batches = await prisma.batch.findMany({
    where: { ...(scope ? { id: { in: scope } } : {}), status: { in: ['PLANNED', 'RUNNING'] } },
    orderBy: { code: 'asc' }, select: { id: true, code: true, name: true, courseId: true },
  });
  const subjects = await prisma.subject.findMany({
    where: { courseId: { in: [...new Set(batches.map((b) => b.courseId))] }, isActive: true }, orderBy: { sequence: 'asc' },
    select: { id: true, name: true, code: true, courseId: true, modules: { where: { isActive: true }, orderBy: { sequence: 'asc' }, select: { id: true, name: true } } },
  });
  res.json({ batches: batches.map((b) => ({ ...b, subjects: subjects.filter((x) => x.courseId === b.courseId) })), aiDraft: aiConfigured() });
}));

// ── Daily work updates ──

/** The teacher's classes on a day, with attendance counts and the lesson plan planned for each (pre-fill). */
r.get('/daily-updates/prefill', can('attendance:mark', 'academics:manage'), ah(async (req, res) => {
  const { tz, today, yesterday } = await academyDay();
  const date = req.query.date ? String(req.query.date) : today;
  const { from, to } = dayRange(date, tz);
  const sessions = await prisma.timetableSession.findMany({ where: { facultyId: req.user!.id, cancelled: false, startsAt: { gte: from, lt: to } }, orderBy: { startsAt: 'asc' }, include: { batch: { select: { id: true, code: true, name: true } } } });
  const [att, subjects, plans, existing] = await Promise.all([
    prisma.attendance.groupBy({ by: ['sessionId', 'status'], where: { sessionId: { in: sessions.map((s) => s.id) } }, _count: true }),
    prisma.subject.findMany({ where: { id: { in: sessions.map((s) => s.subjectId).filter(Boolean) as string[] } }, select: { id: true, name: true } }),
    prisma.lessonPlan.findMany({ where: { teacherId: req.user!.id, batchId: { in: sessions.map((s) => s.batchId) }, OR: [{ plannedDate: date }, { status: 'PLANNED' }] }, orderBy: [{ plannedDate: 'asc' }, { createdAt: 'asc' }] }),
    prisma.dailyUpdate.findUnique({ where: { teacherId_date: { teacherId: req.user!.id, date } }, include: { items: true } }),
  ]);
  const used = new Set<string>();
  const items = sessions.map((s) => {
    const rows = att.filter((a) => a.sessionId === s.id);
    const total = rows.reduce((n, a) => n + a._count, 0);
    const present = rows.filter((a) => a.status === 'PRESENT' || a.status === 'LATE').reduce((n, a) => n + a._count, 0);
    const plan = plans.find((p) => p.batchId === s.batchId && (!s.subjectId || p.subjectId === s.subjectId) && p.plannedDate === date && !used.has(p.id))
      ?? plans.find((p) => p.batchId === s.batchId && (!s.subjectId || p.subjectId === s.subjectId) && p.status === 'PLANNED' && !used.has(p.id));
    if (plan) used.add(plan.id);
    return {
      sessionId: s.id, batchId: s.batchId, batch: s.batch, subjectId: s.subjectId, subject: subjects.find((x) => x.id === s.subjectId) ?? null,
      startsAt: s.startsAt, endsAt: s.endsAt, present: total ? present : null, total: total || null,
      lessonPlanId: plan?.id ?? null, lessonPlanTopic: plan?.topic ?? null,
      workDone: plan ? `Covered: ${plan.topic}` : '',
    };
  });
  res.json({ date, editable: date === today || date === yesterday, existing, items });
}));

const updateInput = z.object({
  summary: z.string().max(4000).nullable().optional(),
  items: z.array(z.object({
    batchId: z.string(), subjectId: z.string().nullable().optional(), sessionId: z.string().nullable().optional(), lessonPlanId: z.string().nullable().optional(),
    workDone: z.string().trim().min(2).max(4000), present: z.number().int().min(0).nullable().optional(), total: z.number().int().min(0).nullable().optional(),
  })).min(1).max(20),
});

// Submit or change the teacher's update for a day (today, or yesterday until the end of today).
r.put('/daily-updates/:date', can('attendance:mark', 'academics:manage'), ah(async (req, res) => {
  const { today, yesterday } = await academyDay();
  const date = req.params.date;
  if (!parseIsoDate(date)) throw badRequest('Use a date in the form YYYY-MM-DD.');
  if (date !== today && date !== yesterday) throw badRequest('A daily update can be written or changed only for today or yesterday.');
  const d = updateInput.parse(req.body);
  for (const it of d.items) {
    await checkSyllabus(req, it.batchId, it.subjectId ?? null, null);
    if (it.sessionId) {
      const s = await prisma.timetableSession.findUnique({ where: { id: it.sessionId }, select: { batchId: true } });
      if (!s || s.batchId !== it.batchId) throw badRequest('A class in the update does not belong to its batch.');
    }
    if (it.lessonPlanId) {
      const p = await prisma.lessonPlan.findUnique({ where: { id: it.lessonPlanId }, select: { batchId: true } });
      if (!p || p.batchId !== it.batchId) throw badRequest('A lesson plan in the update does not belong to its batch.');
    }
  }
  const before = await prisma.dailyUpdate.findUnique({ where: { teacherId_date: { teacherId: req.user!.id, date } }, include: { items: true } });
  const saved = await atomic(async (tx) => {
    let u;
    if (before) {
      await tx.dailyUpdateItem.deleteMany({ where: { updateId: before.id } });
      u = await tx.dailyUpdate.update({ where: { id: before.id }, data: { summary: d.summary ?? null } });
    } else {
      u = await tx.dailyUpdate.create({ data: { teacherId: req.user!.id, date, summary: d.summary ?? null } });
    }
    for (const it of d.items) await tx.dailyUpdateItem.create({ data: { updateId: u.id, batchId: it.batchId, subjectId: it.subjectId ?? null, sessionId: it.sessionId ?? null, lessonPlanId: it.lessonPlanId ?? null, workDone: it.workDone, present: it.present ?? null, total: it.total ?? null } });
    const planIds = d.items.map((i) => i.lessonPlanId).filter(Boolean) as string[];
    if (planIds.length) await tx.lessonPlan.updateMany({ where: { id: { in: planIds }, status: 'PLANNED' }, data: { status: 'TAUGHT', taughtOn: date } });
    await audit(tx, req, before ? 'UPDATE' : 'CREATE', 'daily_update', u.id, before ? { items: before.items.length, summary: before.summary } : null, { date, items: d.items.length, lessonPlans: planIds });
    return u;
  });
  res.status(before ? 200 : 201).json(await prisma.dailyUpdate.findUniqueOrThrow({ where: { id: saved.id }, include: { items: true } }));
}));

r.get('/daily-updates/mine', can('attendance:mark', 'academics:manage'), ah(async (req, res) => {
  const { today } = await academyDay();
  const month = /^\d{4}-\d{2}$/.test(String(req.query.month ?? '')) ? String(req.query.month) : today.slice(0, 7);
  const items = await prisma.dailyUpdate.findMany({ where: { teacherId: req.user!.id, date: { startsWith: month } }, orderBy: { date: 'desc' }, include: { items: true } });
  res.json({ month, items });
}));

/** Every teacher's update for a day, and teachers who had classes (already started) but sent no update. */
export async function dailyUpdatesOverview(date: string) {
  const s = await getSettings();
  const tz = s.academy.timeZone;
  const { from, to } = dayRange(date, tz);
  const [updates, sessions] = await Promise.all([
    prisma.dailyUpdate.findMany({ where: { date }, include: { items: { include: { lessonPlan: { select: { id: true, topic: true } } } } }, orderBy: { submittedAt: 'asc' } }),
    prisma.timetableSession.findMany({ where: { startsAt: { gte: from, lt: to, lte: new Date() }, cancelled: false, facultyId: { not: null } }, select: { facultyId: true } }),
  ]);
  const teacherIds = [...new Set([...updates.map((u) => u.teacherId), ...sessions.map((x) => x.facultyId!)])];
  const batchIds = [...new Set(updates.flatMap((u) => u.items.map((i) => i.batchId)))];
  const subjectIds = [...new Set(updates.flatMap((u) => u.items.map((i) => i.subjectId)).filter(Boolean) as string[])];
  const [teachers, batches, subjects] = await Promise.all([
    prisma.user.findMany({ where: { id: { in: teacherIds } }, select: { id: true, name: true } }),
    prisma.batch.findMany({ where: { id: { in: batchIds } }, select: { id: true, code: true } }),
    prisma.subject.findMany({ where: { id: { in: subjectIds } }, select: { id: true, name: true } }),
  ]);
  const name = (id: string) => teachers.find((t) => t.id === id)?.name ?? '';
  const sent = new Set(updates.map((u) => u.teacherId));
  return {
    date, dateLabel: formatDate(from, tz),
    updates: updates.map((u) => ({
      id: u.id, teacher: { id: u.teacherId, name: name(u.teacherId) }, summary: u.summary, submittedAt: u.submittedAt, updatedAt: u.updatedAt,
      items: u.items.map((i) => ({ ...i, batch: batches.find((b) => b.id === i.batchId) ?? null, subject: subjects.find((x) => x.id === i.subjectId) ?? null })),
    })),
    missing: [...new Set(sessions.map((x) => x.facultyId!))].filter((id) => !sent.has(id)).map((id) => ({ id, name: name(id) })),
  };
}

r.get('/daily-updates', can('academics:read'), ah(async (req, res) => {
  if (await batchScopeIds(req.user!)) throw forbidden('Only Academic and Admin staff can see every teacher\'s updates.');
  const date = req.query.date ? String(req.query.date) : (await academyDay()).today;
  const ov = await dailyUpdatesOverview(date);
  if (req.query.format === 'csv') {
    const rows = [
      ...ov.updates.flatMap((u) => u.items.map((i) => ({ Date: ov.dateLabel, Teacher: u.teacher.name, Batch: i.batch?.code ?? '', Subject: i.subject?.name ?? '', 'Lesson plan': i.lessonPlan?.topic ?? '', 'Work done': i.workDone, Attendance: i.total != null ? `${i.present ?? 0}/${i.total}` : '', Summary: u.summary ?? '' }))),
      ...ov.missing.map((m) => ({ Date: ov.dateLabel, Teacher: m.name, Batch: '', Subject: '', 'Lesson plan': '', 'Work done': 'NO UPDATE', Attendance: '', Summary: '' })),
    ];
    await audit(prisma, req, 'EXPORT', 'daily_update', null, null, { date, rows: rows.length });
    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', `attachment; filename="daily-updates-${date}.csv"`);
    return res.send(toCsv(rows));
  }
  res.json(ov);
}));

export default r;
