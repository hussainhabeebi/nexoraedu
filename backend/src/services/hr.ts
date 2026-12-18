/**
 * HR rules (client document §5, payroll from §6). Every flag is a plain rule that states its reason; HR and Admin
 * decide. Attendance is read from teacher check-in (Faculty step 1), so nothing is entered twice.
 */
import { prisma } from '../lib/prisma';
import { round2 } from '../lib/db';
import { getSettings, type Settings } from '../lib/settings';
import { parseIsoDate, toCalendarDate, zonedTimeToUtc, isoDate, daysInMonth } from '../lib/caldate';

export type HrSettings = Settings['hr'];

export const EMPLOYMENT_TYPES = { FULL_TIME: 'Full time', PART_TIME: 'Part time', CONTRACT: 'Contract', VISITING: 'Visiting faculty' } as const;
export const EMPLOYMENT_TYPE_KEYS = Object.keys(EMPLOYMENT_TYPES) as [keyof typeof EMPLOYMENT_TYPES, ...(keyof typeof EMPLOYMENT_TYPES)[]];
export const LEAVE_TYPES = {
  CASUAL: { label: 'Casual leave', paid: true },
  SICK: { label: 'Sick leave', paid: true },
  EARNED: { label: 'Earned leave', paid: true },
  UNPAID: { label: 'Unpaid leave (loss of pay)', paid: false },
} as const;
export type LeaveType = keyof typeof LEAVE_TYPES;
export const LEAVE_TYPE_KEYS = Object.keys(LEAVE_TYPES) as [LeaveType, ...LeaveType[]];
export const DEFAULT_STAFF_DOCUMENTS = ['Appointment letter', 'Signed contract', 'ID proof (Aadhaar)', 'PAN card', 'Educational certificates', 'Bank account details', 'Passport photo'];

// ───────────── Calendar-date helpers ("YYYY-MM-DD" strings) ─────────────

const utc = (iso: string) => { const c = parseIsoDate(iso)!; return Date.UTC(c.y, c.m - 1, c.d); };
export const addDays = (iso: string, n: number) => new Date(utc(iso) + n * 864e5).toISOString().slice(0, 10);
export const weekday = (iso: string) => new Date(utc(iso)).getUTCDay();
export function eachDay(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = from; d <= to && out.length < 400; d = addDays(d, 1)) out.push(d);
  return out;
}
export function monthRange(month: string) {
  const [y, m] = month.split('-').map(Number);
  return { from: `${month}-01`, to: `${month}-${String(daysInMonth(y, m)).padStart(2, '0')}` };
}
export const isWorkday = (iso: string, hr: HrSettings) => hr.workDays.includes(weekday(iso)) && !hr.holidays.includes(iso);
export const workingDays = (from: string, to: string, hr: HrSettings) => eachDay(from, to).filter((d) => isWorkday(d, hr)).length;
/** Working days a leave takes: holidays and days off do not count; a half day is 0.5. */
export const leaveDays = (from: string, to: string, halfDay: boolean, hr: HrSettings) => (halfDay ? (isWorkday(from, hr) ? 0.5 : 0) : workingDays(from, to, hr));
export function leaveYear(iso: string, startMonth: number) {
  const [y, m] = iso.split('-').map(Number);
  const startY = m >= startMonth ? y : y - 1;
  const from = `${startY}-${String(startMonth).padStart(2, '0')}-01`;
  const end = new Date(Date.UTC(startY + 1, startMonth - 1, 1) - 864e5).toISOString().slice(0, 10);
  return { from, to: end };
}
export async function hrNow() {
  const s = await getSettings();
  const tz = s.academy.timeZone;
  return { tz, hr: s.hr, today: isoDate(toCalendarDate(new Date(), tz)) };
}
const userDate = (d: Date | null | undefined, tz: string) => (d ? isoDate(toCalendarDate(d, tz)) : null);

