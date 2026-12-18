/**
 * HR phase (client document §5, payroll from §6), mounted at /hr:
 *   GET  /hr/meta, PUT /hr/settings                     leave types and allowances, working days, holidays
 *   GET/PATCH /hr/me                                    a staff member's own record, leave balance, attendance
 *   GET  /hr/staff, GET/PUT /hr/staff/:userId           staff records (HR and Admin see all; every view is audit-logged)
 *   POST /hr/staff/records                              create missing HR records for staff accounts
 *   GET/POST /hr/staff/:userId/salaries                 salary history (payroll permission only)
 *   GET  /hr/attendance                                 month attendance from teacher check-in, with flags
 *   POST /hr/leave, GET /hr/leave, GET /hr/leave/:id    leave requests (decided in the approval queue)
 *   POST /hr/leave/:id/cancel, POST /hr/leave/:id/cover cancel; assign a cover teacher from free slots
 *   /hr/payroll…                                        HR inputs → Finance salary sheet → Admin approval
 * Flags and suggestions are plain rules; people decide. Salary amounts are visible only with payroll permissions.
 */
import { Router, type Request } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma';
import { atomic, round2 } from '../lib/db';
import { ah, badRequest, conflict, forbidden, notFound } from '../lib/http';
import { can, userCan } from '../lib/auth';
import { audit } from '../lib/audit';
import { getSettings, invalidateSettings } from '../lib/settings';
import { isoDate, parseIsoDate, toCalendarDate } from '../lib/caldate';
import { ddmmyyyy, sendTable } from '../lib/exportFormats';
import { createApproval } from '../services/approvals';
import {
  DEFAULT_STAFF_DOCUMENTS, EMPLOYMENT_TYPES, EMPLOYMENT_TYPE_KEYS, LEAVE_TYPES, LEAVE_TYPE_KEYS, addDays, attendanceFlags, classesDuring, coverSuggestions,
  hrNow, inputChecks, leaveBalances, leaveDays, leaveFlags, monthAttendance, monthRange, payLine, salariesFor, sheetChecks, staffFlags, workingDays,
  type LeaveType,
} from '../services/hr';

const r = Router();

const NOT_STAFF = ['student', 'parent'];
const isStaff = (req: Request) => req.user!.roles.some((x) => !NOT_STAFF.includes(x));
function staffOnly(req: Request) {
  if (!isStaff(req)) throw forbidden('This is for staff.');
}
const staffWhere = { roles: { some: { role: { key: { notIn: NOT_STAFF } } } } };
const ISO = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD').refine((s) => !!parseIsoDate(s), 'Not a real date');
const MONTH = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Use YYYY-MM');
const canSeePay = (req: Request) => userCan(req, 'payroll:read') || userCan(req, 'payroll:manage');
const dmy = (iso: string | null | undefined) => (iso ? String(ddmmyyyy(iso)) : '');

// ───────────── Meta and settings ─────────────

r.get('/meta', ah(async (req, res) => {
  staffOnly(req);
  const { hr, today } = await hrNow();
  res.json({
    today, leaveTypes: LEAVE_TYPE_KEYS.map((k) => ({ value: k, label: LEAVE_TYPES[k].label, paid: LEAVE_TYPES[k].paid, allowance: LEAVE_TYPES[k].paid ? (hr.leaveAllowances[k] ?? 0) : null })),
    employmentTypes: Object.entries(EMPLOYMENT_TYPES).map(([value, label]) => ({ value, label })), defaultDocuments: DEFAULT_STAFF_DOCUMENTS,
    settings: hr,
  });
}));

export const hrSettingsSchema = z.object({
  workDays: z.array(z.number().int().min(0).max(6)).min(1).max(7),
  officeStart: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:MM'),
  lateGraceMinutes: z.number().int().min(0).max(120),
  leaveYearStartMonth: z.number().int().min(1).max(12),
  leaveAllowances: z.object({ CASUAL: z.number().min(0).max(60), SICK: z.number().min(0).max(60), EARNED: z.number().min(0).max(60) }),
  holidays: z.array(ISO).max(100),
  contractAlertDays: z.number().int().min(1).max(180),
  lateFlagCount: z.number().int().min(1).max(31),
  missedFlagCount: z.number().int().min(1).max(31),
}).partial();

r.put('/settings', can('hr:manage'), ah(async (req, res) => {
  const before = (await getSettings()).hr;
  const d = hrSettingsSchema.parse(req.body);
  const value = { ...before, ...d, ...(d.holidays && { holidays: [...new Set(d.holidays)].sort() }), ...(d.workDays && { workDays: [...new Set(d.workDays)].sort() }) };
  await atomic(async (tx) => {
    await tx.setting.upsert({ where: { key: 'hr' }, create: { key: 'hr', value }, update: { value } });
    await audit(tx, req, 'UPDATE', 'setting', 'hr', before, value);
  });
  invalidateSettings();
  res.json(value);
}));

// ───────────── My record ─────────────

