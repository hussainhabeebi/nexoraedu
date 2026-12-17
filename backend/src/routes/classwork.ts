/**
 * Faculty steps 4–6 (client document): practicals, assignments and projects, class recordings, class activities,
 * student remarks and internal marks. Steps 7 (teacher dashboard, Admin teaching report) live in teachingReports.ts.
 *
 * Access: teachers (attendance:mark) work on their own batches only; the Academic Manager (academics:manage) on all.
 * Admin, Management and other academic viewers read. Counsellors read student remarks (remarks:read) for the students
 * they can already see. Every create, change, AI suggestion and export is audit-logged.
 *
 * AI (Claude Haiku) only suggests; the teacher edits and saves. Syllabus suggestions send no personal data. The remark
 * summary reads student remarks, so it stays off until a Super Administrator records the data-privacy review.
 */
import { Router, type Request } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma';
import { ah, badRequest, forbidden, notFound } from '../lib/http';
import { can, userCan } from '../lib/auth';
import { audit } from '../lib/audit';
import { atomic } from '../lib/db';
import { getSettings } from '../lib/settings';
import { batchScopeIds, canAccessBatch, canAccessStudent } from '../lib/policy';
import { formatDate } from '../lib/caldate';
import { toXlsx, XLSX_TYPE } from '../lib/xlsx';
import { createApproval } from '../services/approvals';
import { academyDay, checkSyllabus } from './teaching';
import { draftAssignment, suggestActivities, suggestPractical, summarizeRecording, summarizeRemarks } from '../services/teachingAi';

const r = Router();
const TEACH = ['attendance:mark', 'academics:manage'] as const;
const VIEW = ['academics:read', 'attendance:mark'] as const;
const isManager = (req: Request) => userCan(req, 'academics:manage');
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

/** Batch filter for list endpoints: the user's scope, narrowed to one batch when asked. */
async function batchWhere(req: Request) {
  const scope = await batchScopeIds(req.user!);
  if (req.query.batchId) {
    const id = String(req.query.batchId);
    if (scope && !scope.includes(id)) throw notFound('Batch not found');
    return { batchId: id };
  }
  return scope ? { batchId: { in: scope } } : {};
}

/** Current students of a batch (the roster for practicals and marks). */
export const roster = (batchId: string) =>
  prisma.student.findMany({ where: { batchId, status: { in: ['ADMITTED', 'ACTIVE'] } }, select: { id: true, studentCode: true, fullName: true }, orderBy: { fullName: 'asc' } });

/** Loads a record the user may change: their own, or any in scope for the Academic Manager. */
async function owned<T extends { batchId: string; createdById: string }>(req: Request, rec: T | null, what: string): Promise<T> {
  if (!rec || !(await canAccessBatch(req.user!, rec.batchId))) throw notFound(`${what} not found`);
  if (rec.createdById !== req.user!.id && !isManager(req)) throw forbidden(`Only the teacher who added this ${what.toLowerCase()} (or the Academic Manager) can change it.`);
  return rec;
}

async function names(items: { batchId: string; subjectId?: string | null; createdById?: string }[]) {
  const [batches, subjects, users] = await Promise.all([
    prisma.batch.findMany({ where: { id: { in: [...new Set(items.map((i) => i.batchId))] } }, select: { id: true, code: true, name: true } }),
    prisma.subject.findMany({ where: { id: { in: [...new Set(items.map((i) => i.subjectId).filter(Boolean) as string[])] } }, select: { id: true, name: true } }),
    prisma.user.findMany({ where: { id: { in: [...new Set(items.map((i) => i.createdById).filter(Boolean) as string[])] } }, select: { id: true, name: true } }),
  ]);
  return {
    batch: (id: string) => batches.find((b) => b.id === id) ?? null,
    subject: (id?: string | null) => subjects.find((s) => s.id === id) ?? null,
    user: (id?: string) => users.find((u) => u.id === id) ?? null,
  };
}

const suggestInput = z.object({ batchId: z.string(), subjectId: z.string().nullable().optional(), moduleId: z.string().nullable().optional(), topic: z.string().trim().min(2).max(200), durationMin: z.coerce.number().int().min(10).max(480).optional() });
async function syllabusFor(req: Request, d: z.infer<typeof suggestInput>) {
  const { batch, subject, module } = await checkSyllabus(req, d.batchId, d.subjectId, d.moduleId);
  return { course: batch.course.name, subject: subject?.name, module: module?.name, topic: d.topic, durationMin: d.durationMin };
}

/** Current students of one of the user's batches (pickers on the remarks and marks pages). */
r.get('/roster', can(...VIEW), ah(async (req, res) => {
  if (!req.query.batchId) throw badRequest('Choose a batch.');
  const where = await batchWhere(req);
  res.json({ items: await roster((where as any).batchId) });
}));

// ───────────── Practicals (module 6) ─────────────