// ───────────── Staff record flags ─────────────

type RecordLike = { documents: unknown; contractEnd: string | null; probationEnd: string | null; exitDate: string | null } | null;
export function staffFlags(rec: RecordLike, todayIso: string, hr: HrSettings, opts: { salarySet?: boolean } = {}): string[] {
  if (!rec) return ['No HR record yet'];
  const flags: string[] = [];
  const missing = (Array.isArray(rec.documents) ? rec.documents : []).filter((d: any) => !d.received).map((d: any) => d.name);
  if (missing.length) flags.push(`Missing documents: ${missing.join(', ')}`);
  const expired = (Array.isArray(rec.documents) ? rec.documents : []).filter((d: any) => d.received && d.expiresOn && d.expiresOn <= addDays(todayIso, hr.contractAlertDays)).map((d: any) => d.name);
  if (expired.length) flags.push(`Document expiring: ${expired.join(', ')}`);
  if (rec.contractEnd && !rec.exitDate) {
    if (rec.contractEnd < todayIso) flags.push(`Contract ended ${rec.contractEnd.split('-').reverse().join('-')}`);
    else if (rec.contractEnd <= addDays(todayIso, hr.contractAlertDays)) flags.push(`Contract ends ${rec.contractEnd.split('-').reverse().join('-')}`);
  }
  if (rec.probationEnd && rec.probationEnd >= todayIso && rec.probationEnd <= addDays(todayIso, hr.contractAlertDays)) flags.push(`Probation ends ${rec.probationEnd.split('-').reverse().join('-')}`);
  if (opts.salarySet === false) flags.push('No salary set');
  return flags;
}

// ───────────── Leave balance ─────────────

export async function leaveBalances(userId: string, onIso: string, hr: HrSettings) {
  const yr = leaveYear(onIso, hr.leaveYearStartMonth);
  const leaves = await prisma.leaveRequest.findMany({ where: { userId, status: { in: ['APPROVED', 'PENDING'] }, fromDate: { lte: yr.to }, toDate: { gte: yr.from } }, select: { type: true, days: true, status: true } });
  return LEAVE_TYPE_KEYS.map((type) => {
    const allowance = LEAVE_TYPES[type].paid ? (hr.leaveAllowances[type] ?? 0) : null;
    const used = leaves.filter((l) => l.type === type && l.status === 'APPROVED').reduce((a, l) => a + l.days, 0);
    const pending = leaves.filter((l) => l.type === type && l.status === 'PENDING').reduce((a, l) => a + l.days, 0);
    return { type, label: LEAVE_TYPES[type].label, paid: LEAVE_TYPES[type].paid, allowance, used, pending, balance: allowance == null ? null : round2(allowance - used) };
  }).map((b) => ({ ...b, year: yr }));
}

// ───────────── Attendance (from check-ins, timetable and leave) ─────────────

export type DayStatus = 'OFF' | 'PRESENT' | 'LATE' | 'LEAVE' | 'UNPAID_LEAVE' | 'HALF_LEAVE' | 'ABSENT' | 'PENDING' | 'UPCOMING';
export type AttendanceSummary = { workingDays: number; present: number; paidLeave: number; unpaidLeave: number; absent: number; late: number; upcoming: number; pending: number };

/**
 * Month attendance per staff member. A working day is PRESENT with a check-in (LATE when after the first class of
 * the day, or after the office start for staff without a class, plus the grace minutes), LEAVE on approved leave,
 * ABSENT when a check-in was expected and missed, OFF on days off, holidays and days outside employment.
 * Today without a check-in is PENDING; future days are UPCOMING.
 */