r.get('/me', ah(async (req, res) => {
  staffOnly(req);
  const { hr, today } = await hrNow();
  const me = req.user!.id;
  const month = today.slice(0, 7);
  const [user, leaves, balances, att] = await Promise.all([
    prisma.user.findUnique({ where: { id: me }, select: { id: true, name: true, email: true, phone: true, designation: true, joiningDate: true, department: { select: { name: true } }, staffRecord: true } }),
    prisma.leaveRequest.findMany({ where: { userId: me }, orderBy: { fromDate: 'desc' }, take: 50 }),
    leaveBalances(me, today, hr),
    monthAttendance([me], month),
  ]);
  const a = att.get(me);
  res.json({ user, record: user?.staffRecord ?? null, flags: user?.staffRecord ? staffFlags(user.staffRecord, today, hr).filter((f) => f.startsWith('Missing') || f.startsWith('Document')) : [], leaves: leaves.map((l) => ({ ...l, typeLabel: LEAVE_TYPES[l.type as LeaveType]?.label })), balances, month, attendance: a ?? null });
}));

r.patch('/me', ah(async (req, res) => {
  staffOnly(req);
  const d = z.object({ address: z.string().trim().max(500).nullable().optional(), emergencyName: z.string().trim().max(100).nullable().optional(), emergencyPhone: z.string().trim().max(20).nullable().optional() }).parse(req.body);
  const before = await prisma.staffRecord.findUnique({ where: { userId: req.user!.id } });
  if (!before) throw badRequest('HR has not created your record yet.');
  const rec = await atomic(async (tx) => {
    const rec = await tx.staffRecord.update({ where: { id: before.id }, data: d });
    await audit(tx, req, 'UPDATE', 'staff_record', rec.id, { address: before.address, emergencyName: before.emergencyName, emergencyPhone: before.emergencyPhone }, d);
    return rec;
  });
  res.json(rec);
}));

// ───────────── Staff records ─────────────

r.get('/staff', can('hr:read'), ah(async (req, res) => {
  const q = z.object({ q: z.string().optional(), active: z.enum(['true', 'false', 'all']).default('true'), flagged: z.enum(['true']).optional() }).parse(req.query);
  const { hr, today } = await hrNow();
  const users = await prisma.user.findMany({
    where: { ...staffWhere, ...(q.active !== 'all' && { isActive: q.active === 'true' }), ...(q.q && { OR: [{ name: { contains: q.q } }, { username: { contains: q.q } }, { designation: { contains: q.q } }] }) },
    select: { id: true, name: true, username: true, designation: true, joiningDate: true, isActive: true, department: { select: { name: true } }, roles: { select: { role: { select: { key: true, name: true } } } }, staffRecord: true },
    orderBy: { name: 'asc' }, take: 500,
  });
  const sal = canSeePay(req) ? await salariesFor(users.map((u) => u.id), today.slice(0, 7)) : null;
  let items = users.map((u) => ({
    id: u.id, name: u.name, username: u.username, designation: u.designation, joiningDate: u.joiningDate, isActive: u.isActive, department: u.department?.name ?? null,
    roles: u.roles.map((x) => x.role.name), employeeCode: u.staffRecord?.employeeCode ?? null, employmentType: u.staffRecord?.employmentType ?? null,
    contractEnd: u.staffRecord?.contractEnd ?? null, hasRecord: !!u.staffRecord,
    flags: staffFlags(u.staffRecord, today, hr, sal ? { salarySet: sal.has(u.id) } : {}),
  }));
  if (q.flagged) items = items.filter((i) => i.flags.length);
  res.json({ items, totals: { staff: users.length, withoutRecord: items.filter((i) => !i.hasRecord).length, flagged: items.filter((i) => i.flags.length).length } });
}));

r.post('/staff/records', can('hr:manage'), ah(async (req, res) => {
  const missing = await prisma.user.findMany({ where: { ...staffWhere, isActive: true, staffRecord: null }, select: { id: true } });
  await atomic(async (tx) => {
    for (const u of missing) await tx.staffRecord.create({ data: { userId: u.id, documents: DEFAULT_STAFF_DOCUMENTS.map((name) => ({ name, received: false })) } });
    await audit(tx, req, 'CREATE', 'staff_record', null, null, { created: missing.length });
  });
  res.status(201).json({ created: missing.length });
}));

async function staffUser(id: string) {
  const u = await prisma.user.findFirst({ where: { id, ...staffWhere }, select: { id: true, name: true, username: true, email: true, phone: true, designation: true, joiningDate: true, isActive: true, departmentId: true, department: { select: { name: true } }, roles: { select: { role: { select: { name: true } } } }, staffRecord: true } });
  if (!u) throw notFound('Staff member not found');
  return u;
}

r.get('/staff/:userId', can('hr:read'), ah(async (req, res) => {
  const u = await staffUser(req.params.userId);
  const { hr, today } = await hrNow();
  const month = today.slice(0, 7);
  const [leaves, balances, att] = await Promise.all([
    prisma.leaveRequest.findMany({ where: { userId: u.id }, orderBy: { fromDate: 'desc' }, take: 30 }),
    leaveBalances(u.id, today, hr), monthAttendance([u.id], month),
  ]);
  const sal = canSeePay(req) ? await salariesFor([u.id], month) : null;
  const a = att.get(u.id);
  // Personal data: every view goes into the audit log (client document §5).
  await audit(prisma, req, 'VIEW', 'staff_record', u.id, null, null);
  res.json({
    ...u, roles: u.roles.map((x) => x.role.name), record: u.staffRecord, flags: staffFlags(u.staffRecord, today, hr, sal ? { salarySet: sal.has(u.id) } : {}),
    leaves: leaves.map((l) => ({ ...l, typeLabel: LEAVE_TYPES[l.type as LeaveType]?.label })), balances, month, attendance: a ? { ...a, flags: attendanceFlags(a.summary, a.days, hr) } : null,
  });
}));

