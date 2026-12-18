/**
 * Administration phase (client document §4): the control centre for approvals, reports, settings, notifications
 * and the audit log. This router adds:
 *   GET  /administration/overview          approval queue by type and urgency, documents pending, clashes, unusual activity
 *   POST /administration/ask               a report question in plain English (AI picks the report and filters only)
 *   GET  /administration/clashes           batch and teacher assignment clashes in the timetable
 *   GET  /administration/unusual-activity  audit-log patterns worth a look (e.g. many edits after hours)
 *   POST /administration/reminders         reminders to teachers and staff (in-app), audit-logged
 * Everything here is a rule or a suggestion; decisions stay with a named person.
 */
import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma';
import { ah, badRequest, forbidden } from '../lib/http';
import { can, userCan } from '../lib/auth';
import { audit } from '../lib/audit';
import { getSettings } from '../lib/settings';
import { isoDate, parseIsoDate, toCalendarDate } from '../lib/caldate';
import { ddmmyyyy, sendTable } from '../lib/exportFormats';
import { APPROVAL_TYPES, canActOn } from '../services/approvals';
import { notifyUser } from '../services/notify';
import { interpretQuestion } from '../services/reportAsk';
import { executeReportPlan } from '../services/assistant';
import { aiConfigured } from '../services/chatbot/claude';
import { REPORTS, pendingDocuments } from './dashboard';
import { urgency } from './approvals';
import { flaggedCheckIns } from './checkin';
import { getFile } from '../lib/files';
import { recordFileCheck } from '../lib/fileQuality';

const r = Router();
const ADMIN_VIEW = ['users:manage', 'academics:manage', 'audit:read'] as const; // Admin, Academic Manager, Management, Super Admin

// ───────────── Clashes in batch and teacher assignments ─────────────

const overlaps = (a: { startsAt: Date; endsAt: Date }, b: { startsAt: Date; endsAt: Date }) => a.startsAt < b.endsAt && b.startsAt < a.endsAt;

export async function findClashes(days = 30) {
  const now = new Date();
  const until = new Date(now.getTime() + days * 864e5);
  const tz = (await getSettings()).academy.timeZone;
  const [sessions, allocations, batches] = await Promise.all([
    prisma.timetableSession.findMany({ where: { cancelled: false, endsAt: { gte: now }, startsAt: { lte: until } }, orderBy: { startsAt: 'asc' }, include: { batch: { select: { id: true, code: true, status: true } } } }),
    prisma.facultyAllocation.findMany({ select: { batchId: true, subjectId: true, facultyId: true } }),
    prisma.batch.findMany({ where: { status: { in: ['PLANNED', 'RUNNING'] } }, select: { id: true, code: true, courseId: true } }),
  ]);
  const userIds = [...new Set([...sessions.map((s) => s.facultyId).filter(Boolean) as string[], ...allocations.map((a) => a.facultyId)])];
  const [users, subjects] = await Promise.all([
    prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true, isActive: true } }),
    prisma.subject.findMany({ where: { courseId: { in: batches.map((b) => b.courseId) }, isActive: true }, select: { id: true, name: true, courseId: true } }),
  ]);
  const name = (id: string | null) => users.find((u) => u.id === id)?.name ?? 'Unknown';
  const when = (d: Date) => `${ddmmyyyy(isoDate(toCalendarDate(d, tz)))} ${new Intl.DateTimeFormat('en-IN', { timeZone: tz, hour: 'numeric', minute: '2-digit', hour12: true }).format(d)}`;
  const out: { kind: string; severity: 'HIGH' | 'MEDIUM'; message: string; sessionIds?: string[]; batchId?: string; userId?: string }[] = [];
  for (let i = 0; i < sessions.length; i++) {
    for (let j = i + 1; j < sessions.length && sessions[j].startsAt < sessions[i].endsAt; j++) {
      const a = sessions[i], b = sessions[j];
      if (!overlaps(a, b)) continue;
      if (a.facultyId && a.facultyId === b.facultyId) out.push({ kind: 'TEACHER_DOUBLE_BOOKED', severity: 'HIGH', message: `${name(a.facultyId)} has two classes at the same time on ${when(a.startsAt)} (${a.batch.code} and ${b.batch.code}).`, sessionIds: [a.id, b.id], userId: a.facultyId });
      if (a.batchId === b.batchId) out.push({ kind: 'BATCH_DOUBLE_BOOKED', severity: 'HIGH', message: `Batch ${a.batch.code} has two classes at the same time on ${when(a.startsAt)}.`, sessionIds: [a.id, b.id], batchId: a.batchId });
    }
  }
  for (const s of sessions) {
    if (!s.facultyId) { out.push({ kind: 'NO_TEACHER', severity: 'MEDIUM', message: `The class for ${s.batch.code} on ${when(s.startsAt)} has no teacher.`, sessionIds: [s.id], batchId: s.batchId }); continue; }
    const u = users.find((x) => x.id === s.facultyId);
    if (u && !u.isActive) out.push({ kind: 'INACTIVE_TEACHER', severity: 'HIGH', message: `${u.name} is deactivated but teaches ${s.batch.code} on ${when(s.startsAt)}.`, sessionIds: [s.id], userId: u.id });
    else if (!allocations.some((a) => a.batchId === s.batchId && a.facultyId === s.facultyId)) out.push({ kind: 'NOT_ASSIGNED', severity: 'MEDIUM', message: `${name(s.facultyId)} teaches ${s.batch.code} on ${when(s.startsAt)} but is not assigned to that batch.`, sessionIds: [s.id], userId: s.facultyId, batchId: s.batchId });
  }
  for (const b of batches) {
    const missing = subjects.filter((x) => x.courseId === b.courseId && !allocations.some((a) => a.batchId === b.id && (a.subjectId === x.id || !a.subjectId)));
    if (missing.length) out.push({ kind: 'SUBJECT_WITHOUT_TEACHER', severity: 'MEDIUM', message: `Batch ${b.code}: no teacher assigned for ${missing.map((m) => m.name).join(', ')}.`, batchId: b.id });
  }
  // One row per pair of sessions (the double-booking loop can see a pair once per kind).
  const seen = new Set<string>();
  return out.filter((c) => { const k = `${c.kind}:${(c.sessionIds ?? []).join(',')}:${c.batchId ?? ''}`; if (seen.has(k)) return false; seen.add(k); return true; });
}