const practicalInput = z.object({
  batchId: z.string(), subjectId: z.string().nullable().optional(), title: z.string().trim().min(2).max(200), aim: z.string().max(2000).nullable().optional(),
  instructions: z.string().trim().min(5).max(8000), vivaQuestions: z.string().max(4000).nullable().optional(), scheduledOn: day.nullable().optional(),
  durationMin: z.coerce.number().int().min(10).max(600).default(120), maxMarks: z.coerce.number().int().min(1).max(1000).nullable().optional(), aiDrafted: z.boolean().optional(),
});

r.get('/practicals', can(...VIEW), ah(async (req, res) => {
  const items = await prisma.practical.findMany({ where: await batchWhere(req), orderBy: [{ scheduledOn: 'desc' }, { createdAt: 'desc' }], take: 300, include: { records: { select: { status: true } } } });
  const n = await names(items);
  res.json({ items: items.map(({ records, ...p }) => ({ ...p, batch: n.batch(p.batchId), subject: n.subject(p.subjectId), teacher: n.user(p.createdById), done: records.filter((x) => x.status === 'DONE').length, absent: records.filter((x) => x.status === 'ABSENT').length, canEdit: p.createdById === req.user!.id || isManager(req) })) });
}));

r.post('/practicals', can(...TEACH), ah(async (req, res) => {
  const d = practicalInput.parse(req.body);
  await checkSyllabus(req, d.batchId, d.subjectId, null);
  const p = await atomic(async (tx) => {
    const p = await tx.practical.create({ data: { ...d, subjectId: d.subjectId || null, scheduledOn: d.scheduledOn || null, maxMarks: d.maxMarks ?? null, aiDrafted: !!d.aiDrafted, createdById: req.user!.id } });
    await audit(tx, req, 'CREATE', 'practical', p.id, null, { batchId: d.batchId, title: d.title, aiDrafted: !!d.aiDrafted });
    return p;
  });
  res.status(201).json(p);
}));

r.patch('/practicals/:id', can(...TEACH), ah(async (req, res) => {
  const before = await owned(req, await prisma.practical.findUnique({ where: { id: req.params.id } }), 'Practical');
  const d = practicalInput.omit({ batchId: true }).partial().parse(req.body);
  if (d.subjectId) await checkSyllabus(req, before.batchId, d.subjectId, null);
  if (d.maxMarks != null && (await prisma.practicalRecord.count({ where: { practicalId: before.id, marks: { gt: d.maxMarks } } }))) throw badRequest('Some students already have more marks than the new maximum.');
  const p = await atomic(async (tx) => {
    const p = await tx.practical.update({ where: { id: before.id }, data: d });
    await audit(tx, req, 'UPDATE', 'practical', p.id, { title: before.title, maxMarks: before.maxMarks }, d);
    return p;
  });
  res.json(p);
}));

r.delete('/practicals/:id', can(...TEACH), ah(async (req, res) => {
  const p = await owned(req, await prisma.practical.findUnique({ where: { id: req.params.id } }), 'Practical');
  if (await prisma.practicalRecord.count({ where: { practicalId: p.id, status: { not: 'PENDING' } } })) throw badRequest('Results are already recorded for this practical, so it is kept as a record.');
  await atomic(async (tx) => {
    await tx.practical.delete({ where: { id: p.id } });
    await audit(tx, req, 'DELETE', 'practical', p.id, { title: p.title, batchId: p.batchId }, null);
  });
  res.json({ ok: true });
}));

r.post('/practicals/suggest', can(...TEACH), ah(async (req, res) => {
  const d = suggestInput.parse(req.body);
  const out = await suggestPractical(await syllabusFor(req, d));
  await audit(prisma, req, 'AI_SUGGEST', 'practical', null, null, { batchId: d.batchId, subjectId: d.subjectId, topic: d.topic });
  res.json({ ...out, aiDrafted: true });
}));

r.get('/practicals/:id/records', can(...VIEW), ah(async (req, res) => {
  const p = await prisma.practical.findUnique({ where: { id: req.params.id }, include: { records: true } });
  if (!p || !(await canAccessBatch(req.user!, p.batchId))) throw notFound('Practical not found');
  const students = await roster(p.batchId);
  const extra = p.records.filter((x) => !students.some((s) => s.id === x.studentId)).map((x) => x.studentId);
  const others = extra.length ? await prisma.student.findMany({ where: { id: { in: extra } }, select: { id: true, studentCode: true, fullName: true } }) : [];
  res.json({ practical: p, canEdit: p.createdById === req.user!.id || isManager(req) || userCan(req, 'attendance:mark'), rows: [...students, ...others].map((s) => ({ student: s, record: p.records.find((x) => x.studentId === s.id) ?? null })) });
}));