const docSchema = z.object({ name: z.string().trim().min(2).max(80), received: z.boolean(), expiresOn: ISO.nullable().optional() });
r.put('/staff/:userId', can('hr:manage'), ah(async (req, res) => {
  const u = await staffUser(req.params.userId);
  const d = z.object({
    employeeCode: z.string().trim().max(30).nullable().optional(), employmentType: z.enum(EMPLOYMENT_TYPE_KEYS).optional(),
    contractStart: ISO.nullable().optional(), contractEnd: ISO.nullable().optional(), probationEnd: ISO.nullable().optional(), exitDate: ISO.nullable().optional(), dateOfBirth: ISO.nullable().optional(),
    address: z.string().trim().max(500).nullable().optional(), emergencyName: z.string().trim().max(100).nullable().optional(), emergencyPhone: z.string().trim().max(20).nullable().optional(),
    documents: z.array(docSchema).max(40).optional(), checkInRequired: z.boolean().optional(), shiftStart: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).nullable().optional(), notes: z.string().trim().max(2000).nullable().optional(),
    designation: z.string().trim().max(80).nullable().optional(), joiningDate: ISO.nullable().optional(), departmentId: z.string().nullable().optional(),
  }).parse(req.body);
  if (d.contractStart && d.contractEnd && d.contractEnd < d.contractStart) throw badRequest('The contract cannot end before it starts.');
  if (d.employeeCode) {
    const clash = await prisma.staffRecord.findFirst({ where: { employeeCode: d.employeeCode, userId: { not: u.id } }, select: { id: true } });
    if (clash) throw conflict('That employee code is already used.');
  }
  if (d.departmentId && !(await prisma.department.findUnique({ where: { id: d.departmentId } }))) throw badRequest('Unknown department');
  const { designation, joiningDate, departmentId, ...rec } = d;
  const out = await atomic(async (tx) => {
    const before = u.staffRecord;
    const saved = before
      ? await tx.staffRecord.update({ where: { id: before.id }, data: rec })
      : await tx.staffRecord.create({ data: { userId: u.id, documents: DEFAULT_STAFF_DOCUMENTS.map((name) => ({ name, received: false })), ...rec } as any });
    if (designation !== undefined || joiningDate !== undefined || departmentId !== undefined) {
      await tx.user.update({ where: { id: u.id }, data: { ...(designation !== undefined && { designation }), ...(joiningDate !== undefined && { joiningDate: joiningDate ? new Date(`${joiningDate}T00:00:00+05:30`) : null }), ...(departmentId !== undefined && { departmentId }) } });
    }
    await audit(tx, req, before ? 'UPDATE' : 'CREATE', 'staff_record', saved.id, before, { ...saved, designation, joiningDate, departmentId });
    return saved;
  });
  res.json(out);
}));

r.get('/staff/:userId/salaries', can('payroll:read', 'payroll:manage'), ah(async (req, res) => {
  const u = await staffUser(req.params.userId);
  const rows = await prisma.staffSalary.findMany({ where: { userId: u.id }, orderBy: [{ effectiveFrom: 'desc' }, { createdAt: 'desc' }] });
  const users = await prisma.user.findMany({ where: { id: { in: [...new Set(rows.map((x) => x.createdById))] } }, select: { id: true, name: true } });
  await audit(prisma, req, 'VIEW', 'staff_salary', u.id, null, null);
  res.json({ items: rows.map((x) => ({ ...x, monthlyAmount: Number(x.monthlyAmount), createdBy: users.find((y) => y.id === x.createdById)?.name ?? null })) });
}));

r.post('/staff/:userId/salaries', can('payroll:manage'), ah(async (req, res) => {
  const u = await staffUser(req.params.userId);
  const d = z.object({ monthlyAmount: z.coerce.number().positive().max(10_000_000), effectiveFrom: MONTH, note: z.string().trim().max(300).optional() }).parse(req.body);
  const locked = await prisma.payrollRun.findFirst({ where: { month: { gte: d.effectiveFrom }, status: 'APPROVED' }, select: { month: true } });
  if (locked) throw badRequest(`Payroll for ${locked.month} is already approved; a new salary can start from a later month.`);
  const row = await atomic(async (tx) => {
    const row = await tx.staffSalary.create({ data: { userId: u.id, monthlyAmount: round2(d.monthlyAmount), effectiveFrom: d.effectiveFrom, note: d.note ?? null, createdById: req.user!.id } });
    await audit(tx, req, 'CREATE', 'staff_salary', u.id, null, { monthlyAmount: row.monthlyAmount, effectiveFrom: row.effectiveFrom });
    return row;
  });
  res.status(201).json(row);
}));

// ───────────── Attendance ─────────────