export async function monthAttendance(userIds: string[], month: string, opts?: { today?: string }) {
  const s = await getSettings();
  const tz = s.academy.timeZone;
  const hr = s.hr;
  const today = opts?.today ?? isoDate(toCalendarDate(new Date(), tz));
  const { from, to } = monthRange(month);
  const fc = parseIsoDate(from)!;
  const startUtc = zonedTimeToUtc(fc, tz);
  const endUtc = zonedTimeToUtc(parseIsoDate(addDays(to, 1))!, tz);
  const [users, checkIns, leaves, sessions] = await Promise.all([
    prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, joiningDate: true, staffRecord: { select: { checkInRequired: true, shiftStart: true, exitDate: true } } } }),
    prisma.staffCheckIn.findMany({ where: { userId: { in: userIds }, date: { gte: from, lte: to } }, select: { userId: true, date: true, checkInAt: true } }),
    prisma.leaveRequest.findMany({ where: { userId: { in: userIds }, status: 'APPROVED', fromDate: { lte: to }, toDate: { gte: from } }, select: { userId: true, type: true, fromDate: true, toDate: true, halfDay: true } }),
    prisma.timetableSession.findMany({ where: { facultyId: { in: userIds }, cancelled: false, startsAt: { gte: startUtc, lt: endUtc } }, select: { facultyId: true, startsAt: true }, orderBy: { startsAt: 'asc' } }),
  ]);
  const firstClass = new Map<string, Date>();
  for (const x of sessions) { const k = `${x.facultyId}|${isoDate(toCalendarDate(x.startsAt, tz))}`; if (!firstClass.has(k)) firstClass.set(k, x.startsAt); }
  const ci = new Map(checkIns.map((c) => [`${c.userId}|${c.date}`, c.checkInAt]));
  const out = new Map<string, { days: { date: string; status: DayStatus; lateMinutes?: number; leaveType?: string }[]; summary: AttendanceSummary }>();
  for (const u of users) {
    const joined = userDate(u.joiningDate, tz);
    const exit = u.staffRecord?.exitDate ?? null;
    const required = u.staffRecord?.checkInRequired ?? true;
    const [sh, sm] = (u.staffRecord?.shiftStart ?? hr.officeStart).split(':').map(Number);
    const sum: AttendanceSummary = { workingDays: 0, present: 0, paidLeave: 0, unpaidLeave: 0, absent: 0, late: 0, upcoming: 0, pending: 0 };
    const days = eachDay(from, to).map((date) => {
      if (!isWorkday(date, hr) || (joined && date < joined) || (exit && date > exit)) return { date, status: 'OFF' as DayStatus };
      sum.workingDays++;
      const lv = leaves.find((l) => l.userId === u.id && l.fromDate <= date && l.toDate >= date);
      const at = ci.get(`${u.id}|${date}`);
      if (lv && !lv.halfDay) {
        if (LEAVE_TYPES[lv.type as LeaveType]?.paid) sum.paidLeave++; else sum.unpaidLeave++;
        return { date, status: (LEAVE_TYPES[lv.type as LeaveType]?.paid ? 'LEAVE' : 'UNPAID_LEAVE') as DayStatus, leaveType: lv.type };
      }
      if (lv && lv.halfDay) {
        if (LEAVE_TYPES[lv.type as LeaveType]?.paid) sum.paidLeave += 0.5; else sum.unpaidLeave += 0.5;
        if (at || !required || date > today) sum.present += 0.5; else if (date === today) sum.pending += 0.5; else sum.absent += 0.5;
        return { date, status: 'HALF_LEAVE' as DayStatus, leaveType: lv.type };
      }
      if (at) {
        const first = firstClass.get(`${u.id}|${date}`) ?? zonedTimeToUtc(parseIsoDate(date)!, tz, sh || 0, sm || 0);
        const lateMin = Math.floor((at.getTime() - first.getTime()) / 60_000);
        sum.present++;
        if (lateMin > hr.lateGraceMinutes) { sum.late++; return { date, status: 'LATE' as DayStatus, lateMinutes: lateMin }; }
        return { date, status: 'PRESENT' as DayStatus };
      }
      if (date > today) { sum.upcoming++; return { date, status: 'UPCOMING' as DayStatus }; }
      if (!required) { sum.present++; return { date, status: 'PRESENT' as DayStatus }; }
      if (date === today) { sum.pending++; return { date, status: 'PENDING' as DayStatus }; }
      sum.absent++;
      return { date, status: 'ABSENT' as DayStatus };
    });
    out.set(u.id, { days, summary: sum });
  }
  return out;
}

