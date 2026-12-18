/** Role-specific dashboards (SRS §16) and report catalogue (SRS §15). */
import { Router, type Request } from 'express';
import { Prisma } from '#prisma';
import { prisma } from '../lib/prisma';
import { audit } from '../lib/audit';
import { batchScopeIds } from '../lib/policy';
import { ah, badRequest, forbidden } from '../lib/http';
import { can, userCan } from '../lib/auth';
import { getSettings } from '../lib/settings';
import { money, toCsv } from '../lib/util';
import { canActOn } from '../services/approvals';
import { dbDate } from '../lib/db';
import { ddmmyyyy, sendTable } from '../lib/exportFormats';

const r = Router();
const startOfDay = (d = new Date()) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const startOfMonth = (d = new Date()) => new Date(d.getFullYear(), d.getMonth(), 1);

async function sumPayments(from: Date, to = new Date()) {
  const a = await prisma.payment.aggregate({ where: { status: { not: 'CANCELLED' }, paidAt: { gte: from, lte: to } }, _sum: { amount: true } });
  return Number(a._sum.amount ?? 0);
}
async function totalOutstanding() {
  const a = await prisma.ledgerEntry.aggregate({ _sum: { debit: true, credit: true } });
  return money(Number(a._sum.debit ?? 0) - Number(a._sum.credit ?? 0));
}
async function monthlyTrend(months = 6) {
  const from = new Date(new Date().getFullYear(), new Date().getMonth() - (months - 1), 1);
  const [adm, rev, leads] = await Promise.all([
    prisma.$queryRaw<{ m: Date; c: bigint }[]>`SELECT (substr("admissionDate", 1, 7) || '-01') m, COUNT(*) c FROM students WHERE "admissionDate" >= ${dbDate(from)} GROUP BY 1`,
    prisma.$queryRaw<{ m: Date; s: number }[]>`SELECT (substr("paidAt", 1, 7) || '-01') m, SUM(amount) s FROM payments WHERE status <> 'CANCELLED' AND "paidAt" >= ${dbDate(from)} GROUP BY 1`,
    prisma.$queryRaw<{ m: Date; c: bigint }[]>`SELECT (substr("createdAt", 1, 7) || '-01') m, COUNT(*) c FROM leads WHERE "createdAt" >= ${dbDate(from)} GROUP BY 1`,
  ]);
  const key = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
  return Array.from({ length: months }, (_, i) => {
    const d = new Date(from.getFullYear(), from.getMonth() + i, 1);
    const k = key(d);
    return {
      month: d.toLocaleString('en', { month: 'short' }),
      admissions: Number(adm.find((x) => key(new Date(x.m)) === k)?.c ?? 0),
      revenue: rev.find((x) => key(new Date(x.m)) === k)?.s ?? 0,
      leads: Number(leads.find((x) => key(new Date(x.m)) === k)?.c ?? 0),
    };
  });
}