r.get('/attendance', can('hr:read'), ah(async (req, res) => {
  const { hr, today } = await hrNow();
  const q = z.object({ month: MONTH.default(today.slice(0, 7)), format: z.enum(['json', 'xlsx', 'pdf']).default('json'), flagged: z.enum(['true']).optional() }).parse(req.query);
  const users = await prisma.user.findMany({ where: { ...staffWhere, isActive: true }, select: { id: true, name: true, designation: true, department: { select: { name: true } }, staffRecord: { select: { checkInRequired: true } } }, orderBy: { name: 'asc' } });
  const att = await monthAttendance(users.map((u) => u.id), q.month);
  let items = users.map((u) => {
    const a = att.get(u.id)!;
    return { user: { id: u.id, name: u.name, designation: u.designation, department: u.department?.name ?? null }, checkInRequired: u.staffRecord?.checkInRequired ?? true, summary: a.summary, days: a.days, flags: attendanceFlags(a.summary, a.days, hr) };
  });
  if (q.flagged) items = items.filter((i) => i.flags.length);
  if (q.format !== 'json') {
    await audit(prisma, req, 'REPORT_EXPORT', 'report', 'staff-attendance', null, { month: q.month });
    return sendTable(res, q.format, {
      filename: `staff-attendance-${q.month}`, title: 'Staff attendance', subtitle: `${dmy(monthRange(q.month).from)} to ${dmy(monthRange(q.month).to)}`,
      rows: items.map((i) => ({ Staff: i.user.name, Department: i.user.department ?? '', 'Working days': i.summary.workingDays, Present: i.summary.present, Late: i.summary.late, 'Paid leave': i.summary.paidLeave, 'Unpaid leave': i.summary.unpaidLeave, 'Missed check-in': i.summary.absent, Upcoming: i.summary.upcoming, Flags: i.flags.join('; ') })),
    });
  }
  res.json({ month: q.month, today, items });
}));

// ───────────── Leave ─────────────

const leaveView = (l: any) => ({ ...l, typeLabel: LEAVE_TYPES[l.type as LeaveType]?.label ?? l.type });

r.post('/leave', ah(async (req, res) => {
  staffOnly(req);
  const { hr, tz, today } = await hrNow();
  const d = z.object({ type: z.enum(LEAVE_TYPE_KEYS), fromDate: ISO, toDate: ISO, halfDay: z.boolean().default(false), reason: z.string().trim().min(3).max(500) }).parse(req.body);
  if (d.toDate < d.fromDate) throw badRequest('The leave cannot end before it starts.');
  if (d.halfDay && d.toDate !== d.fromDate) throw badRequest('A half day is for one date only.');
  if (d.fromDate < addDays(today, -7)) throw badRequest('Leave can be applied up to 7 days after it was taken.');
  if (d.toDate > addDays(today, 365)) throw badRequest('Leave can be applied up to a year ahead.');
  const days = leaveDays(d.fromDate, d.toDate, d.halfDay, hr);
  if (!days) throw badRequest('Those dates are holidays or days off; no leave is needed.');
  const me = req.user!.id;
  const overlap = await prisma.leaveRequest.findFirst({ where: { userId: me, status: { in: ['PENDING', 'APPROVED'] }, fromDate: { lte: d.toDate }, toDate: { gte: d.fromDate } } });
  if (overlap) throw conflict(`You already have leave from ${dmy(overlap.fromDate)} to ${dmy(overlap.toDate)}.`);
  const locked = await prisma.payrollRun.findFirst({ where: { month: { in: [d.fromDate.slice(0, 7), d.toDate.slice(0, 7)] }, status: 'APPROVED' }, select: { month: true } });
  if (locked) throw badRequest(`Payroll for ${locked.month} is already approved. Ask HR to record this leave.`);
  const flags = await leaveFlags({ userId: me, type: d.type, fromDate: d.fromDate, toDate: d.toDate, days }, hr, today);
  const classes = await classesDuring(me, d.fromDate, d.toDate, tz);
  if (classes.length) flags.push(`${classes.length} class${classes.length === 1 ? '' : 'es'} during the leave need cover`);
  const label = LEAVE_TYPES[d.type].label;
  const l = await atomic(async (tx) => {
    const l = await tx.leaveRequest.create({ data: { userId: me, type: d.type, fromDate: d.fromDate, toDate: d.toDate, halfDay: d.halfDay, days, reason: d.reason, flags } });
    const appr = await createApproval(tx, {
      type: 'LEAVE', entityType: 'leave_request', entityId: l.id, requestedById: me,
      title: `${req.user!.name ?? 'Staff'}: ${label}, ${dmy(d.fromDate)}${d.toDate !== d.fromDate ? ` to ${dmy(d.toDate)}` : ''} (${days} day${days === 1 ? '' : 's'})`,
      payload: { userId: me, type: d.type, fromDate: d.fromDate, toDate: d.toDate, halfDay: d.halfDay, days, reason: d.reason, flags, classes: classes.length },
    });
    await tx.leaveRequest.update({ where: { id: l.id }, data: { approvalRequestId: appr.id } });
    await audit(tx, req, 'CREATE', 'leave_request', l.id, null, { type: d.type, fromDate: d.fromDate, toDate: d.toDate, days });
    return { ...l, approvalRequestId: appr.id };
  });
  res.status(201).json(leaveView(l));
}));

