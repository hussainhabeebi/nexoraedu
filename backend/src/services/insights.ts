/**
 * Advanced flags (client document §9, phase 7: "advanced AI flags, after one term of real data").
 * First flag: STUDENTS AT RISK, combining signals that today live in separate modules:
 *   attendance below the threshold or falling sharply (Faculty), fees overdue for long (Finance),
 *   low or missing internal marks (Faculty marks).
 * Plain rules on the academy's own data; nothing is sent to an AI. The thresholds are settings
 * (Settings → Advanced flags) so the team can tune them after a term of real data. A flag asks a person
 * to look; it never changes a record.
 */
import { prisma } from '../lib/prisma';
import { getSettings } from '../lib/settings';

export type RiskRow = { Course: string; Batch: string; ID: string; Student: string; Signals: number; Attendance: string; 'Attendance trend': string; 'Fees overdue': string; 'Internal marks': string; Flags: string; _studentId: string };

const pct = (p: number, t: number) => (t ? Math.round((p / t) * 1000) / 10 : null);

export async function studentsAtRisk(): Promise<RiskRow[]> {
  const s = await getSettings();
  const cfg = s.insights;
  const now = Date.now();
  const recentFrom = new Date(now - 14 * 864e5);
  const students = await prisma.student.findMany({ where: { status: { in: ['ADMITTED', 'ACTIVE'] } }, select: { id: true, studentCode: true, fullName: true, course: { select: { name: true } }, batch: { select: { code: true } } }, orderBy: { fullName: 'asc' } });
  if (!students.length) return [];
  const ids = students.map((x) => x.id);
  // D1 allows at most 100 bound parameters per query.
  const chunks = <T>(xs: T[], n = 80) => Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, i * n + n));

  // Attendance: overall, and the last 14 days against the time before.
  const att = new Map<string, { p: number; t: number; rp: number; rt: number }>();
  for (const part of chunks(ids)) {
    const rows = await prisma.attendance.findMany({ where: { studentId: { in: part } }, select: { studentId: true, status: true, session: { select: { startsAt: true } } } });
    for (const r of rows) {
      const a = att.get(r.studentId) ?? { p: 0, t: 0, rp: 0, rt: 0 };
      const present = r.status === 'PRESENT' || r.status === 'LATE';
      a.t++; if (present) a.p++;
      if (r.session.startsAt >= recentFrom) { a.rt++; if (present) a.rp++; }
      att.set(r.studentId, a);
    }
  }
  // Fees: the oldest open instalment past its due date.
  const overdue = new Map<string, { days: number; amount: number }>();
  const cutoff = new Date(now - cfg.atRiskOverdueDays * 864e5);
  for (const part of chunks(ids)) {
    const rows = await prisma.installment.findMany({ where: { dueDate: { lt: cutoff }, status: { in: ['DUE', 'PARTIAL'] }, feePlan: { studentId: { in: part } } }, select: { dueDate: true, amount: true, paidAmount: true, feePlan: { select: { studentId: true } } } });
    for (const r of rows) {
      const sid = r.feePlan.studentId;
      const o = overdue.get(sid) ?? { days: 0, amount: 0 };
      o.days = Math.max(o.days, Math.floor((now - r.dueDate.getTime()) / 864e5));
      o.amount += Number(r.amount) - Number(r.paidAmount);
      overdue.set(sid, o);
    }
  }
  // Internal marks on submitted or approved sheets.
  const marks = new Map<string, { got: number; max: number; absent: number }>();
  for (const part of chunks(ids)) {
    const rows = await prisma.internalMark.findMany({ where: { studentId: { in: part }, sheet: { status: { in: ['SUBMITTED', 'APPROVED'] } } }, select: { studentId: true, marks: true, absent: true, sheet: { select: { maxMarks: true } } } });
    for (const r of rows) {
      const m = marks.get(r.studentId) ?? { got: 0, max: 0, absent: 0 };
      if (r.absent || r.marks == null) m.absent++;
      else { m.got += r.marks; m.max += r.sheet.maxMarks; }
      marks.set(r.studentId, m);
    }
  }

  const out: RiskRow[] = [];
  for (const st of students) {
    const flags: string[] = [];
    let signals = 0;
    const a = att.get(st.id);
    const overall = a && a.t >= 10 ? pct(a.p, a.t) : null;
    const recent = a && a.rt >= 4 ? pct(a.rp, a.rt) : null;
    const before = a && a.t - a.rt >= 6 ? pct(a.p - a.rp, a.t - a.rt) : null;
    if (overall != null && overall < cfg.atRiskAttendance) { signals++; flags.push(`Attendance ${overall}% (below ${cfg.atRiskAttendance}%)`); }
    const drop = recent != null && before != null ? Math.round((before - recent) * 10) / 10 : null;
    if (drop != null && drop >= cfg.atRiskAttendanceDrop) { signals++; flags.push(`Attendance fell ${drop} points in the last 14 days`); }
    const o = overdue.get(st.id);
    if (o) { signals++; flags.push(`Fees overdue ${o.days} days (₹${Math.round(o.amount).toLocaleString('en-IN')})`); }
    const m = marks.get(st.id);
    const mp = m && m.max ? pct(m.got, m.max) : null;
    if (mp != null && mp < cfg.atRiskMarksPct) { signals++; flags.push(`Internal marks ${mp}% (below ${cfg.atRiskMarksPct}%)`); }
    if (m && m.absent >= 2) { signals++; flags.push(`Absent or no marks in ${m.absent} internal assessments`); }
    if (signals < cfg.atRiskMinSignals) continue;
    out.push({
      Course: st.course.name, Batch: st.batch?.code ?? '', ID: st.studentCode, Student: st.fullName, Signals: signals,
      Attendance: overall == null ? '' : `${overall}%`, 'Attendance trend': drop == null ? '' : drop > 0 ? `−${drop} pts` : `+${-drop} pts`,
      'Fees overdue': o ? `${o.days} days` : '', 'Internal marks': mp == null ? '' : `${mp}%`, Flags: flags.join('; '), _studentId: st.id,
    });
  }
  return out.sort((x, y) => y.Signals - x.Signals || x.Student.localeCompare(y.Student));
}