r.get('/clashes', can('academics:manage', 'users:manage', 'masters:manage'), ah(async (req, res) => {
  const days = Math.min(90, Math.max(1, Number(req.query.days) || 30));
  const items = await findClashes(days);
  res.json({ days, items });
}));

// ───────────── Unusual activity in the audit log ─────────────

export const UNUSUAL = { afterHoursFrom: 21, afterHoursTo: 7, afterHoursActions: 10, deletes: 10, exports: 20, perHour: 60, failedLogins: 5 };
const QUIET = new Set(['VIEW', 'REPORT_RUN', 'LOGIN', 'LOGOUT']);

export async function unusualActivity(days: number) {
  const s = await getSettings();
  const tz = s.academy.timeZone;
  const since = new Date(Date.now() - days * 864e5);
  const [logs, fails] = await Promise.all([
    prisma.auditLog.findMany({ where: { createdAt: { gte: since }, userId: { not: null } }, select: { userId: true, action: true, createdAt: true }, take: 50_000 }),
    prisma.loginLog.groupBy({ by: ['identifier'], where: { createdAt: { gte: since }, success: false }, _count: true }),
  ]);
  const hourOf = (d: Date) => Number(new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', hour12: false }).format(d)) % 24;
  const per = new Map<string, { total: number; afterHours: number; deletes: number; exports: number; hours: Map<string, number> }>();
  for (const l of logs) {
    if (QUIET.has(l.action)) continue;
    const p = per.get(l.userId!) ?? { total: 0, afterHours: 0, deletes: 0, exports: 0, hours: new Map() };
    p.total++;
    const h = hourOf(l.createdAt);
    if (h >= UNUSUAL.afterHoursFrom || h < UNUSUAL.afterHoursTo) p.afterHours++;
    if (l.action === 'DELETE' || l.action.endsWith('_DELETE')) p.deletes++;
    if (l.action.includes('EXPORT') || l.action.startsWith('DOWNLOAD')) p.exports++;
    const k = l.createdAt.toISOString().slice(0, 13);
    p.hours.set(k, (p.hours.get(k) ?? 0) + 1);
    per.set(l.userId!, p);
  }
  const users = await prisma.user.findMany({ where: { id: { in: [...per.keys()] } }, select: { id: true, name: true, username: true } });
  const rows = [...per.entries()].map(([id, p]) => {
    const peak = Math.max(0, ...p.hours.values());
    const reasons: string[] = [];
    if (p.afterHours >= UNUSUAL.afterHoursActions) reasons.push(`${p.afterHours} changes after hours (${UNUSUAL.afterHoursFrom}:00–0${UNUSUAL.afterHoursTo}:00)`);
    if (p.deletes >= UNUSUAL.deletes) reasons.push(`${p.deletes} deletions`);
    if (p.exports >= UNUSUAL.exports) reasons.push(`${p.exports} exports or downloads`);
    if (peak >= UNUSUAL.perHour) reasons.push(`${peak} changes within one hour`);
    const u = users.find((x) => x.id === id);
    return { userId: id, name: u?.name ?? 'Unknown', username: u?.username ?? '', changes: p.total, afterHours: p.afterHours, deletes: p.deletes, exports: p.exports, peakPerHour: peak, reasons };
  }).sort((a, b) => b.reasons.length - a.reasons.length || b.afterHours - a.afterHours);
  const logins = fails.filter((f) => f._count >= UNUSUAL.failedLogins).map((f) => ({ identifier: f.identifier, failures: f._count }));
  return { days, thresholds: UNUSUAL, flagged: rows.filter((r) => r.reasons.length), users: rows, failedLogins: logins };
}

r.get('/unusual-activity', can('audit:read'), ah(async (req, res) => {
  const days = Math.min(90, Math.max(1, Number(req.query.days) || 7));
  const out = await unusualActivity(days);
  await audit(prisma, req, 'VIEW', 'unusual_activity', null, null, { days, flagged: out.flagged.length });
  res.json(out);
}));

// ───────────── Reminders to teachers and staff ─────────────

const REMINDERS = {
  DAILY_UPDATE: { title: 'Daily update reminder', body: (d: string) => `Please send your daily work update for ${d}.`, link: '/staff/daily-update' },
  ATTENDANCE: { title: 'Attendance reminder', body: (d: string) => `Please mark attendance for your classes on ${d}.`, link: '/staff/timetable' },
  INTERNAL_MARKS: { title: 'Internal marks reminder', body: () => 'Please complete and submit your internal marks.', link: '/staff/internal-marks' },
  CUSTOM: { title: 'Reminder from Administration', body: () => '', link: '/staff/dashboard' },
} as const;

r.post('/reminders', can('academics:manage', 'users:manage'), ah(async (req, res) => {
  const d = z.object({ kind: z.enum(['DAILY_UPDATE', 'ATTENDANCE', 'INTERNAL_MARKS', 'CUSTOM']), userIds: z.array(z.string()).min(1).max(100), date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), message: z.string().trim().max(500).optional() }).parse(req.body);
  if (d.kind === 'CUSTOM' && !d.message) throw badRequest('Write the reminder message.');
  const users = await prisma.user.findMany({ where: { id: { in: d.userIds }, isActive: true, roles: { none: { role: { key: { in: ['student', 'parent'] } } } } }, select: { id: true } });
  if (!users.length) throw badRequest('None of these people can receive reminders.');
  const t = REMINDERS[d.kind];
  const day = d.date ? String(ddmmyyyy(d.date)) : 'today';
  const body = d.message || t.body(day);
  for (const u of users) await notifyUser(u.id, t.title, body, t.link);
  await audit(prisma, req, 'REMIND', 'reminder', null, null, { kind: d.kind, users: users.map((u) => u.id), date: d.date ?? null });
  res.json({ sent: users.length });
}));