r.get('/leave', can('hr:read'), ah(async (req, res) => {
  const { today } = await hrNow();
  const q = z.object({ status: z.enum(['PENDING', 'APPROVED', 'REJECTED', 'CANCELLED']).optional(), month: MONTH.optional(), userId: z.string().optional(), format: z.enum(['json', 'xlsx', 'pdf']).default('json') }).parse(req.query);
  const range = q.month ? monthRange(q.month) : null;
  const items = await prisma.leaveRequest.findMany({
    where: { ...(q.status && { status: q.status }), ...(q.userId && { userId: q.userId }), ...(range && { fromDate: { lte: range.to }, toDate: { gte: range.from } }) },
    include: { user: { select: { id: true, name: true, designation: true, department: { select: { name: true } } } } }, orderBy: [{ fromDate: 'desc' }], take: 500,
  });
  if (q.format !== 'json') {
    await audit(prisma, req, 'REPORT_EXPORT', 'report', 'staff-leave', null, { ...q });
    return sendTable(res, q.format, {
      filename: `staff-leave-${q.month ?? 'all'}`, title: 'Staff leave', subtitle: range ? `${dmy(range.from)} to ${dmy(range.to)}` : 'All dates',
      rows: items.map((l) => ({ Staff: l.user.name, Department: l.user.department?.name ?? '', Type: LEAVE_TYPES[l.type as LeaveType]?.label ?? l.type, From: l.fromDate, To: l.toDate, Days: l.days, Status: l.status, Reason: l.reason, Flags: (l.flags as string[]).join('; ') })),
    });
  }
  res.json({ today, items: items.map(leaveView), totals: { pending: items.filter((l) => l.status === 'PENDING').length, onLeaveToday: items.filter((l) => l.status === 'APPROVED' && l.fromDate <= today && l.toDate >= today).length } });
}));

async function getLeave(req: Request) {
  const l = await prisma.leaveRequest.findUnique({ where: { id: req.params.id }, include: { user: { select: { id: true, name: true, designation: true, department: { select: { name: true } } } } } });
  if (!l) throw notFound('Leave request not found');
  return l;
}

r.get('/leave/:id', ah(async (req, res) => {
  staffOnly(req);
  const l = await getLeave(req);
  const hrView = userCan(req, 'hr:read') || userCan(req, 'academics:manage');
  if (l.userId !== req.user!.id && !hrView) throw forbidden('You can see only your own leave.');
  const { hr, tz, today } = await hrNow();
  const balances = await leaveBalances(l.userId, l.fromDate, hr);
  const cover = hrView && ['PENDING', 'APPROVED'].includes(l.status) && l.toDate >= today ? await coverSuggestions(l.userId, l.fromDate < today ? today : l.fromDate, l.toDate, tz) : [];
  res.json({ ...leaveView(l), balances, cover, canAssignCover: (userCan(req, 'hr:manage') || userCan(req, 'academics:manage')) && l.status === 'APPROVED' });
}));

r.post('/leave/:id/cancel', ah(async (req, res) => {
  staffOnly(req);
  const l = await getLeave(req);
  const { today } = await hrNow();
  const own = l.userId === req.user!.id;
  const hrm = userCan(req, 'hr:manage');
  if (!own && !hrm) throw forbidden('You can cancel only your own leave.');
  if (l.status === 'PENDING') { if (!own && !hrm) throw forbidden(); }
  else if (l.status === 'APPROVED') {
    if (l.fromDate <= today && !hrm) throw badRequest('This leave has started; ask HR to cancel it.');
    if (l.toDate < today) throw badRequest('This leave is over and cannot be cancelled.');
  } else throw badRequest(`This leave is already ${l.status.toLowerCase()}.`);
  const locked = await prisma.payrollRun.findFirst({ where: { month: { in: [l.fromDate.slice(0, 7), l.toDate.slice(0, 7)] }, status: 'APPROVED' }, select: { month: true } });
  if (locked) throw badRequest(`Payroll for ${locked.month} is already approved.`);
  const { note } = z.object({ note: z.string().trim().max(300).optional() }).parse(req.body ?? {});
  await atomic(async (tx) => {
    await tx.leaveRequest.update({ where: { id: l.id }, data: { status: 'CANCELLED', decisionNote: note ?? (own ? 'Cancelled by the staff member' : 'Cancelled by HR'), decidedById: req.user!.id, decidedAt: new Date() } });
    if (l.status === 'PENDING' && l.approvalRequestId) await tx.approvalRequest.updateMany({ where: { id: l.approvalRequestId, status: 'PENDING' }, data: { status: 'CANCELLED' } });
    await audit(tx, req, 'CANCEL', 'leave_request', l.id, { status: l.status }, { status: 'CANCELLED', note: note ?? null });
  });
  res.json({ ok: true });
}));

r.post('/leave/:id/cover', can('hr:manage', 'academics:manage'), ah(async (req, res) => {
  const l = await getLeave(req);
  if (l.status !== 'APPROVED') throw badRequest('Cover can be assigned once the leave is approved.');
  const d = z.object({ sessionId: z.string(), facultyId: z.string() }).parse(req.body);
  const { tz } = await hrNow();
  const out = await atomic(async (tx) => {
    await tx.lock(`timetable:${d.sessionId}`);
    const s = await tx.timetableSession.findUnique({ where: { id: d.sessionId } });
    if (!s || s.cancelled) throw notFound('Class not found');
    const day = isoDate(toCalendarDate(s.startsAt, tz));
    if (s.facultyId !== l.userId || day < l.fromDate || day > l.toDate) throw badRequest('This class is not one of the leave days of this teacher.');
    if (s.startsAt.getTime() < Date.now()) throw badRequest('This class has already started.');
    const t = await tx.user.findFirst({ where: { id: d.facultyId, isActive: true, faculty: { isNot: null } }, select: { id: true, name: true } });
    if (!t) throw badRequest('Choose an active teacher.');
    const clash = await tx.timetableSession.findFirst({ where: { facultyId: t.id, cancelled: false, startsAt: { lt: s.endsAt }, endsAt: { gt: s.startsAt } }, select: { id: true } });
    if (clash) throw conflict(`${t.name} has another class at this time.`);
    const away = await tx.leaveRequest.findFirst({ where: { userId: t.id, status: 'APPROVED', fromDate: { lte: day }, toDate: { gte: day } }, select: { id: true } });
    if (away) throw conflict(`${t.name} is on leave that day.`);
    await tx.timetableSession.update({ where: { id: s.id }, data: { facultyId: t.id } });
    const cover = [...((l.cover as any[]) ?? []), { sessionId: s.id, fromFacultyId: l.userId, toFacultyId: t.id, toName: t.name, startsAt: s.startsAt, at: new Date(), by: req.user!.id }];
    await tx.leaveRequest.update({ where: { id: l.id }, data: { cover } });
    await audit(tx, req, 'ASSIGN_COVER', 'timetable_session', s.id, { facultyId: l.userId }, { facultyId: t.id, leaveId: l.id });
    return { sessionId: s.id, facultyId: t.id, name: t.name };
  });
  res.json(out);
}));