r.get('/', ah(async (req, res) => {
  const u = req.user!;
  const roles = u.roles;
  const out: Record<string, unknown> = {};
  const isAll = u.perms.includes('*');
  const today = startOfDay();
  const tomorrow = new Date(today.getTime() + 864e5);
  const s = await getSettings();

  if (isAll || roles.includes('management')) {
    const ninety = new Date(Date.now() - 90 * 864e5);
    const [admissions, revenue, outstanding, active, leads90, admitted90, att, results] = await Promise.all([
      prisma.student.count({ where: { admissionDate: { gte: startOfMonth() } } }),
      sumPayments(startOfMonth()),
      totalOutstanding(),
      prisma.student.count({ where: { status: { in: ['ACTIVE', 'ADMITTED'] } } }),
      prisma.lead.count({ where: { createdAt: { gte: ninety } } }),
      prisma.lead.count({ where: { createdAt: { gte: ninety }, status: 'ADMITTED' } }),
      prisma.attendance.groupBy({ by: ['status'], where: { markedAt: { gte: new Date(Date.now() - 30 * 864e5) } }, _count: true }),
      prisma.result.groupBy({ by: ['passed'], where: { exam: { resultsPublished: true } }, _count: true }),
    ]);
    const attTotal = att.reduce((a, x) => a + x._count, 0);
    const attPresent = att.filter((x) => x.status !== 'ABSENT').reduce((a, x) => a + x._count, 0);
    const resTotal = results.reduce((a, x) => a + x._count, 0);
    out.management = {
      kpis: {
        admissionsThisMonth: admissions, revenueThisMonth: revenue, outstanding, activeStudents: active,
        conversionRate: leads90 ? Math.round((admitted90 / leads90) * 1000) / 10 : 0,
        attendanceAvg: attTotal ? Math.round((attPresent / attTotal) * 1000) / 10 : null,
        passRate: resTotal ? Math.round(((results.find((x) => x.passed)?._count ?? 0) / resTotal) * 1000) / 10 : null,
      },
      trend: await monthlyTrend(),
    };
  }

  if (isAll || roles.includes('admin')) {
    const [newRegs, pendingDocs, pendingApprovals, inactiveUsers, pendingApps] = await Promise.all([
      prisma.student.count({ where: { createdAt: { gte: new Date(Date.now() - 7 * 864e5) } } }),
      prisma.document.count({ where: { status: 'PENDING' } }),
      prisma.approvalRequest.count({ where: { status: 'PENDING' } }),
      prisma.user.count({ where: { isActive: true, OR: [{ lastLoginAt: null }, { lastLoginAt: { lt: new Date(Date.now() - 30 * 864e5) } }], roles: { none: { role: { key: 'student' } } } } }),
      prisma.application.count({ where: { status: { in: ['SUBMITTED', 'UNDER_REVIEW'] } } }),
    ]);
    const failedIntegrations = await prisma.notificationLog.count({ where: { status: 'FAILED', createdAt: { gte: new Date(Date.now() - 864e5) } } });
    out.admin = { kpis: { newRegistrations7d: newRegs, pendingDocuments: pendingDocs, pendingApprovals, inactiveUsers, pendingApplications: pendingApps, failedNotifications24h: failedIntegrations } };
  }

  if (userCan(req, 'leads:read')) {
    const own = userCan(req, 'leads:read_all') ? {} : { ownerId: u.id };
    const [newToday, due, overdue, pipeline, sources, funnelAdmitted] = await Promise.all([
      prisma.lead.count({ where: { ...own, createdAt: { gte: today } } }),
      prisma.followUp.count({ where: { status: 'PENDING', dueAt: { gte: today, lt: tomorrow }, ...(own.ownerId && { userId: u.id }) } }),
      prisma.followUp.count({ where: { status: 'PENDING', dueAt: { lt: new Date() }, ...(own.ownerId && { userId: u.id }) } }),
      prisma.lead.groupBy({ by: ['status'], where: own, _count: true }),
      prisma.lead.groupBy({ by: ['source'], where: own, _count: true }),
      prisma.lead.groupBy({ by: ['source'], where: { ...own, status: 'ADMITTED' }, _count: true }),
    ]);
    const sales: any = {
      kpis: { newLeadsToday: newToday, followUpsDueToday: due, followUpsOverdue: overdue },
      pipeline: Object.fromEntries(pipeline.map((p) => [p.status, p._count])),
      sources: sources.map((x) => ({ source: x.source, leads: x._count, admitted: funnelAdmitted.find((f) => f.source === x.source)?._count ?? 0 })).sort((a, b) => b.leads - a.leads),
    };
    if (userCan(req, 'leads:read_all')) {
      const board = await prisma.$queryRaw<{ id: string; name: string; leads: bigint; admitted: bigint; activities: bigint }[]>`
        SELECT u.id, u.name,
          (SELECT COUNT(*) FROM leads l WHERE l."ownerId" = u.id) leads,
          (SELECT COUNT(*) FROM leads l WHERE l."ownerId" = u.id AND l.status = 'ADMITTED') admitted,
          (SELECT COUNT(*) FROM lead_activities a WHERE a."userId" = u.id AND a."createdAt" > ${dbDate(Date.now() - 30 * 864e5)}) activities
        FROM users u JOIN user_roles ur ON ur."userId" = u.id JOIN roles r ON r.id = ur."roleId"
        WHERE r.key = 'counselor' AND u."isActive" ORDER BY admitted DESC, leads DESC`;
      sales.leaderboard = board.map((b) => ({ ...b, leads: Number(b.leads), admitted: Number(b.admitted), activities: Number(b.activities), conversion: Number(b.leads) ? Math.round((Number(b.admitted) / Number(b.leads)) * 1000) / 10 : 0 }));
    }
    out.sales = sales;
  }

  if (userCan(req, 'finance:read')) {
    const [todayCol, monthCol, upcoming, pendingDiscounts, pendingRefunds, overdueInst] = await Promise.all([
      sumPayments(today),
      sumPayments(startOfMonth()),
      prisma.installment.findMany({ where: { status: { in: ['DUE', 'PARTIAL'] }, dueDate: { gte: today, lt: new Date(Date.now() + 7 * 864e5) } }, include: { feePlan: { include: { student: { select: { id: true, fullName: true, studentCode: true } } } } }, orderBy: { dueDate: 'asc' }, take: 10 }),
      prisma.discount.count({ where: { status: 'PENDING_APPROVAL' } }),
      prisma.refund.count({ where: { status: { in: ['PENDING_APPROVAL', 'APPROVED'] } } }),
      prisma.installment.findMany({ where: { status: { in: ['DUE', 'PARTIAL'] }, dueDate: { lt: today } }, select: { amount: true, paidAmount: true, dueDate: true } }),
    ]);
    const ageing = { d0_30: 0, d31_60: 0, d61_90: 0, d90p: 0 };
    for (const i of overdueInst) {
      const days = (Date.now() - i.dueDate.getTime()) / 864e5;
      const k = days <= 30 ? 'd0_30' : days <= 60 ? 'd31_60' : days <= 90 ? 'd61_90' : 'd90p';
      ageing[k] = money(ageing[k] + Number(i.amount) - Number(i.paidAmount));
    }
    out.finance = {
      kpis: { todayCollection: todayCol, monthCollection: monthCol, monthTarget: s.finance.monthlyTarget, pendingDiscounts, pendingRefunds, overdueTotal: money(Object.values(ageing).reduce((a, b) => a + b, 0)) },
      ageing,
      upcoming: upcoming.map((i) => ({ id: i.id, due: i.dueDate, amount: money(Number(i.amount) - Number(i.paidAmount)), student: i.feePlan.student })),
    };
  }

  if (userCan(req, 'academics:manage')) {
    const [running, todaySessions, batches] = await Promise.all([
      prisma.batch.count({ where: { status: 'RUNNING' } }),
      prisma.timetableSession.count({ where: { startsAt: { gte: today, lt: tomorrow }, cancelled: false } }),
      prisma.batch.findMany({ where: { status: 'RUNNING' }, select: { id: true, code: true } }),
    ]);
    const byBatch = await prisma.$queryRaw<{ code: string; pct: number }[]>`
      SELECT b.code, ROUND(100.0 * SUM(CASE WHEN a.status IN ('PRESENT','LATE') THEN 1 ELSE 0 END) / NULLIF(COUNT(a.id),0), 1) pct
      FROM batches b JOIN timetable_sessions t ON t."batchId" = b.id JOIN attendance a ON a."sessionId" = t.id
      WHERE b.status = 'RUNNING' GROUP BY b.code ORDER BY b.code`;
    const low = await prisma.$queryRaw<{ id: string; name: string; code: string; pct: number }[]>`
      SELECT s.id, s."fullName" name, s."studentCode" code, ROUND(100.0 * SUM(CASE WHEN a.status IN ('PRESENT','LATE') THEN 1 ELSE 0 END) / COUNT(a.id), 1) pct
      FROM students s JOIN attendance a ON a."studentId" = s.id WHERE s.status IN ('ACTIVE','ADMITTED')
      GROUP BY s.id HAVING COUNT(a.id) >= 3 AND 100.0 * SUM(CASE WHEN a.status IN ('PRESENT','LATE') THEN 1 ELSE 0 END) / COUNT(a.id) < ${s.academics.attendanceThreshold}
      ORDER BY pct ASC LIMIT 10`;
    // Monday 00:00 UTC of the current week (was date_trunc('week', now()) in PostgreSQL).
    const weekStart = new Date(); weekStart.setUTCHours(0, 0, 0, 0); weekStart.setUTCDate(weekStart.getUTCDate() - ((weekStart.getUTCDay() + 6) % 7));
    const workload = await prisma.$queryRaw<{ name: string; sessions: bigint }[]>`
      SELECT u.name, COUNT(t.id) sessions FROM timetable_sessions t JOIN users u ON u.id = t."facultyId"
      WHERE t."startsAt" >= ${dbDate(weekStart)} AND t."startsAt" < ${dbDate(weekStart.getTime() + 7 * 864e5)} AND NOT t.cancelled GROUP BY u.name ORDER BY 2 DESC`;
    out.academic = { kpis: { runningBatches: running, todaySessions, batches: batches.length }, attendanceByBatch: byBatch, lowAttendance: low, facultyWorkload: workload.map((w) => ({ name: w.name, sessions: Number(w.sessions) })) };
  }

  if (userCan(req, 'attendance:mark')) {
    const [mine, unmarked, toGrade] = await Promise.all([
      prisma.timetableSession.findMany({ where: { facultyId: u.id, startsAt: { gte: today, lt: tomorrow }, cancelled: false }, include: { batch: { select: { code: true } } }, orderBy: { startsAt: 'asc' } }),
      prisma.timetableSession.findMany({ where: { facultyId: u.id, cancelled: false, endsAt: { lt: new Date(), gt: new Date(Date.now() - 7 * 864e5) }, attendance: { none: {} } }, include: { batch: { select: { code: true } } }, orderBy: { startsAt: 'desc' } }),
      prisma.submission.count({ where: { marks: null, assignment: { createdById: u.id } } }),
    ]);
    out.faculty = { today: mine, attendanceToMark: unmarked, submissionsToGrade: toGrade };
  }

  if (userCan(req, 'exams:manage')) {
    const [upcoming, pendingEval, toPublish] = await Promise.all([
      prisma.exam.findMany({ where: { startAt: { gte: new Date() } }, orderBy: { startAt: 'asc' }, take: 5, include: { _count: { select: { assignments: true } } } }),
      prisma.examAttempt.count({ where: { status: 'SUBMITTED' } }),
      prisma.exam.count({ where: { resultsPublished: false, results: { some: {} } } }),
    ]);
    out.exams = { upcoming, kpis: { pendingEvaluations: pendingEval, resultsToPublish: toPublish } };
  }

  if (userCan(req, 'approvals:act')) {
    const pending = await prisma.approvalRequest.findMany({ where: { status: 'PENDING' }, orderBy: { createdAt: 'asc' }, take: 200 });
    out.approvals = { awaitingMe: pending.filter((p) => canActOn(u, p)).slice(0, 8) };
  }
  res.json(out);
}));