r.put('/practicals/:id/records', can(...TEACH), ah(async (req, res) => {
  const p = await prisma.practical.findUnique({ where: { id: req.params.id } });
  if (!p || !(await canAccessBatch(req.user!, p.batchId))) throw notFound('Practical not found');
  const d = z.object({ records: z.array(z.object({ studentId: z.string(), status: z.enum(['DONE', 'ABSENT', 'PENDING']), marks: z.number().min(0).nullable().optional(), remarks: z.string().max(1000).nullable().optional() })).min(1).max(500) }).parse(req.body);
  const ids = new Set((await roster(p.batchId)).map((s) => s.id));
  for (const x of d.records) {
    if (!ids.has(x.studentId)) throw badRequest('A student in the list is not in this batch.');
    if (x.marks != null && (p.maxMarks == null || x.marks > p.maxMarks)) throw badRequest(p.maxMarks == null ? 'This practical has no maximum marks; set one before entering marks.' : `Marks cannot exceed ${p.maxMarks}.`);
    if (x.status === 'ABSENT' && x.marks != null) throw badRequest('An absent student cannot have marks.');
  }
  await atomic(async (tx) => {
    for (const x of d.records) {
      const data = { status: x.status, marks: x.marks ?? null, remarks: x.remarks ?? null, recordedById: req.user!.id };
      await tx.practicalRecord.upsert({ where: { practicalId_studentId: { practicalId: p.id, studentId: x.studentId } }, create: { practicalId: p.id, studentId: x.studentId, ...data }, update: data });
    }
    await audit(tx, req, 'RECORD', 'practical', p.id, null, { students: d.records.length, done: d.records.filter((x) => x.status === 'DONE').length });
  });
  res.json({ ok: true });
}));

// ───────────── Assignments and projects (module 7) ─────────────
// Create, list and grade stay in /academics/assignments (existing); these add the AI draft and the late/missing tracker.

r.post('/assignments/draft', can(...TEACH, 'materials:manage'), ah(async (req, res) => {
  const d = suggestInput.extend({ kind: z.enum(['ASSIGNMENT', 'PROJECT']).default('ASSIGNMENT'), maxMarks: z.coerce.number().int().min(1).max(1000).default(100) }).parse(req.body);
  const out = await draftAssignment({ ...(await syllabusFor(req, d)), kind: d.kind, maxMarks: d.maxMarks });
  await audit(prisma, req, 'AI_DRAFT', 'assignment', null, null, { batchId: d.batchId, subjectId: d.subjectId, topic: d.topic, kind: d.kind });
  res.json({ ...out, aiDrafted: true });
}));

/** Every current student of the batch: submitted on time, late, missing (due date passed) or not yet due. */
export async function assignmentTracker(assignmentId: string) {
  const a = await prisma.assignment.findUnique({ where: { id: assignmentId }, include: { submissions: true } });
  if (!a) return null;
  const students = await roster(a.batchId);
  const now = Date.now();
  const rows = students.map((s) => {
    const sub = a.submissions.find((x) => x.studentId === s.id) ?? null;
    const state = sub ? (sub.late || sub.submittedAt.getTime() > a.dueAt.getTime() ? 'LATE' : 'ON_TIME') : a.dueAt.getTime() < now ? 'MISSING' : 'NOT_DUE';
    return { student: s, submission: sub, state };
  });
  const count = (k: string) => rows.filter((x) => x.state === k).length;
  return { assignment: a, rows, summary: { students: rows.length, onTime: count('ON_TIME'), late: count('LATE'), missing: count('MISSING'), notDue: count('NOT_DUE'), ungraded: a.submissions.filter((x) => x.marks == null).length } };
}

r.get('/assignments/:id/tracker', can(...VIEW, 'materials:manage'), ah(async (req, res) => {
  const a = await prisma.assignment.findUnique({ where: { id: req.params.id }, select: { batchId: true } });
  if (!a || !(await canAccessBatch(req.user!, a.batchId))) throw notFound('Assignment not found');
  res.json(await assignmentTracker(req.params.id));
}));

/** Late and missing submissions across the user's batches (assignments due in the last 30 days). */
r.get('/assignments/flags', can(...VIEW, 'materials:manage'), ah(async (req, res) => {
  const where = await batchWhere(req);
  const list = await prisma.assignment.findMany({ where: { ...where, dueAt: { gte: new Date(Date.now() - 30 * 864e5), lte: new Date() } }, orderBy: { dueAt: 'desc' }, select: { id: true } });
  const items = [];
  for (const a of list) {
    const t = (await assignmentTracker(a.id))!;
    if (t.summary.missing || t.summary.late) items.push({ id: a.id, title: t.assignment.title, kind: t.assignment.kind, batchId: t.assignment.batchId, dueAt: t.assignment.dueAt, ...t.summary, missingStudents: t.rows.filter((x) => x.state === 'MISSING').map((x) => x.student) });
  }
  const n = await names(items);
  res.json({ items: items.map((i) => ({ ...i, batch: n.batch(i.batchId) })) });
}));

// ───────────── Class recordings (module 3): links only ─────────────