// ───────────── Payroll ─────────────

const PAY_PERMS = ['hr:manage', 'payroll:read', 'payroll:manage'] as const;

async function buildInputs(month: string) {
  const { hr, tz } = await hrNow();
  const { from, to } = monthRange(month);
  const staff = await prisma.user.findMany({
    where: { ...staffWhere, staffRecord: { isNot: null }, OR: [{ isActive: true }, { staffRecord: { exitDate: { gte: from } } }] },
    select: { id: true, joiningDate: true, staffRecord: { select: { exitDate: true } } },
  });
  const eligible = staff.filter((u) => !(u.staffRecord?.exitDate && u.staffRecord.exitDate < from) && !(u.joiningDate && isoDate(toCalendarDate(u.joiningDate, tz)) > to));
  const att = await monthAttendance(eligible.map((u) => u.id), month);
  return {
    workingDays: workingDays(from, to, hr),
    lines: eligible.map((u) => {
      const s = att.get(u.id)!.summary;
      // Days still ahead (or today without a check-in yet) are counted as present; HR can adjust with a note.
      const present = round2(s.present + s.upcoming + s.pending);
      return { userId: u.id, workingDays: s.workingDays, presentDays: present, paidLeaveDays: s.paidLeave, unpaidLeaveDays: s.unpaidLeave, absentDays: s.absent, lateCount: s.late, lopDays: round2(s.unpaidLeave + s.absent) };
    }),
  };
}

async function loadRun(month: string) {
  const run = await prisma.payrollRun.findUnique({ where: { month }, include: { lines: { include: { user: { select: { id: true, name: true, designation: true, department: { select: { name: true } } } } }, orderBy: { user: { name: 'asc' } } } } });
  return run;
}

async function prevNets(month: string) {
  const prev = await prisma.payrollRun.findFirst({ where: { month: { lt: month }, status: 'APPROVED' }, orderBy: { month: 'desc' }, include: { lines: { select: { userId: true, net: true } } } });
  return new Map((prev?.lines ?? []).filter((l) => l.net != null).map((l) => [l.userId, Number(l.net)]));
}

function runView(run: NonNullable<Awaited<ReturnType<typeof loadRun>>>, pay: boolean, prev: Map<string, number>) {
  const lines = run.lines.map((l) => {
    const base = { id: l.id, user: l.user, workingDays: l.workingDays, presentDays: l.presentDays, paidLeaveDays: l.paidLeaveDays, unpaidLeaveDays: l.unpaidLeaveDays, absentDays: l.absentDays, lateCount: l.lateCount, lopDays: l.lopDays, computedLop: round2(l.unpaidLeaveDays + l.absentDays), adjustNote: l.adjustNote };
    return pay ? { ...base, monthlySalary: l.monthlySalary != null ? Number(l.monthlySalary) : null, baseAmount: l.baseAmount != null ? Number(l.baseAmount) : null, lopDeduction: l.lopDeduction != null ? Number(l.lopDeduction) : null, allowances: Number(l.allowances), deductions: Number(l.deductions), net: l.net != null ? Number(l.net) : null, financeNote: l.financeNote, prevNet: prev.get(l.userId) ?? null } : base;
  });
  const forCheck = lines.map((l: any) => ({ ...l, userId: l.user.id, name: l.user.name }));
  const inputs = inputChecks(forCheck);
  const sheet = pay && run.status !== 'DRAFT' ? sheetChecks(forCheck, prev) : null;
  const totalNet = pay ? round2(lines.reduce((a: number, l: any) => a + (l.net ?? 0), 0)) : undefined;
  return { id: run.id, month: run.month, status: run.status, workingDays: run.workingDays, inputsSentAt: run.inputsSentAt, approvedAt: run.approvedAt, returnedNote: run.returnedNote, approvalRequestId: run.approvalRequestId, lines, checks: { inputs, sheet }, totals: { staff: lines.length, lopDays: round2(lines.reduce((a, l) => a + l.lopDays, 0)), ...(pay && { net: totalNet }) } };
}

r.get('/payroll', can(...PAY_PERMS), ah(async (_req, res) => {
  const runs = await prisma.payrollRun.findMany({ orderBy: { month: 'desc' }, take: 24, select: { id: true, month: true, status: true, workingDays: true, inputsSentAt: true, approvedAt: true, _count: { select: { lines: true } } } });
  const { today } = await hrNow();
  res.json({ today, items: runs.map((r) => ({ ...r, staff: r._count.lines })) });
}));