export function attendanceFlags(sum: AttendanceSummary, days: { status: DayStatus; date: string }[], hr: HrSettings): string[] {
  const flags: string[] = [];
  if (sum.late >= hr.lateFlagCount) {
    const byDay = new Map<number, number>();
    for (const d of days) if (d.status === 'LATE') byDay.set(weekday(d.date), (byDay.get(weekday(d.date)) ?? 0) + 1);
    const top = [...byDay.entries()].sort((a, b) => b[1] - a[1])[0];
    flags.push(`Late ${sum.late} times this month${top && top[1] >= 2 ? `, mostly on ${['Sundays', 'Mondays', 'Tuesdays', 'Wednesdays', 'Thursdays', 'Fridays', 'Saturdays'][top[0]]}` : ''}`);
  }
  if (sum.absent >= hr.missedFlagCount) flags.push(`Missed check-in on ${sum.absent} working day${sum.absent === 1 ? '' : 's'} without leave`);
  return flags;
}

// ───────────── Leave flags and cover suggestions ─────────────

/** Rule-based notes for the approver. */
export async function leaveFlags(l: { id?: string; userId: string; type: string; fromDate: string; toDate: string; days: number; createdAt?: Date }, hr: HrSettings, today: string) {
  const flags: string[] = [];
  const bal = (await leaveBalances(l.userId, l.fromDate, hr)).find((b) => b.type === l.type);
  if (bal && bal.balance != null) {
    const avail = round2(bal.balance - (bal.pending - (l.id ? l.days : 0)));
    if (l.days > avail) flags.push(`Asks for ${l.days} day(s); only ${Math.max(0, avail)} ${bal.label.toLowerCase()} left this year — the rest would be unpaid`);
  }
  if ((l.type === 'CASUAL' || l.type === 'EARNED') && l.fromDate <= addDays(today, 1)) flags.push('Applied less than 2 days ahead');
  const nextToOff = (from: string, to: string) => !isWorkday(addDays(from, -1), hr) || !isWorkday(addDays(to, 1), hr);
  const since = addDays(today, -180);
  const past = await prisma.leaveRequest.findMany({ where: { userId: l.userId, status: 'APPROVED', fromDate: { gte: since }, ...(l.id && { id: { not: l.id } }) }, select: { type: true, fromDate: true, toDate: true } });
  if (nextToOff(l.fromDate, l.toDate)) {
    const n = past.filter((p) => nextToOff(p.fromDate, p.toDate)).length;
    if (n >= 2) flags.push(`${n + 1} leaves next to a weekend or holiday in 6 months`);
  }
  if (l.type === 'SICK') {
    const monFri = (p: { fromDate: string; toDate: string }) => weekday(p.fromDate) === 1 || weekday(p.toDate) === 5 || weekday(p.toDate) === 6;
    const n = past.filter((p) => p.type === 'SICK' && monFri(p)).length;
    if (monFri(l) && n >= 2) flags.push(`${n + 1} sick leaves starting on a Monday or ending on a Friday/Saturday in 6 months`);
  }
  const me = await prisma.user.findUnique({ where: { id: l.userId }, select: { departmentId: true, department: { select: { name: true } } } });
  if (me?.departmentId) {
    const others = await prisma.leaveRequest.findMany({ where: { userId: { not: l.userId }, status: { in: ['APPROVED', 'PENDING'] }, fromDate: { lte: l.toDate }, toDate: { gte: l.fromDate }, user: { departmentId: me.departmentId } }, select: { userId: true } });
    const n = new Set(others.map((o) => o.userId)).size;
    if (n >= 1) flags.push(`${n} other${n === 1 ? '' : 's'} from ${me.department?.name ?? 'the department'} on leave in the same days`);
  }
  return flags;
}