// ── Reports (FR-RPT-01/02) ──
/** batchIds: null = unrestricted; otherwise only these batches (faculty, DSH-09 / RPT-02). */
type ReportFn = (q: { from: Date; to: Date; batchIds: string[] | null; [k: string]: any }) => Promise<Record<string, unknown>[]>;
const inBatches = (col: string, ids: string[] | null) => (ids ? (ids.length ? Prisma.sql`AND ${Prisma.raw(col)} IN (${Prisma.join(ids)})` : Prisma.sql`AND 0`) : Prisma.empty);
export const REPORTS: Record<string, { title: string; perm: string[]; run: ReportFn; columns?: string[]; noDates?: boolean }> = {
  students: {
    title: 'Student list', perm: ['students:read'],
    run: async ({ from, to }) => (await prisma.student.findMany({ where: { admissionDate: { gte: from, lte: to } }, include: { course: true, batch: true }, orderBy: { studentCode: 'asc' } }))
      .map((s) => ({ ID: s.studentCode, Name: s.fullName, Phone: s.phone, Email: s.email, Course: s.course.name, Batch: s.batch?.code ?? '', Status: s.status, Admitted: s.admissionDate.toISOString().slice(0, 10) })),
  },
  'batch-strength': {
    title: 'Course / batch strength', perm: ['students:read', 'academics:read'],
    run: async () => (await prisma.batch.findMany({ include: { course: true, _count: { select: { students: true } } }, orderBy: { code: 'asc' } }))
      .map((b) => ({ Batch: b.code, Course: b.course.name, Status: b.status, Capacity: b.capacity, Enrolled: b._count.students, Utilisation: `${Math.round((b._count.students / b.capacity) * 100)}%` })),
  },
  admissions: {
    title: 'Admissions by course & source', perm: ['reports:read'],
    run: async ({ from, to }) => prisma.$queryRaw`
      SELECT c.name "Course", COALESCE(l.source, 'direct') "Source", COUNT(*) "Admissions"
      FROM students s JOIN courses c ON c.id = s."courseId" LEFT JOIN leads l ON l."studentId" = s.id
      WHERE s."admissionDate" BETWEEN ${dbDate(from)} AND ${dbDate(to)} GROUP BY 1, 2 ORDER BY 3 DESC`,
  },
  leads: {
    title: 'Leads by source / status / owner', perm: ['leads:read_all'],
    run: async ({ from, to }) => prisma.$queryRaw`
      SELECT l.source "Source", l.status "Status", COALESCE(u.name, 'Unassigned') "Owner", COUNT(*) "Leads",
        CAST(ROUND(AVG(julianday('now') - julianday(l."createdAt"))) AS INTEGER) "Avg age (days)"
      FROM leads l LEFT JOIN users u ON u.id = l."ownerId" WHERE l."createdAt" BETWEEN ${dbDate(from)} AND ${dbDate(to)} GROUP BY 1, 2, 3 ORDER BY 4 DESC`,
  },
  funnel: {
    title: 'Conversion funnel', perm: ['leads:read_all'],
    run: async ({ from, to }) => {
      const rows = await prisma.lead.groupBy({ by: ['status'], where: { createdAt: { gte: from, lte: to } }, _count: true });
      const order = ['NEW', 'CONTACTED', 'INTERESTED', 'COUNSELLED', 'APPLICATION', 'ADMITTED'];
      const total = rows.reduce((s, r) => s + r._count, 0);
      return order.map((st, i) => {
        const reached = rows.filter((r) => order.indexOf(r.status) >= i).reduce((s, r) => s + r._count, 0);
        return { Stage: st, Reached: reached, 'Of total': total ? `${Math.round((reached / total) * 100)}%` : '0%' };
      });
    },
  },
  'lost-reasons': {
    title: 'Lost-reason analysis', perm: ['leads:read_all'],
    run: async ({ from, to }) => prisma.$queryRaw`SELECT status "Status", COALESCE("closeReason", '—') "Reason", COUNT(*) "Leads" FROM leads WHERE status IN ('LOST','JUNK','NOT_INTERESTED') AND "updatedAt" BETWEEN ${dbDate(from)} AND ${dbDate(to)} GROUP BY 1, 2 ORDER BY 3 DESC`,
  },
  counselors: {
    title: 'Counselor performance', perm: ['leads:read_all'],
    run: async ({ from, to }) => prisma.$queryRaw`
      SELECT u.name "Counselor",
        (SELECT COUNT(*) FROM leads l WHERE l."ownerId" = u.id AND l."createdAt" BETWEEN ${dbDate(from)} AND ${dbDate(to)}) "Leads",
        (SELECT COUNT(*) FROM lead_activities a WHERE a."userId" = u.id AND a.type IN ('CALL','WHATSAPP','EMAIL','SMS','MEETING') AND a."createdAt" BETWEEN ${dbDate(from)} AND ${dbDate(to)}) "Contacts",
        (SELECT COUNT(*) FROM follow_ups f WHERE f."userId" = u.id AND f.status = 'DONE' AND f."dueAt" BETWEEN ${dbDate(from)} AND ${dbDate(to)}) "Follow-ups done",
        (SELECT COUNT(*) FROM follow_ups f WHERE f."userId" = u.id AND f."dueAt" BETWEEN ${dbDate(from)} AND ${dbDate(to)} AND f."dueAt" < ${dbDate(new Date())}) "Follow-ups due",
        (SELECT COUNT(*) FROM leads l WHERE l."ownerId" = u.id AND l.status = 'ADMITTED' AND l."updatedAt" BETWEEN ${dbDate(from)} AND ${dbDate(to)}) "Admissions"
      FROM users u JOIN user_roles ur ON ur."userId" = u.id JOIN roles r ON r.id = ur."roleId" WHERE r.key = 'counselor' ORDER BY 6 DESC`,
  },
  collections: {
    title: 'Fee collection', perm: ['finance:read'],
    run: async ({ from, to }) => (await prisma.payment.findMany({ where: { paidAt: { gte: from, lte: to } }, include: { student: true }, orderBy: { paidAt: 'asc' } }))
      .map((p) => ({ Receipt: p.receiptNumber, Date: p.paidAt.toISOString().slice(0, 10), Student: p.student.fullName, ID: p.student.studentCode, Mode: p.mode, Reference: p.reference ?? '', Amount: Number(p.amount), Status: p.status })),
  },
  'discounts-refunds': {
    title: 'Discounts, scholarships & refunds', perm: ['finance:read'],
    run: async ({ from, to }) => prisma.$queryRaw`
      SELECT 'Discount' "Kind", d.kind "Type", s."fullName" "Student", d.amount "Amount", d.reason "Reason", d.status "Status", substr(d."createdAt", 1, 10) "Date" FROM discounts d JOIN students s ON s.id = d."studentId" WHERE d."createdAt" BETWEEN ${dbDate(from)} AND ${dbDate(to)}
      UNION ALL
      SELECT 'Refund', '-', s."fullName", r.amount, r.reason, r.status, substr(r."createdAt", 1, 10) FROM refunds r JOIN students s ON s.id = r."studentId" WHERE r."createdAt" BETWEEN ${dbDate(from)} AND ${dbDate(to)} ORDER BY 7`,
  },
  ledger: {
    title: 'Financial ledger', perm: ['finance:read'],
    run: async ({ from, to }) => prisma.$queryRaw`
      SELECT substr(e."createdAt", 1, 10) "Date", s."studentCode" "ID", s."fullName" "Student", e.type "Type", e.narration "Narration", e.debit "Debit", e.credit "Credit"
      FROM ledger_entries e JOIN students s ON s.id = e."studentId" WHERE e."createdAt" BETWEEN ${dbDate(from)} AND ${dbDate(to)} ORDER BY e."createdAt"`,
  },
  attendance: {
    title: 'Attendance by student', perm: ['academics:read'],
    run: async ({ from, to, batchIds }) => prisma.$queryRaw`
      SELECT c.name "Course", b.code "Batch", s."studentCode" "ID", s."fullName" "Student", COUNT(a.id) "Sessions",
        SUM(CASE WHEN a.status IN ('PRESENT','LATE') THEN 1 ELSE 0 END) "Attended",
        ROUND(100.0 * SUM(CASE WHEN a.status IN ('PRESENT','LATE') THEN 1 ELSE 0 END) / NULLIF(COUNT(a.id), 0), 1) "%"
      FROM attendance a JOIN students s ON s.id = a."studentId" JOIN timetable_sessions t ON t.id = a."sessionId" JOIN batches b ON b.id = t."batchId" JOIN courses c ON c.id = b."courseId"
      WHERE t."startsAt" BETWEEN ${dbDate(from)} AND ${dbDate(to)} ${inBatches('b.id', batchIds)} GROUP BY 1, 2, 3, 4 ORDER BY 2, 7`,
  },
  'exam-results': {
    title: 'Examination results', perm: ['exams:read'],
    run: async ({ from, to, batchIds }) => prisma.$queryRaw`
      SELECT e.title "Exam", e.type "Type", s."studentCode" "ID", s."fullName" "Student", r.marks "Marks", e."totalMarks" "Total", r.percentage "%", r.grade "Grade", CASE WHEN r.passed THEN 'Pass' ELSE 'Fail' END "Result", CASE WHEN e."resultsPublished" THEN 'Yes' ELSE 'No' END "Published"
      FROM results r JOIN exams e ON e.id = r."examId" JOIN students s ON s.id = r."studentId" WHERE e."startAt" BETWEEN ${dbDate(from)} AND ${dbDate(to)} ${inBatches('e."batchId"', batchIds)} ORDER BY 1, 5 DESC`,
  },
  // ── Administration phase (client document §4): marks, staff, staff attendance, fee dues, pending documents ──
  'internal-marks': {
    title: 'Internal marks', perm: ['academics:read'], columns: ['Course', 'Batch', 'Subject', 'Assessment', 'Status', 'ID', 'Student', 'Marks', 'Out of', '%'],
    run: async ({ from, to, batchIds }) => prisma.$queryRaw`
      SELECT c.name "Course", b.code "Batch", sub.name "Subject", sh.title "Assessment", sh.status "Status", s."studentCode" "ID", s."fullName" "Student",
        CASE WHEN m.absent THEN 'AB' ELSE m.marks END "Marks", sh."maxMarks" "Out of",
        CASE WHEN m.absent OR m.marks IS NULL THEN NULL ELSE ROUND(100.0 * m.marks / sh."maxMarks", 1) END "%"
      FROM internal_marks m JOIN internal_mark_sheets sh ON sh.id = m."sheetId" JOIN students s ON s.id = m."studentId" JOIN batches b ON b.id = sh."batchId" JOIN courses c ON c.id = b."courseId" JOIN subjects sub ON sub.id = sh."subjectId"
      WHERE sh."updatedAt" BETWEEN ${dbDate(from)} AND ${dbDate(to)} ${inBatches('b.id', batchIds)} ORDER BY 2, 3, 4, 7`,
  },
  staff: {
    title: 'Staff directory', perm: ['users:read'], noDates: true, columns: ['Name', 'Username', 'Roles', 'Department', 'Designation', 'Joining date', 'Active', 'Last sign-in'],
    run: async () => (await prisma.user.findMany({ where: { roles: { none: { role: { key: { in: ['student', 'parent'] } } } } }, include: { roles: { include: { role: true } }, department: true }, orderBy: { name: 'asc' } }))
      .map((u) => ({ Name: u.name, Username: u.username, Roles: u.roles.map((r) => r.role.name).join(', '), Department: u.department?.name ?? '', Designation: u.designation ?? '', 'Joining date': u.joiningDate?.toISOString().slice(0, 10) ?? '', Active: u.isActive ? 'Yes' : 'No', 'Last sign-in': u.lastLoginAt?.toISOString().slice(0, 10) ?? '' })),
  },
  'staff-attendance': {
    title: 'Staff attendance (check-in)', perm: ['checkin:manage', 'users:manage'], columns: ['Staff', 'Days checked in', 'By QR', 'Manual', 'Online classes', 'Offline', 'Checked out'],
    run: async ({ from, to }) => prisma.$queryRaw`
      SELECT u.name "Staff", COUNT(*) "Days checked in", SUM(CASE WHEN c.method = 'QR' THEN 1 ELSE 0 END) "By QR", SUM(CASE WHEN c.method = 'MANUAL' THEN 1 ELSE 0 END) "Manual",
        SUM(CASE WHEN c.mode = 'ONLINE' THEN 1 ELSE 0 END) "Online classes", SUM(CASE WHEN c.mode = 'OFFLINE' THEN 1 ELSE 0 END) "Offline", SUM(CASE WHEN c."checkOutAt" IS NOT NULL THEN 1 ELSE 0 END) "Checked out"
      FROM staff_checkins c JOIN users u ON u.id = c."userId" WHERE c.date BETWEEN ${from.toISOString().slice(0, 10)} AND ${to.toISOString().slice(0, 10)} GROUP BY u.id, u.name ORDER BY 1`,
  },
  'fee-dues': {
    title: 'Fee dues by student', perm: ['finance:read'], columns: ['Course', 'Batch', 'ID', 'Student', 'Phone', 'Installments due', 'Amount due', 'Oldest due date', 'Days overdue'],
    run: async ({ to }) => prisma.$queryRaw`
      SELECT c.name "Course", COALESCE(b.code, '') "Batch", s."studentCode" "ID", s."fullName" "Student", s.phone "Phone", COUNT(i.id) "Installments due",
        ROUND(SUM(i.amount - i."paidAmount"), 2) "Amount due", substr(MIN(i."dueDate"), 1, 10) "Oldest due date",
        CAST(MAX(0, julianday('now') - julianday(MIN(i."dueDate"))) AS INTEGER) "Days overdue"
      FROM installments i JOIN fee_plans p ON p.id = i."feePlanId" JOIN students s ON s.id = p."studentId" JOIN courses c ON c.id = s."courseId" LEFT JOIN batches b ON b.id = s."batchId"
      WHERE i.status IN ('DUE', 'PARTIAL') AND i."dueDate" <= ${dbDate(to)} AND i.amount > i."paidAmount"
      GROUP BY s.id ORDER BY 7 DESC`,
  },
  'loan-status': {
    title: 'Education loans', perm: ['finance:read'], noDates: true, columns: ['Course', 'Batch', 'ID', 'Student', 'City', 'Bank', 'Branch', 'Stage', 'Days in stage', 'Requested', 'Sanctioned', 'Missing documents', 'Flags', 'Follow-up'],
    run: async () => {
      const { loanView } = await import('../services/financeDesk');
      const ls = await prisma.educationLoan.findMany({ include: { student: { select: { fullName: true, studentCode: true, city: true, course: { select: { name: true } }, batch: { select: { code: true } } } } }, orderBy: { stageChangedAt: 'asc' } });
      return ls.map((l) => { const v = loanView(l); return { Course: l.student.course?.name ?? '', Batch: l.student.batch?.code ?? '', ID: l.student.studentCode, Student: l.student.fullName, City: l.student.city ?? '', Bank: l.bank, Branch: l.branch ?? '', Stage: v.stageLabel, 'Days in stage': v.daysInStage, Requested: Number(l.amountRequested), Sanctioned: l.amountSanctioned != null ? Number(l.amountSanctioned) : '', 'Missing documents': v.missing.join(', '), Flags: v.flags.join('; '), 'Follow-up': l.followUpAt ? l.followUpAt.toISOString().slice(0, 10) : '' }; });
    },
  },
  'emi-due': {
    title: 'EMIs due in the period', perm: ['finance:read'], columns: ['Course', 'Batch', 'ID', 'Student', 'Due date', 'Amount', 'Paid', 'Balance', 'Status'],
    run: async ({ from, to }) => (await prisma.installment.findMany({ where: { dueDate: { gte: from, lte: to }, status: { not: 'SUPERSEDED' } }, orderBy: { dueDate: 'asc' }, include: { feePlan: { select: { student: { select: { fullName: true, studentCode: true, course: { select: { name: true } }, batch: { select: { code: true } } } } } } } }))
      .map((i) => ({ Course: i.feePlan.student.course?.name ?? '', Batch: i.feePlan.student.batch?.code ?? '', ID: i.feePlan.student.studentCode, Student: i.feePlan.student.fullName, 'Due date': i.dueDate.toISOString().slice(0, 10), Amount: Number(i.amount), Paid: Number(i.paidAmount), Balance: Math.round((Number(i.amount) - Number(i.paidAmount)) * 100) / 100, Status: i.status })),
  },
  'expenses': {
    title: 'Expenses', perm: ['finance:read'], columns: ['Number', 'Date', 'Category', 'Payee', 'Amount', 'Mode', 'Status', 'Description'],
    run: async ({ from, to }) => (await prisma.expense.findMany({ where: { spentOn: { gte: from.toISOString().slice(0, 10), lte: to.toISOString().slice(0, 10) } }, orderBy: { spentOn: 'asc' } }))
      .map((e) => ({ Number: e.number, Date: e.spentOn, Category: e.category, Payee: e.payee, Amount: Number(e.amount), Mode: e.mode, Status: e.status, Description: e.description })),
  },
  'staff-leave': {
    title: 'Staff leave', perm: ['hr:read'], columns: ['Staff', 'Department', 'Type', 'From', 'To', 'Days', 'Status', 'Reason'],
    run: async ({ from, to }) => {
      const { LEAVE_TYPES } = await import('../services/hr');
      const f = from.toISOString().slice(0, 10), t = to.toISOString().slice(0, 10);
      return (await prisma.leaveRequest.findMany({ where: { fromDate: { lte: t }, toDate: { gte: f } }, include: { user: { select: { name: true, department: { select: { name: true } } } } }, orderBy: { fromDate: 'asc' } }))
        .map((l) => ({ Staff: l.user.name, Department: l.user.department?.name ?? '', Type: (LEAVE_TYPES as any)[l.type]?.label ?? l.type, From: l.fromDate, To: l.toDate, Days: l.days, Status: l.status, Reason: l.reason }));
    },
  },
  'students-at-risk': {
    title: 'Students at risk (attendance, fees and marks together; current)', perm: ['academics:manage', 'students:manage'], noDates: true,
    columns: ['Course', 'Batch', 'ID', 'Student', 'Signals', 'Attendance', 'Attendance trend', 'Fees overdue', 'Internal marks', 'Flags'],
    run: async () => (await import('../services/insights')).studentsAtRisk(),
  },
  'recruitment-pipeline': {
    title: 'Recruitment pipeline (applicants by stage, current)', perm: ['hr:read', 'hr:manage'], noDates: true,
    columns: ['Opening', 'Department', 'Status', 'Vacancies', 'Applicants', 'Open applicants', 'Applied', 'Screening', 'Shortlisted', 'Interview', 'Offered', 'Hired', 'Rejected', 'Withdrawn'],
    run: async () => {
      const openings = await prisma.jobOpening.findMany({ orderBy: [{ status: 'asc' }, { createdAt: 'desc' }] });
      const rows = await prisma.jobApplicant.groupBy({ by: ['openingId', 'stage'], _count: { _all: true } });
      const n = (id: string, st: string) => rows.find((x) => x.openingId === id && x.stage === st)?._count._all ?? 0;
      const STAGE_COLS: [string, string][] = [['Applied', 'APPLIED'], ['Screening', 'SCREENING'], ['Shortlisted', 'SHORTLISTED'], ['Interview', 'INTERVIEW'], ['Offered', 'OFFERED'], ['Hired', 'HIRED'], ['Rejected', 'REJECTED'], ['Withdrawn', 'WITHDRAWN']];
      return openings.map((o) => {
        const by = Object.fromEntries(STAGE_COLS.map(([col, st]) => [col, n(o.id, st)]));
        const total = Object.values(by).reduce((s, v) => s + v, 0);
        return { Opening: o.title, Department: o.department ?? '', Status: o.status, Vacancies: o.vacancies, Applicants: total, 'Open applicants': total - by.Hired - by.Rejected - by.Withdrawn, ...by };
      });
    },
  },
  'staff-hr-attendance': {
    title: 'Staff attendance, leave and flags (HR, month of the start date)', perm: ['hr:read'], columns: ['Staff', 'Department', 'Working days', 'Present', 'Late', 'Paid leave', 'Unpaid leave', 'Missed check-in', 'Flags'],
    run: async ({ from }) => {
      const { monthAttendance, attendanceFlags } = await import('../services/hr');
      const { getSettings } = await import('../lib/settings');
      const hr = (await getSettings()).hr;
      const month = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(from).slice(0, 7);
      const users = await prisma.user.findMany({ where: { isActive: true, roles: { some: { role: { key: { notIn: ['student', 'parent'] } } } } }, select: { id: true, name: true, department: { select: { name: true } } }, orderBy: { name: 'asc' } });
      const att = await monthAttendance(users.map((u) => u.id), month);
      return users.map((u) => { const a = att.get(u.id)!; return { Staff: u.name, Department: u.department?.name ?? '', 'Working days': a.summary.workingDays, Present: a.summary.present, Late: a.summary.late, 'Paid leave': a.summary.paidLeave, 'Unpaid leave': a.summary.unpaidLeave, 'Missed check-in': a.summary.absent, Flags: attendanceFlags(a.summary, a.days, hr).join('; ') }; });
    },
  },
  'sales-callers': {
    title: 'Sales by caller', perm: ['leads:read_all'], columns: ['Caller', 'New leads', 'Calls made', 'Connected', 'Connect %', 'Interested', 'Follow-ups due', 'Overdue', 'Conversions', 'Messages sent'],
    run: async ({ from, to }) => (await import('./sales')).salesReport(from, to).then((r) => r.rows),
  },
  'documents-pending': {
    title: 'Student documents pending', perm: ['documents:verify', 'students:manage'], noDates: true, columns: ['Course', 'Batch', 'ID', 'Student', 'Missing', 'Awaiting verification', 'Rejected', 'Possibly unreadable'],
    run: async () => pendingDocuments(),
  },
};