r.get('/payroll/:month', can(...PAY_PERMS), ah(async (req, res) => {
  const month = MONTH.parse(req.params.month);
  const q = z.object({ format: z.enum(['json', 'xlsx', 'pdf']).default('json') }).parse(req.query);
  const run = await loadRun(month);
  if (!run) throw notFound('No payroll for this month yet.');
  const pay = canSeePay(req) && run.status !== 'DRAFT';
  const v = runView(run, pay, pay ? await prevNets(month) : new Map());
  if (pay) await audit(prisma, req, q.format === 'json' ? 'VIEW' : 'REPORT_EXPORT', 'payroll_run', run.id, null, { month });
  if (q.format !== 'json') {
    return sendTable(res, q.format, {
      filename: `payroll-${month}`, title: pay ? 'Salary sheet' : 'Payroll inputs (attendance and leave)', subtitle: `${dmy(monthRange(month).from)} to ${dmy(monthRange(month).to)} · ${run.workingDays} working days · ${run.status.replace('_', ' ').toLowerCase()}`,
      rows: v.lines.map((l: any) => ({ Staff: l.user.name, Department: l.user.department?.name ?? '', 'Working days': l.workingDays, Present: l.presentDays, 'Paid leave': l.paidLeaveDays, 'Unpaid leave': l.unpaidLeaveDays, Absent: l.absentDays, Late: l.lateCount, 'LOP days': l.lopDays, 'HR note': l.adjustNote ?? '', ...(pay && { Salary: l.monthlySalary ?? '', Base: l.baseAmount ?? '', 'LOP deduction': l.lopDeduction ?? '', Allowances: l.allowances, Deductions: l.deductions, Net: l.net ?? '', 'Finance note': l.financeNote ?? '' }) })),
    });
  }
  res.json({ ...v, canSeePay: pay });
}));

r.post('/payroll/:month/prepare', can('hr:manage'), ah(async (req, res) => {
  const month = MONTH.parse(req.params.month);
  const { today } = await hrNow();
  if (month > today.slice(0, 7)) throw badRequest('Payroll can be prepared from the first day of the month.');
  const built = await buildInputs(month);
  const run = await atomic(async (tx) => {
    await tx.lock(`payroll:${month}`);
    const existing = await tx.payrollRun.findUnique({ where: { month } });
    if (existing && existing.status !== 'DRAFT') throw badRequest('The inputs for this month were already sent to Finance. Reopen them first.');
    const run = existing ? await tx.payrollRun.update({ where: { id: existing.id }, data: { workingDays: built.workingDays, preparedById: req.user!.id } }) : await tx.payrollRun.create({ data: { month, workingDays: built.workingDays, preparedById: req.user!.id } });
    if (existing) await tx.payrollLine.deleteMany({ where: { runId: run.id } });
    for (const l of built.lines) await tx.payrollLine.create({ data: { runId: run.id, ...l } });
    await audit(tx, req, existing ? 'REBUILD' : 'CREATE', 'payroll_run', run.id, null, { month, staff: built.lines.length, workingDays: built.workingDays });
    return run;
  });
  res.status(201).json({ id: run.id, month, staff: built.lines.length });
}));

async function runFor(month: string, statuses: string[], what: string) {
  const run = await prisma.payrollRun.findUnique({ where: { month } });
  if (!run) throw notFound('No payroll for this month yet.');
  if (!statuses.includes(run.status)) throw badRequest(`The payroll is ${run.status.replace('_', ' ').toLowerCase()}; ${what}.`);
  return run;
}

r.patch('/payroll/:month/lines/:id/inputs', can('hr:manage'), ah(async (req, res) => {
  const run = await runFor(MONTH.parse(req.params.month), ['DRAFT'], 'inputs can be changed only while it is a draft');
  const d = z.object({ lopDays: z.coerce.number().min(0).max(31), adjustNote: z.string().trim().max(300).nullable().optional() }).parse(req.body);
  const line = await prisma.payrollLine.findFirst({ where: { id: req.params.id, runId: run.id } });
  if (!line) throw notFound('Line not found');
  if (d.lopDays > line.workingDays) throw badRequest(`Loss-of-pay days cannot be more than the ${line.workingDays} working days.`);
  const computed = round2(line.unpaidLeaveDays + line.absentDays);
  if (Math.abs(d.lopDays - computed) > 0.01 && !d.adjustNote) throw badRequest(`Add a note explaining the change from ${computed} loss-of-pay days.`);
  const out = await atomic(async (tx) => {
    const out = await tx.payrollLine.update({ where: { id: line.id }, data: { lopDays: round2(d.lopDays), adjustNote: d.adjustNote ?? null } });
    await audit(tx, req, 'UPDATE', 'payroll_line', line.id, { lopDays: line.lopDays, adjustNote: line.adjustNote }, { lopDays: out.lopDays, adjustNote: out.adjustNote });
    return out;
  });
  res.json(out);
}));

async function pricedLines(tx: any, run: { id: string; month: string; workingDays: number }) {
  const lines = await tx.payrollLine.findMany({ where: { runId: run.id } });
  const sal = await salariesFor(lines.map((l: any) => l.userId), run.month);
  for (const l of lines) {
    const monthlySalary = sal.get(l.userId) ?? null;
    const p = payLine({ monthlySalary, workingDays: l.workingDays, lopDays: l.lopDays, allowances: Number(l.allowances), deductions: Number(l.deductions) }, run.workingDays);
    await tx.payrollLine.update({ where: { id: l.id }, data: { monthlySalary, ...p } });
  }
}