/** The applicant's classes during the leave. */
export async function classesDuring(userId: string, from: string, to: string, tz: string) {
  return prisma.timetableSession.findMany({
    where: { facultyId: userId, cancelled: false, startsAt: { gte: zonedTimeToUtc(parseIsoDate(from)!, tz), lt: zonedTimeToUtc(parseIsoDate(addDays(to, 1))!, tz) } },
    select: { id: true, startsAt: true, endsAt: true, subjectId: true, batchId: true, title: true, room: true, batch: { select: { code: true } } }, orderBy: { startsAt: 'asc' },
  });
}

/**
 * Cover suggestions from free slots: teachers with no class overlapping the session and not on leave that day,
 * ranked by teaching the same subject (or the same batch), then by fewer classes that day.
 */
export async function coverSuggestions(userId: string, from: string, to: string, tz: string) {
  const classes = await classesDuring(userId, from, to, tz);
  if (!classes.length) return [];
  const teachers = await prisma.user.findMany({ where: { id: { not: userId }, isActive: true, faculty: { isNot: null } }, select: { id: true, name: true } });
  const ids = teachers.map((t) => t.id);
  const lo = classes[0].startsAt, hi = classes[classes.length - 1].endsAt;
  const dayLo = zonedTimeToUtc(toCalendarDate(lo, tz), tz), dayHi = zonedTimeToUtc(parseIsoDate(addDays(isoDate(toCalendarDate(hi, tz)), 1))!, tz);
  const [busy, allocs, leaves] = await Promise.all([
    prisma.timetableSession.findMany({ where: { facultyId: { in: ids }, cancelled: false, startsAt: { gte: dayLo, lt: dayHi } }, select: { facultyId: true, startsAt: true, endsAt: true } }),
    prisma.facultyAllocation.findMany({ where: { facultyId: { in: ids } }, select: { facultyId: true, subjectId: true, batchId: true } }),
    prisma.leaveRequest.findMany({ where: { userId: { in: ids }, status: { in: ['APPROVED', 'PENDING'] }, fromDate: { lte: to }, toDate: { gte: from } }, select: { userId: true, fromDate: true, toDate: true } }),
  ]);
  return classes.map((c) => {
    const day = isoDate(toCalendarDate(c.startsAt, tz));
    const cands = teachers.filter((t) => !leaves.some((l) => l.userId === t.id && l.fromDate <= day && l.toDate >= day))
      .filter((t) => !busy.some((b) => b.facultyId === t.id && b.startsAt < c.endsAt && b.endsAt > c.startsAt))
      .map((t) => {
        const reasons: string[] = ['Free at this time'];
        let score = 0;
        if (c.subjectId && allocs.some((a) => a.facultyId === t.id && a.subjectId === c.subjectId)) { score += 2; reasons.push('Teaches this subject'); }
        else if (allocs.some((a) => a.facultyId === t.id && a.batchId === c.batchId)) { score += 1; reasons.push('Teaches this batch'); }
        const load = busy.filter((b) => b.facultyId === t.id && isoDate(toCalendarDate(b.startsAt, tz)) === day).length;
        reasons.push(load ? `${load} other class${load === 1 ? '' : 'es'} that day` : 'No other class that day');
        return { facultyId: t.id, name: t.name, score: score * 10 - load, reasons };
      }).sort((a, b) => b.score - a.score).slice(0, 3);
    return { session: { id: c.id, startsAt: c.startsAt, endsAt: c.endsAt, title: c.title, room: c.room, batch: c.batch?.code ?? null, subjectId: c.subjectId }, suggestions: cands };
  });
}