// ───────────── Plain-English report questions (AI) ─────────────

r.post('/ask', can('reports:read'), ah(async (req, res) => {
  const { question, format } = z.object({ question: z.string().trim().min(5).max(300), format: z.enum(['json', 'xlsx', 'pdf']).default('json') }).parse(req.body);
  if (!aiConfigured()) throw badRequest('Questions in plain English need the AI key, which is not configured. Use the Reports list instead.');
  const reports = Object.entries(REPORTS).filter(([, v]) => v.perm.some((p) => userCan(req, p))).map(([key, v]) => ({ key, title: v.title, noDates: !!v.noDates }));
  if (!reports.length) throw forbidden('You do not have access to any report.');
  const tz = (await getSettings()).academy.timeZone;
  const today = isoDate(toCalendarDate(new Date(), tz));
  const plan = await interpretQuestion(question, today, reports);
  if (!plan.answerable) {
    await audit(prisma, req, 'AI_QUERY', 'report', null, null, { question, answerable: false });
    return res.json({ answerable: false, explanation: plan.explanation });
  }
  // Dates are checked and clamped, and filters applied on the server, in the shared runner (services/assistant).
  const ans = await executeReportPlan(req, { ...plan, limit: Math.max(0, Math.min(500, plan.limit)) }, tz, 500);
  const { used: u, columns, title } = ans;
  const used = { report: u.report, title: u.title, period: u.period, filters: u.filters, ignoredFilters: u.ignoredFilters, sort: u.sort, rowsInReport: u.rowsInReport, rowsMatching: u.rowsMatching };
  await audit(prisma, req, format === 'json' ? 'AI_QUERY' : 'AI_QUERY_EXPORT', 'report', plan.report, null, { question, used });
  const rows = ans.rows;
  if (format !== 'json') return sendTable(res, format, { filename: `answer-${plan.report}-${today}`, title, subtitle: `Question: ${question} · ${used.period}${used.filters.length ? ` · ${used.filters.join('; ')}` : ''}`, rows, columns });
  res.json({ answerable: true, explanation: plan.explanation, used, columns, rows });
}));