/** Per current student: mandatory document types not yet given, uploads waiting for verification, and rejected ones. */
export async function pendingDocuments() {
  const [types, students] = await Promise.all([
    prisma.masterItem.findMany({ where: { type: 'document_type', isActive: true } }),
    prisma.student.findMany({ where: { status: { in: ['ADMITTED', 'ACTIVE'] } }, include: { documents: { select: { type: true, status: true, storagePath: true } }, course: { select: { name: true } }, batch: { select: { code: true } } }, orderBy: { fullName: 'asc' } }),
  ]);
  const label = (code: string) => types.find((t) => t.code === code)?.label ?? code;
  // Possibly unreadable: file-quality flags recorded at upload (no document leaves the server).
  const names = students.flatMap((s) => s.documents.filter((d) => d.status !== 'REJECTED').map((d) => d.storagePath));
  const checks = new Map<string, string[]>();
  for (let i = 0; i < names.length; i += 80) { // D1: at most 100 bound parameters per query
    for (const c of await prisma.fileCheck.findMany({ where: { storageName: { in: names.slice(i, i + 80) } } })) if (Array.isArray(c.flags) && c.flags.length) checks.set(c.storageName, c.flags as string[]);
  }
  const mandatory = types.filter((t) => (t.meta as any)?.mandatory);
  return students.map((s) => {
    const missing = mandatory.filter((m) => !s.documents.some((d) => d.type === m.code && d.status !== 'REJECTED')).map((m) => m.label);
    const pending = s.documents.filter((d) => d.status === 'PENDING').map((d) => label(d.type));
    const rejected = s.documents.filter((d) => d.status === 'REJECTED' && !s.documents.some((x) => x.type === d.type && x.status !== 'REJECTED')).map((d) => label(d.type));
    const unreadable = s.documents.filter((d) => d.status !== 'REJECTED' && checks.has(d.storagePath)).map((d) => `${label(d.type)} (${checks.get(d.storagePath)![0]})`);
    return { Course: s.course.name, Batch: s.batch?.code ?? '', ID: s.studentCode, Student: s.fullName, Missing: missing.join(', '), 'Awaiting verification': pending.join(', '), Rejected: rejected.join(', '), 'Possibly unreadable': unreadable.join('; '), _studentId: s.id };
  }).filter((r) => r.Missing || r['Awaiting verification'] || r.Rejected || r['Possibly unreadable']);
}