const recordingInput = z.object({
  batchId: z.string(), subjectId: z.string().nullable().optional(), sessionId: z.string().nullable().optional(), title: z.string().trim().min(2).max(200),
  url: z.string().url().max(2000).refine((u) => /^https:\/\//i.test(u), 'Use an https:// link'), description: z.string().max(4000).nullable().optional(), recordedOn: day,
  summary: z.string().max(2000).nullable().optional(), tags: z.array(z.string().trim().min(1).max(40)).max(10).optional(), aiSummarized: z.boolean().optional(),
});

r.get('/recordings', can(...VIEW), ah(async (req, res) => {
  const where: any = await batchWhere(req);
  if (req.query.q) where.OR = [{ title: { contains: String(req.query.q) } }, { tags: { contains: String(req.query.q).toLowerCase() } }];
  const items = await prisma.classRecording.findMany({ where, orderBy: [{ recordedOn: 'desc' }, { createdAt: 'desc' }], take: 300 });
  const n = await names(items);
  res.json({ items: items.map((x) => ({ ...x, tags: x.tags ? x.tags.split(',') : [], batch: n.batch(x.batchId), subject: n.subject(x.subjectId), teacher: n.user(x.createdById), canEdit: x.createdById === req.user!.id || isManager(req) })) });
}));

r.post('/recordings', can(...TEACH), ah(async (req, res) => {
  const d = recordingInput.parse(req.body);
  await checkSyllabus(req, d.batchId, d.subjectId, null);
  if (d.sessionId && (await prisma.timetableSession.findUnique({ where: { id: d.sessionId }, select: { batchId: true } }))?.batchId !== d.batchId) throw badRequest('That class is not part of this batch.');
  const x = await atomic(async (tx) => {
    const x = await tx.classRecording.create({ data: { ...d, subjectId: d.subjectId || null, sessionId: d.sessionId || null, tags: d.tags?.length ? d.tags.map((t) => t.toLowerCase().replace(/,/g, ' ')).join(',') : null, aiSummarized: !!d.aiSummarized, createdById: req.user!.id } });
    await audit(tx, req, 'CREATE', 'class_recording', x.id, null, { batchId: d.batchId, title: d.title, aiSummarized: !!d.aiSummarized });
    return x;
  });
  res.status(201).json(x);
}));

r.delete('/recordings/:id', can(...TEACH), ah(async (req, res) => {
  const x = await owned(req, await prisma.classRecording.findUnique({ where: { id: req.params.id } }), 'Recording');
  await atomic(async (tx) => {
    await tx.classRecording.delete({ where: { id: x.id } });
    await audit(tx, req, 'DELETE', 'class_recording', x.id, { title: x.title, url: x.url, batchId: x.batchId }, null);
  });
  res.json({ ok: true });
}));

r.post('/recordings/summarize', can(...TEACH), ah(async (req, res) => {
  const d = z.object({ batchId: z.string(), subjectId: z.string().nullable().optional(), title: z.string().trim().min(2).max(200), description: z.string().max(4000).nullable().optional() }).parse(req.body);
  const { batch, subject } = await checkSyllabus(req, d.batchId, d.subjectId, null);
  const out = await summarizeRecording({ course: batch.course.name, subject: subject?.name, title: d.title, description: d.description });
  await audit(prisma, req, 'AI_SUMMARY', 'class_recording', null, null, { batchId: d.batchId, title: d.title });
  res.json({ summary: out.summary, tags: out.tags.slice(0, 6).map((t) => t.toLowerCase().slice(0, 40)), aiSummarized: true });
}));

// ───────────── Class activities (module 8) ─────────────

const ACTIVITY_TYPES = ['DISCUSSION', 'QUIZ', 'GROUP_WORK', 'DEMO', 'PRESENTATION', 'ROLE_PLAY', 'OTHER'] as const;
const activityInput = z.object({
  batchId: z.string(), subjectId: z.string().nullable().optional(), sessionId: z.string().nullable().optional(), date: day,
  type: z.enum(ACTIVITY_TYPES), title: z.string().trim().min(2).max(200), description: z.string().max(4000).nullable().optional(), aiSuggested: z.boolean().optional(),
});

r.get('/activities', can(...VIEW), ah(async (req, res) => {
  const where: any = await batchWhere(req);
  if (req.query.date) where.date = String(req.query.date);
  const items = await prisma.classActivity.findMany({ where, orderBy: [{ date: 'desc' }, { createdAt: 'desc' }], take: 300 });
  const n = await names(items);
  res.json({ items: items.map((x) => ({ ...x, batch: n.batch(x.batchId), subject: n.subject(x.subjectId), teacher: n.user(x.createdById), canEdit: x.createdById === req.user!.id || isManager(req) })) });
}));

r.post('/activities', can(...TEACH), ah(async (req, res) => {
  const d = activityInput.parse(req.body);
  await checkSyllabus(req, d.batchId, d.subjectId, null);
  const { today } = await academyDay();
  if (d.date > today) throw badRequest('Activities are logged for classes that have taken place (today or earlier).');
  if (d.sessionId && (await prisma.timetableSession.findUnique({ where: { id: d.sessionId }, select: { batchId: true } }))?.batchId !== d.batchId) throw badRequest('That class is not part of this batch.');
  const x = await atomic(async (tx) => {
    const x = await tx.classActivity.create({ data: { ...d, subjectId: d.subjectId || null, sessionId: d.sessionId || null, aiSuggested: !!d.aiSuggested, createdById: req.user!.id } });
    await audit(tx, req, 'CREATE', 'class_activity', x.id, null, { batchId: d.batchId, date: d.date, type: d.type, title: d.title, aiSuggested: !!d.aiSuggested });
    return x;
  });
  res.status(201).json(x);
}));

r.delete('/activities/:id', can(...TEACH), ah(async (req, res) => {
  const x = await owned(req, await prisma.classActivity.findUnique({ where: { id: req.params.id } }), 'Activity');
  await atomic(async (tx) => {
    await tx.classActivity.delete({ where: { id: x.id } });
    await audit(tx, req, 'DELETE', 'class_activity', x.id, { title: x.title, date: x.date, batchId: x.batchId }, null);
  });
  res.json({ ok: true });
}));

r.post('/activities/suggest', can(...TEACH), ah(async (req, res) => {
  const d = suggestInput.parse(req.body);
  const out = await suggestActivities(await syllabusFor(req, d));
  await audit(prisma, req, 'AI_SUGGEST', 'class_activity', null, null, { batchId: d.batchId, subjectId: d.subjectId, topic: d.topic });
  res.json({ activities: out.activities.slice(0, 5) });
}));

// ───────────── Student remarks (module 9): counsellor read-only ─────────────

const REMARK_READ = ['remarks:read', 'attendance:mark', 'academics:manage', 'students:manage'] as const;
const REMARK_CATEGORIES = ['ACADEMIC', 'BEHAVIOUR', 'ATTENDANCE', 'GENERAL'] as const;

async function withAuthors<T extends { authorId: string; batchId: string | null }>(items: T[]) {
  const [users, batches] = await Promise.all([
    prisma.user.findMany({ where: { id: { in: [...new Set(items.map((i) => i.authorId))] } }, select: { id: true, name: true } }),
    prisma.batch.findMany({ where: { id: { in: [...new Set(items.map((i) => i.batchId).filter(Boolean) as string[])] } }, select: { id: true, code: true } }),
  ]);
  return items.map((i) => ({ ...i, author: users.find((u) => u.id === i.authorId) ?? null, batch: batches.find((b) => b.id === i.batchId) ?? null }));
}

r.get('/remarks', can(...REMARK_READ), ah(async (req, res) => {
  if (req.query.studentId) {
    const studentId = String(req.query.studentId);
    if (!(await canAccessStudent(req.user!, studentId))) throw notFound('Student not found');
    const items = await prisma.studentRemark.findMany({ where: { studentId }, orderBy: { createdAt: 'desc' }, take: 200 });
    const s = await getSettings();
    return res.json({ items: await withAuthors(items), canWrite: TEACH.some((p) => userCan(req, p)), aiSummary: !!s.academics.aiStudentDataEnabled });
  }
  if (!req.query.batchId) throw badRequest('Choose a batch or a student.');
  if (!TEACH.some((p) => userCan(req, p)) && !userCan(req, 'students:manage')) throw forbidden('Open a student to read their remarks.');
  const where = await batchWhere(req);
  const items = await prisma.studentRemark.findMany({ where: where as any, orderBy: { createdAt: 'desc' }, take: 300 });
  const students = await prisma.student.findMany({ where: { id: { in: [...new Set(items.map((i) => i.studentId))] } }, select: { id: true, fullName: true, studentCode: true } });
  res.json({ items: (await withAuthors(items)).map((i) => ({ ...i, student: students.find((s) => s.id === i.studentId) ?? null })) });
}));

r.post('/remarks', can(...TEACH), ah(async (req, res) => {
  const d = z.object({ studentId: z.string(), category: z.enum(REMARK_CATEGORIES), text: z.string().trim().min(3).max(2000) }).parse(req.body);
  const st = await prisma.student.findUnique({ where: { id: d.studentId }, select: { id: true, batchId: true } });
  if (!st || !(await canAccessStudent(req.user!, st.id)) || (!isManager(req) && !(await canAccessBatch(req.user!, st.batchId)))) throw notFound('Student not found');
  const x = await atomic(async (tx) => {
    const x = await tx.studentRemark.create({ data: { studentId: st.id, batchId: st.batchId, authorId: req.user!.id, category: d.category, text: d.text } });
    await audit(tx, req, 'CREATE', 'student_remark', x.id, null, { studentId: st.id, category: d.category });
    return x;
  });
  res.status(201).json(x);
}));

r.post('/remarks/summary', can(...REMARK_READ), ah(async (req, res) => {
  const { studentId } = z.object({ studentId: z.string() }).parse(req.body);
  if (!(await canAccessStudent(req.user!, studentId))) throw notFound('Student not found');
  const s = await getSettings();
  if (!s.academics.aiStudentDataEnabled) throw badRequest('AI summaries of student remarks are off until the data-privacy review is completed. A Super Administrator can turn them on in Settings → Academics.');
  const items = await prisma.studentRemark.findMany({ where: { studentId }, orderBy: { createdAt: 'asc' }, take: 60 });
  if (items.length < 2) throw badRequest('There are not enough remarks to summarise yet.');
  const tz = s.academy.timeZone;
  const out = await summarizeRemarks(items.map((i) => ({ date: formatDate(i.createdAt, tz), category: i.category, text: i.text })));
  await audit(prisma, req, 'AI_SUMMARY', 'student_remark', studentId, null, { remarks: items.length });
  res.json({ ...out, remarks: items.length, aiGenerated: true });
}));

// ───────────── Internal marks (module 10): Draft → Submitted → Approved (Admin) ─────────────

const OUTLIER_SCORE = 3.5;
const median = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
/**
 * Automatic check before submission: students without an entry, and marks far from the rest of the batch.
 * Outliers use the median-based (modified z) score, so one or two extreme marks cannot hide each other.
 */
export function checkMarks(rows: { studentId: string; name: string; code: string; marks: number | null; absent: boolean }[], max: number) {
  const missing = rows.filter((r) => r.marks == null && !r.absent).map((r) => ({ studentId: r.studentId, name: r.name, code: r.code }));
  const vals = rows.filter((r) => r.marks != null).map((r) => r.marks!);
  const mean = vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null;
  const med = vals.length ? median(vals) : 0;
  const mad = vals.length ? median(vals.map((v) => Math.abs(v - med))) : 0;
  const far = (v: number) => (mad > 0 ? (0.6745 * Math.abs(v - med)) / mad > OUTLIER_SCORE : Math.abs(v - med) > max * 0.25);
  const outliers = vals.length >= 5
    ? rows.filter((r) => r.marks != null && far(r.marks)).map((r) => ({ studentId: r.studentId, name: r.name, code: r.code, marks: r.marks!, reason: r.marks! > med ? 'Much higher than the rest of the batch' : 'Much lower than the rest of the batch' }))
    : [];
  const zeros = rows.filter((r) => r.marks === 0).map((r) => ({ studentId: r.studentId, name: r.name, code: r.code, marks: 0, reason: 'Zero marks (should the student be marked absent?)' }));
  for (const z0 of zeros) if (!outliers.some((o) => o.studentId === z0.studentId)) outliers.push(z0);
  return { entered: vals.length, absent: rows.filter((r) => r.absent).length, missing, outliers, average: mean == null ? null : Math.round(mean * 10) / 10, highest: vals.length ? Math.max(...vals) : null, lowest: vals.length ? Math.min(...vals) : null, max };
}

async function sheetView(req: Request, id: string) {
  const sh = await prisma.internalMarkSheet.findUnique({ where: { id }, include: { marks: true } });
  if (!sh || !(await canAccessBatch(req.user!, sh.batchId))) throw notFound('Mark sheet not found');
  const students = await roster(sh.batchId);
  const extra = sh.marks.filter((m) => !students.some((s) => s.id === m.studentId)).map((m) => m.studentId);
  const others = extra.length ? await prisma.student.findMany({ where: { id: { in: extra } }, select: { id: true, studentCode: true, fullName: true } }) : [];
  const rows = [...students, ...others].map((s) => {
    const m = sh.marks.find((x) => x.studentId === s.id);
    return { studentId: s.id, code: s.studentCode, name: s.fullName, marks: m?.marks ?? null, absent: m?.absent ?? false, remarks: m?.remarks ?? null };
  });
  return { sh, rows };
}

const canEditSheet = (req: Request, sh: { createdById: string; status: string }) => sh.status === 'DRAFT' && (sh.createdById === req.user!.id || isManager(req));

r.get('/marks/sheets', can(...VIEW), ah(async (req, res) => {
  const where: any = await batchWhere(req);
  if (req.query.status) where.status = String(req.query.status);
  const items = await prisma.internalMarkSheet.findMany({ where, orderBy: { updatedAt: 'desc' }, take: 300, include: { _count: { select: { marks: true } } } });
  const n = await names(items);
  res.json({ items: items.map((x) => ({ ...x, batch: n.batch(x.batchId), subject: n.subject(x.subjectId), teacher: n.user(x.createdById), canEdit: canEditSheet(req, x) })) });
}));

r.post('/marks/sheets', can(...TEACH), ah(async (req, res) => {
  const d = z.object({ batchId: z.string(), subjectId: z.string(), title: z.string().trim().min(2).max(120), maxMarks: z.coerce.number().int().min(1).max(1000) }).parse(req.body);
  await checkSyllabus(req, d.batchId, d.subjectId, null);
  if (await prisma.internalMarkSheet.findFirst({ where: { batchId: d.batchId, subjectId: d.subjectId, title: d.title } })) throw badRequest('A mark sheet with this title already exists for the batch and subject.');
  const sh = await atomic(async (tx) => {
    const sh = await tx.internalMarkSheet.create({ data: { ...d, createdById: req.user!.id } });
    await audit(tx, req, 'CREATE', 'internal_mark_sheet', sh.id, null, d);
    return sh;
  });
  res.status(201).json(sh);
}));

r.get('/marks/sheets/:id', can(...VIEW), ah(async (req, res) => {
  const { sh, rows } = await sheetView(req, req.params.id);
  const n = await names([sh]);
  const approver = sh.approvedById ? await prisma.user.findUnique({ where: { id: sh.approvedById }, select: { name: true } }) : null;
  const { marks: _m, ...sheet } = sh;
  res.json({ sheet: { ...sheet, batch: n.batch(sh.batchId), subject: n.subject(sh.subjectId), teacher: n.user(sh.createdById), approvedBy: approver?.name ?? null }, rows, check: checkMarks(rows, sh.maxMarks), canEdit: canEditSheet(req, sh) });
}));

const markRow = z.object({ studentId: z.string().optional(), studentCode: z.string().optional(), marks: z.number().min(0).nullable().optional(), absent: z.boolean().optional(), remarks: z.string().max(500).nullable().optional() });

/** Save marks typed on screen or read from the uploaded Excel template. Rows not in the list are left unchanged. */
r.put('/marks/sheets/:id/marks', can(...TEACH), ah(async (req, res) => {
  const { sh, rows } = await sheetView(req, req.params.id);
  if (!canEditSheet(req, sh)) throw badRequest(sh.status === 'DRAFT' ? 'Only the teacher who created this sheet (or the Academic Manager) can change it.' : 'This mark sheet has been submitted and can no longer be changed.');
  const d = z.object({ rows: z.array(markRow).min(1).max(500), source: z.enum(['UPLOAD', 'SCREEN']).default('SCREEN') }).parse(req.body);
  const errors: { row: number; message: string }[] = [];
  const ok: { studentId: string; marks: number | null; absent: boolean; remarks: string | null }[] = [];
  d.rows.forEach((x, i) => {
    const st = rows.find((s) => (x.studentId && s.studentId === x.studentId) || (x.studentCode && s.code.toLowerCase() === x.studentCode.trim().toLowerCase()));
    if (!st) return errors.push({ row: i + 1, message: `Student ${x.studentCode ?? x.studentId ?? ''} is not in this batch.` });
    if (x.absent && x.marks != null) return errors.push({ row: i + 1, message: `${st.name}: marked absent and given marks; choose one.` });
    if (x.marks != null && x.marks > sh.maxMarks) return errors.push({ row: i + 1, message: `${st.name}: ${x.marks} is more than the maximum (${sh.maxMarks}).` });
    if (ok.some((o) => o.studentId === st.studentId)) return errors.push({ row: i + 1, message: `${st.name} appears more than once.` });
    ok.push({ studentId: st.studentId, marks: x.marks ?? null, absent: !!x.absent, remarks: x.remarks?.trim() || null });
  });
  if (errors.length) throw badRequest('Some rows could not be saved. Fix them and try again; nothing was changed.', { errors });
  await atomic(async (tx) => {
    for (const x of ok) await tx.internalMark.upsert({ where: { sheetId_studentId: { sheetId: sh.id, studentId: x.studentId } }, create: { sheetId: sh.id, ...x }, update: { marks: x.marks, absent: x.absent, remarks: x.remarks } });
    await tx.internalMarkSheet.update({ where: { id: sh.id }, data: { updatedAt: new Date() } });
    await audit(tx, req, d.source === 'UPLOAD' ? 'UPLOAD' : 'UPDATE', 'internal_mark_sheet', sh.id, null, { rows: ok.length, source: d.source });
  });
  const after = await sheetView(req, sh.id);
  res.json({ saved: ok.length, check: checkMarks(after.rows, sh.maxMarks) });
}));

r.post('/marks/sheets/:id/submit', can(...TEACH), ah(async (req, res) => {
  const { sh, rows } = await sheetView(req, req.params.id);
  if (!canEditSheet(req, sh)) throw badRequest(sh.status === 'DRAFT' ? 'Only the teacher who created this sheet (or the Academic Manager) can submit it.' : 'This mark sheet has already been submitted.');
  const check = checkMarks(rows, sh.maxMarks);
  if (!rows.length) throw badRequest('There are no students in this batch.');
  if (check.missing.length) throw badRequest(`Enter marks or mark absent for every student first (${check.missing.length} missing).`, { missing: check.missing });
  const { confirmFlags } = z.object({ confirmFlags: z.boolean().optional() }).parse(req.body ?? {});
  if (check.outliers.length && !confirmFlags) throw badRequest(`${check.outliers.length} mark(s) were flagged. Check them, then confirm to submit.`, { outliers: check.outliers, needsConfirmation: true });
  const n = await names([sh]);
  const snapshot = Object.fromEntries(rows.map((x) => [x.studentId, x.absent ? 'AB' : x.marks]));
  // What changed since the last submission (when Admin returned the sheet), so the approver sees only the differences.
  const prev = await prisma.approvalRequest.findFirst({ where: { type: 'INTERNAL_MARKS', entityId: sh.id }, orderBy: { createdAt: 'desc' }, select: { payload: true } });
  const prevSnap = (prev?.payload as any)?.snapshot as Record<string, unknown> | undefined;
  const changed = prevSnap ? rows.filter((x) => prevSnap[x.studentId] !== snapshot[x.studentId]).map((x) => ({ student: `${x.name} (${x.code})`, before: prevSnap[x.studentId] ?? null, after: snapshot[x.studentId] })) : null;
  const updated = await atomic(async (tx) => {
    await tx.lock(`marksheet:${sh.id}`);
    const cur = await tx.internalMarkSheet.findUniqueOrThrow({ where: { id: sh.id } });
    if (cur.status !== 'DRAFT') throw badRequest('This mark sheet has already been submitted.');
    const ap = await createApproval(tx, {
      type: 'INTERNAL_MARKS', entityType: 'internal_mark_sheet', entityId: sh.id, requestedById: req.user!.id,
      title: `Internal marks — ${n.batch(sh.batchId)?.code ?? ''} · ${n.subject(sh.subjectId)?.name ?? ''} · ${sh.title}`,
      payload: { batch: n.batch(sh.batchId)?.code, subject: n.subject(sh.subjectId)?.name, title: sh.title, maxMarks: sh.maxMarks, students: rows.length, average: check.average, absent: check.absent, flagged: check.outliers.map((o) => `${o.name}: ${o.marks} (${o.reason})`), changedSinceLastSubmission: changed, snapshot },
    });
    const u = await tx.internalMarkSheet.update({ where: { id: sh.id }, data: { status: 'SUBMITTED', submittedAt: new Date(), approvalRequestId: ap.id, returnedNote: null } });
    await audit(tx, req, 'SUBMIT', 'internal_mark_sheet', sh.id, { status: 'DRAFT' }, { status: 'SUBMITTED', approvalId: ap.id, flagged: check.outliers.length });
    return u;
  });
  res.json(updated);
}));

r.delete('/marks/sheets/:id', can(...TEACH), ah(async (req, res) => {
  const { sh } = await sheetView(req, req.params.id);
  if (!canEditSheet(req, sh)) throw badRequest('Only draft mark sheets can be deleted, by the teacher who created them or the Academic Manager.');
  if (await prisma.approvalRequest.count({ where: { type: 'INTERNAL_MARKS', entityId: sh.id } })) throw badRequest('This sheet has been submitted before, so it is kept as a record.');
  await atomic(async (tx) => {
    await tx.internalMarkSheet.delete({ where: { id: sh.id } });
    await audit(tx, req, 'DELETE', 'internal_mark_sheet', sh.id, { title: sh.title, batchId: sh.batchId, subjectId: sh.subjectId }, null);
  });
  res.json({ ok: true });
}));

/** Excel template (filled with what is already entered) and the export of a sheet, both with the Nexora title band. */
const sheetFile = (template: boolean) => ah(async (req, res) => {
  const { sh, rows } = await sheetView(req, req.params.id);
  const n = await names([sh]);
  const label = `${n.batch(sh.batchId)?.code ?? ''} · ${n.subject(sh.subjectId)?.name ?? ''} · ${sh.title}`;
  const header = ['Student ID', 'Student name', `Marks (out of ${sh.maxMarks})`, 'Absent (Y/N)', 'Remarks'];
  const buf = toXlsx([{
    name: template ? 'Marks' : 'Internal marks', title: `Internal marks — ${label}`,
    subtitle: template ? 'Fill Marks, or Y in Absent, for every student. Do not change the Student ID column.' : `Status: ${sh.status}${sh.approvedAt ? ` · approved ${formatDate(sh.approvedAt, (await getSettings()).academy.timeZone)}` : ''}`,
    header, rows: rows.map((x) => [x.code, x.name, x.marks, x.absent ? 'Y' : '', x.remarks ?? '']), widths: [18, 32, 16, 14, 40],
  }]);
  await audit(prisma, req, template ? 'DOWNLOAD_TEMPLATE' : 'EXPORT', 'internal_mark_sheet', sh.id, null, { rows: rows.length });
  res.setHeader('Content-Type', XLSX_TYPE);
  res.setHeader('Content-Disposition', `attachment; filename="internal-marks-${(n.batch(sh.batchId)?.code ?? 'batch').replace(/[^\w-]/g, '')}-${template ? 'template' : 'export'}.xlsx"`);
  res.send(buf);
});
r.get('/marks/sheets/:id/template.xlsx', can(...TEACH), sheetFile(true));
r.get('/marks/sheets/:id/export.xlsx', can(...VIEW), sheetFile(false));

export default r;