r.post('/payroll/:month/send', can('hr:manage'), ah(async (req, res) => {
  const month = MONTH.parse(req.params.month);
  const run = await runFor(month, ['DRAFT'], 'it was already sent');
  const full = (await loadRun(month))!;
  if (!full.lines.length) throw badRequest('There is nobody on this payroll. Create HR records for staff first.');
  const v = runView(full, false, new Map());
  if (v.checks.inputs.errors.length) throw badRequest('Fix these before sending the inputs to Finance.', { errors: v.checks.inputs.errors });
  await atomic(async (tx) => {
    await tx.lock(`payroll:${month}`);
    await tx.payrollRun.update({ where: { id: run.id }, data: { status: 'INPUTS_SENT', inputsSentById: req.user!.id, inputsSentAt: new Date(), returnedNote: null } });
    await pricedLines(tx, run);
    await audit(tx, req, 'SEND_INPUTS', 'payroll_run', run.id, { status: 'DRAFT' }, { status: 'INPUTS_SENT', staff: full.lines.length });
  });
  res.json({ ok: true, warnings: v.checks.inputs.warnings });
}));

r.post('/payroll/:month/reopen', can('hr:manage'), ah(async (req, res) => {
  const run = await runFor(MONTH.parse(req.params.month), ['INPUTS_SENT'], 'it can be reopened only while it is with Finance and not submitted');
  await atomic(async (tx) => {
    await tx.payrollRun.update({ where: { id: run.id }, data: { status: 'DRAFT' } });
    await audit(tx, req, 'REOPEN', 'payroll_run', run.id, { status: 'INPUTS_SENT' }, { status: 'DRAFT' });
  });
  res.json({ ok: true });
}));

r.post('/payroll/:month/recalculate', can('payroll:manage'), ah(async (req, res) => {
  const run = await runFor(MONTH.parse(req.params.month), ['INPUTS_SENT'], 'it can be recalculated only while Finance is preparing it');
  await atomic(async (tx) => {
    await pricedLines(tx, run);
    await audit(tx, req, 'RECALCULATE', 'payroll_run', run.id, null, { month: run.month });
  });
  res.json({ ok: true });
}));

r.patch('/payroll/:month/lines/:id/pay', can('payroll:manage'), ah(async (req, res) => {
  const run = await runFor(MONTH.parse(req.params.month), ['INPUTS_SENT'], 'pay can be changed only while Finance is preparing it');
  const d = z.object({ allowances: z.coerce.number().min(0).max(1_000_000), deductions: z.coerce.number().min(0).max(1_000_000), financeNote: z.string().trim().max(300).nullable().optional() }).parse(req.body);
  if ((d.allowances > 0 || d.deductions > 0) && !d.financeNote) throw badRequest('Add a note for allowances or deductions.');
  const line = await prisma.payrollLine.findFirst({ where: { id: req.params.id, runId: run.id } });
  if (!line) throw notFound('Line not found');
  const monthlySalary = line.monthlySalary != null ? Number(line.monthlySalary) : null;
  const p = payLine({ monthlySalary, workingDays: line.workingDays, lopDays: line.lopDays, allowances: round2(d.allowances), deductions: round2(d.deductions) }, run.workingDays);
  const out = await atomic(async (tx) => {
    const out = await tx.payrollLine.update({ where: { id: line.id }, data: { allowances: round2(d.allowances), deductions: round2(d.deductions), financeNote: d.financeNote ?? null, ...p } });
    await audit(tx, req, 'UPDATE', 'payroll_line', line.id, { allowances: line.allowances, deductions: line.deductions, net: line.net }, { allowances: out.allowances, deductions: out.deductions, net: out.net, financeNote: out.financeNote });
    return out;
  });
  res.json(out);
}));

r.post('/payroll/:month/submit', can('payroll:manage'), ah(async (req, res) => {
  const month = MONTH.parse(req.params.month);
  const run = await runFor(month, ['INPUTS_SENT'], 'only a sheet prepared by Finance can be submitted');
  const { confirmWarnings } = z.object({ confirmWarnings: z.boolean().optional() }).parse(req.body ?? {});
  const full = (await loadRun(month))!;
  const v = runView(full, true, await prevNets(month));
  const sheet = v.checks.sheet!;
  if (sheet.errors.length) throw badRequest('Fix these before sending the salary sheet for approval.', { errors: sheet.errors });
  if (sheet.warnings.length && !confirmWarnings) throw badRequest('Please check these before submitting.', { warnings: sheet.warnings, needsConfirmation: true });
  const total = v.totals.net ?? 0;
  await atomic(async (tx) => {
    await tx.lock(`payroll:${month}`);
    const appr = await createApproval(tx, {
      type: 'PAYROLL', entityType: 'payroll_run', entityId: run.id, requestedById: req.user!.id, amount: round2(total),
      title: `Payroll ${dmy(`${month}-01`).slice(3)}: ${full.lines.length} staff, ₹${round2(total).toLocaleString('en-IN')}`,
      payload: { month, staff: full.lines.length, totalNet: round2(total), warnings: sheet.warnings, workingDays: run.workingDays },
    });
    await tx.payrollRun.update({ where: { id: run.id }, data: { status: 'SUBMITTED', approvalRequestId: appr.id, returnedNote: null } });
    await audit(tx, req, 'SUBMIT', 'payroll_run', run.id, { status: 'INPUTS_SENT' }, { status: 'SUBMITTED', totalNet: round2(total) });
  });
  res.json({ ok: true });
}));

export default r;