// ───────────── Overview ─────────────

r.get('/overview', can(...ADMIN_VIEW), ah(async (req, res) => {
  const u = req.user!;
  const pending = await prisma.approvalRequest.findMany({ where: { status: 'PENDING' }, orderBy: { createdAt: 'asc' }, take: 1000 });
  const mine = pending.filter((p) => canActOn(u, p));
  const byType = Object.entries(pending.reduce<Record<string, { total: number; high: number; oldest: Date }>>((acc, p) => {
    const a = acc[p.type] ?? { total: 0, high: 0, oldest: p.createdAt };
    a.total++;
    if (urgency(p).level === 'HIGH') a.high++;
    if (p.createdAt < a.oldest) a.oldest = p.createdAt;
    acc[p.type] = a;
    return acc;
  }, {})).map(([type, v]) => ({ type, label: APPROVAL_TYPES[type] ?? type, ...v })).sort((a, b) => b.high - a.high || b.total - a.total);
  const canDocs = userCan(req, 'documents:verify') || userCan(req, 'students:manage');
  const canClash = userCan(req, 'academics:manage') || userCan(req, 'users:manage') || userCan(req, 'masters:manage');
  const tzNow = (await getSettings()).academy.timeZone;
  const todayIso = isoDate(toCalendarDate(new Date(), tzNow));
  const [docs, clashes, unusual, checkIns] = await Promise.all([
    canDocs ? pendingDocuments() : null,
    canClash ? findClashes(30) : null,
    userCan(req, 'audit:read') ? unusualActivity(7) : null,
    userCan(req, 'checkin:manage') ? flaggedCheckIns(isoDate(toCalendarDate(new Date(Date.now() - 13 * 864e5), tzNow)), todayIso) : null,
  ]);
  res.json({
    approvals: { pending: pending.length, awaitingMe: mine.length, awaitingMeHigh: mine.filter((p) => urgency(p).level === 'HIGH').length, byType },
    documents: docs && { students: docs.length, missing: docs.filter((d) => d.Missing).length, awaitingVerification: docs.filter((d) => d['Awaiting verification']).length, possiblyUnreadable: docs.filter((d) => d['Possibly unreadable']).length },
    clashes: clashes && { total: clashes.length, high: clashes.filter((c) => c.severity === 'HIGH').length },
    unusual: unusual && { flagged: unusual.flagged.length, failedLogins: unusual.failedLogins.length },
    checkIns: checkIns && { flagged: checkIns.length, toReview: checkIns.filter((c) => !c.review).length },
    ai: aiConfigured(),
  });
}));

/** Quality check for documents uploaded before the check existed (batches of 25; run again until none are left). */
r.post('/documents/check-files', can('documents:verify', 'students:manage'), ah(async (req, res) => {
  const docs = await prisma.document.findMany({ where: { status: { not: 'REJECTED' } }, select: { storagePath: true, mimeType: true }, orderBy: { createdAt: 'desc' }, take: 2000 });
  const done = new Set<string>();
  const names = docs.map((d) => d.storagePath);
  for (let i = 0; i < names.length; i += 80) { // D1: at most 100 bound parameters per query
    for (const c of await prisma.fileCheck.findMany({ where: { storageName: { in: names.slice(i, i + 80) } }, select: { storageName: true } })) done.add(c.storageName);
  }
  const todo = docs.filter((d) => !done.has(d.storagePath)).slice(0, 25);
  let checked = 0, flagged = 0, missingFiles = 0;
  for (const d of todo) {
    const obj = await getFile(d.storagePath);
    if (!obj) { missingFiles++; await prisma.fileCheck.upsert({ where: { storageName: d.storagePath }, create: { storageName: d.storagePath, mimeType: d.mimeType, size: 0, flags: ['The file is missing from storage — ask for it again'] }, update: {} }).catch(() => undefined); continue; }
    const q = await recordFileCheck(d.storagePath, Buffer.from(await new Response(obj.body as any).arrayBuffer()), d.mimeType);
    checked++;
    if (q?.flags.length) flagged++;
  }
  const remaining = docs.filter((d) => !done.has(d.storagePath)).length - todo.length;
  await audit(prisma, req, 'FILE_CHECK', 'document', null, null, { checked, flagged, missingFiles, remaining });
  res.json({ checked, flagged, missingFiles, remaining });
}));

export default r;