// ───────────── Payroll ─────────────

/** The salary for a month: the latest salary whose effective month is not after it. */
export async function salariesFor(userIds: string[], month: string) {
  const rows = await prisma.staffSalary.findMany({ where: { userId: { in: userIds }, effectiveFrom: { lte: month } }, orderBy: [{ effectiveFrom: 'desc' }, { createdAt: 'desc' }] });
  const m = new Map<string, number>();
  for (const r of rows) if (!m.has(r.userId)) m.set(r.userId, Number(r.monthlyAmount));
  return m;
}

/**
 * Salary sheet maths (no AI, no rounding surprises): base = salary × days employed ÷ working days of the month;
 * loss of pay = salary ÷ working days of the month × LOP days; net = base − loss of pay + allowances − deductions.
 */
export function payLine(p: { monthlySalary: number | null; workingDays: number; lopDays: number; allowances: number; deductions: number }, runWorkingDays: number) {
  if (p.monthlySalary == null || !runWorkingDays) return { baseAmount: null, lopDeduction: null, net: null };
  const perDay = p.monthlySalary / runWorkingDays;
  const baseAmount = round2(p.workingDays >= runWorkingDays ? p.monthlySalary : perDay * p.workingDays);
  const lopDeduction = round2(perDay * p.lopDays);
  return { baseAmount, lopDeduction, net: round2(baseAmount - lopDeduction + p.allowances - p.deductions) };
}

type LineForCheck = { userId: string; name?: string; workingDays: number; presentDays: number; paidLeaveDays: number; unpaidLeaveDays: number; absentDays: number; lopDays: number; adjustNote: string | null; monthlySalary?: number | null; net?: number | null; allowances?: number; deductions?: number; financeNote?: string | null };

/** HR input checks before the inputs reach Finance: the day totals must add up. */
export function inputChecks(lines: LineForCheck[]) {
  const errors: string[] = [], warnings: string[] = [];
  for (const l of lines) {
    const who = l.name ?? l.userId;
    const total = round2(l.presentDays + l.paidLeaveDays + l.unpaidLeaveDays + l.absentDays);
    if (Math.abs(total - l.workingDays) > 0.01) errors.push(`${who}: present + leave + absent days (${total}) do not add up to the ${l.workingDays} working days`);
    if (l.lopDays < 0 || l.lopDays > l.workingDays) errors.push(`${who}: loss-of-pay days (${l.lopDays}) must be between 0 and ${l.workingDays}`);
    const computed = round2(l.unpaidLeaveDays + l.absentDays);
    if (Math.abs(l.lopDays - computed) > 0.01 && !l.adjustNote) errors.push(`${who}: loss-of-pay days changed from ${computed} to ${l.lopDays} without a note`);
    if (l.workingDays === 0) warnings.push(`${who}: no working days in this month (joined later or left)`);
  }
  return { errors, warnings };
}

/** Finance checks before Admin approval. */
export function sheetChecks(lines: LineForCheck[], prevNet: Map<string, number>) {
  const errors: string[] = [], warnings: string[] = [];
  for (const l of lines) {
    const who = l.name ?? l.userId;
    if (l.monthlySalary == null) { errors.push(`${who}: no salary set for this month`); continue; }
    if (l.net != null && l.net < 0) errors.push(`${who}: net pay is negative`);
    if (((l.allowances ?? 0) > 0 || (l.deductions ?? 0) > 0) && !l.financeNote) errors.push(`${who}: allowances or deductions need a note`);
    const prev = prevNet.get(l.userId);
    if (prev != null && l.net != null && prev > 0 && Math.abs(l.net - prev) / prev > 0.2) warnings.push(`${who}: net pay ${l.net > prev ? 'up' : 'down'} ${Math.round((Math.abs(l.net - prev) / prev) * 100)}% from last approved month`);
  }
  return { errors, warnings };
}