r.get('/reports', can('reports:read'), ah(async (req, res) => {
  res.json({ items: Object.entries(REPORTS).filter(([, v]) => v.perm.some((p) => userCan(req, p))).map(([key, v]) => ({ key, title: v.title, noDates: !!v.noDates })) });
}));

/** Runs a report with the caller's permissions and batch scope. Used by the Reports page and the plain-English questions. */
export async function runReport(req: Request, key: string, from: Date, to: Date) {
  const rep = REPORTS[key];
  if (!rep) throw badRequest('Unknown report');
  if (!rep.perm.some((p) => userCan(req, p))) throw forbidden('You do not have access to this report.'); // 403, not 400
  if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) throw badRequest('Invalid date range.');
  const rows = (await rep.run({ from, to, batchIds: await batchScopeIds(req.user!) })).map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, typeof v === 'bigint' ? Number(v) : v])));
  return { title: rep.title, rows, noDates: !!rep.noDates };
}
const visible = (rows: Record<string, unknown>[]) => rows.map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => !k.startsWith('_'))));

r.get('/reports/:key', can('reports:read'), ah(async (req, res) => {
  const from = req.query.from ? new Date(String(req.query.from)) : new Date(Date.now() - 30 * 864e5);
  const to = req.query.to ? new Date(String(req.query.to) + 'T23:59:59') : new Date();
  const { title, rows, noDates } = await runReport(req, req.params.key, from, to);
  const format = String(req.query.format ?? 'json');
  // RPT-08: every report run and export is audit-logged (filters + row count, never the data itself).
  await audit(prisma, req, format === 'json' ? 'REPORT_RUN' : 'REPORT_EXPORT', 'report', req.params.key, null, { from, to, rows: rows.length, format });
  const period = noDates ? `As of ${ddmmyyyy(new Date().toISOString().slice(0, 10))}` : `${ddmmyyyy(from.toISOString().slice(0, 10))} to ${ddmmyyyy(String(req.query.to ?? new Date().toISOString().slice(0, 10)))}`;
  if (format === 'csv') {
    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', `attachment; filename="${req.params.key}-${from.toISOString().slice(0, 10)}.csv"`);
    return res.send(toCsv(visible(rows)));
  }
  if (format === 'xlsx' || format === 'pdf') return sendTable(res, format, { filename: `${req.params.key}-${from.toISOString().slice(0, 10)}`, title, subtitle: period, rows: visible(rows), columns: REPORTS[req.params.key].columns });
  res.json({ title, from, to, rows, period });
}));

export default r;
