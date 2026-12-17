/**
 * Faculty step 7 (client document): the teacher dashboard (today's classes, pending attendance, pending daily update,
 * assignments due, marks status) and the Admin teaching report per teacher, exportable to Excel and PDF with the
 * Nexora logo. Mounted under /classwork next to classwork.ts.
 */
import { Router } from 'express';
import { prisma } from '../lib/prisma';
import { ah, badRequest, forbidden } from '../lib/http';
import { can } from '../lib/auth';
import { audit } from '../lib/audit';
import { getSettings } from '../lib/settings';
import { batchScopeIds, facultyBatchIds } from '../lib/policy';
import { formatDate, isoDate, parseIsoDate, toCalendarDate, zonedTimeToUtc } from '../lib/caldate';
import { toXlsx, XLSX_TYPE } from '../lib/xlsx';
import PDFDocument from '../lib/pdf';
import { academyDay, dayRange } from './teaching';
import { assignmentTracker } from './classwork';

const r = Router();

r.get('/dashboard', can('attendance:mark', 'academics:manage'), ah(async (req, res) => {
  const me = req.user!.id;
  const { tz, today, yesterday } = await academyDay();
  const { from, to } = dayRange(today, tz);
  const now = new Date();
  const batchIds = await facultyBatchIds(me);
  const [todays, recent, updates, sheets] = await Promise.all([
    prisma.timetableSession.findMany({ where: { facultyId: me, cancelled: false, startsAt: { gte: from, lt: to } }, orderBy: { startsAt: 'asc' }, include: { batch: { select: { id: true, code: true, name: true } }, _count: { select: { attendance: true } } } }),
    prisma.timetableSession.findMany({ where: { facultyId: me, cancelled: false, startsAt: { gte: new Date(now.getTime() - 7 * 864e5), lte: now }, attendance: { none: {} } }, orderBy: { startsAt: 'desc' }, include: { batch: { select: { id: true, code: true } } } }),
    prisma.dailyUpdate.findMany({ where: { teacherId: me, date: { in: [today, yesterday] } }, select: { date: true } }),
    prisma.internalMarkSheet.findMany({ where: { createdById: me }, select: { id: true, title: true, status: true, returnedNote: true, batchId: true, subjectId: true, updatedAt: true }, orderBy: { updatedAt: 'desc' } }),
  ]);
  const subjects = await prisma.subject.findMany({ where: { id: { in: todays.map((s) => s.subjectId).filter(Boolean) as string[] } }, select: { id: true, name: true } });
  const yStart = dayRange(yesterday, tz).from;
  const hadYesterday = await prisma.timetableSession.count({ where: { facultyId: me, cancelled: false, startsAt: { gte: yStart, lt: from } } });
  const assignments = await prisma.assignment.findMany({ where: { batchId: { in: batchIds }, dueAt: { gte: new Date(now.getTime() - 14 * 864e5), lte: new Date(now.getTime() + 7 * 864e5) } }, orderBy: { dueAt: 'asc' }, select: { id: true } });
  const due = [];
  for (const a of assignments) {
    const t = (await assignmentTracker(a.id))!;
    due.push({ id: a.id, title: t.assignment.title, kind: t.assignment.kind, batchId: t.assignment.batchId, dueAt: t.assignment.dueAt, ...t.summary });
  }
  const batchCodes = await prisma.batch.findMany({ where: { id: { in: [...new Set([...due.map((d) => d.batchId), ...sheets.map((s) => s.batchId)])] } }, select: { id: true, code: true } });
  const code = (id: string) => batchCodes.find((b) => b.id === id)?.code ?? '';
  const sent = new Set(updates.map((u) => u.date));
  res.json({
    today, todayLabel: formatDate(from, tz),
    classes: todays.map((s) => ({ id: s.id, startsAt: s.startsAt, endsAt: s.endsAt, batch: s.batch, subject: subjects.find((x) => x.id === s.subjectId) ?? null, started: s.startsAt <= now, attendanceMarked: s._count.attendance > 0 })),
    pendingAttendance: recent.map((s) => ({ id: s.id, startsAt: s.startsAt, batch: s.batch })),
    dailyUpdate: { today: { date: today, sent: sent.has(today), hasClasses: todays.length > 0 }, yesterday: { date: yesterday, sent: sent.has(yesterday), hasClasses: hadYesterday > 0 } },
    assignments: {
      upcoming: due.filter((d) => d.dueAt > now).map((d) => ({ ...d, batch: code(d.batchId) })),
      overdue: due.filter((d) => d.dueAt <= now && (d.missing || d.ungraded)).map((d) => ({ ...d, batch: code(d.batchId) })),
    },
    marks: {
      draft: sheets.filter((s) => s.status === 'DRAFT').length, submitted: sheets.filter((s) => s.status === 'SUBMITTED').length, approved: sheets.filter((s) => s.status === 'APPROVED').length,
      returned: sheets.filter((s) => s.status === 'DRAFT' && s.returnedNote).map((s) => ({ id: s.id, title: s.title, batch: code(s.batchId), note: s.returnedNote })),
    },
  });
}));

/** Per-teacher teaching activity between two academy days (inclusive). */
export async function teachingReport(fromDay: string, toDay: string) {
  const s = await getSettings();
  const tz = s.academy.timeZone;
  const from = zonedTimeToUtc(parseIsoDate(fromDay)!, tz);
  const to = new Date(zonedTimeToUtc(parseIsoDate(toDay)!, tz).getTime() + 864e5);
  const until = new Date(Math.min(to.getTime(), Date.now()));
  const inRange = { gte: from, lt: to };
  const days = { gte: fromDay, lte: toDay };
  const [sessions, updates, plans, practicals, assignments, recordings, activities, remarks, sheets, checkins, allocs] = await Promise.all([
    prisma.timetableSession.findMany({ where: { cancelled: false, startsAt: { gte: from, lt: until }, facultyId: { not: null } }, select: { facultyId: true, startsAt: true, _count: { select: { attendance: true } } } }),
    prisma.dailyUpdate.findMany({ where: { date: days }, select: { teacherId: true, date: true } }),
    prisma.lessonPlan.findMany({ where: { OR: [{ createdAt: inRange }, { taughtOn: days }] }, select: { teacherId: true, status: true, taughtOn: true, createdAt: true } }),
    prisma.practical.findMany({ where: { createdAt: inRange }, select: { createdById: true } }),
    prisma.assignment.findMany({ where: { createdAt: inRange }, select: { createdById: true } }),
    prisma.classRecording.findMany({ where: { recordedOn: days }, select: { createdById: true } }),
    prisma.classActivity.findMany({ where: { date: days }, select: { createdById: true } }),
    prisma.studentRemark.findMany({ where: { createdAt: inRange }, select: { authorId: true } }),
    prisma.internalMarkSheet.findMany({ where: { updatedAt: inRange }, select: { createdById: true, status: true } }),
    prisma.staffCheckIn.findMany({ where: { date: days }, select: { userId: true } }),
    prisma.facultyAllocation.findMany({ select: { facultyId: true } }),
  ]);
  const ids = [...new Set([...sessions.map((x) => x.facultyId!), ...allocs.map((a) => a.facultyId), ...updates.map((u) => u.teacherId), ...plans.map((p) => p.teacherId)])];
  const users = await prisma.user.findMany({ where: { id: { in: ids }, isActive: true }, select: { id: true, name: true }, orderBy: { name: 'asc' } });
  const dayOf = (d: Date) => isoDate(toCalendarDate(d, tz));
  const rows = users.map((u) => {
    const mine = sessions.filter((x) => x.facultyId === u.id);
    const classDays = new Set(mine.map((x) => dayOf(x.startsAt)));
    const updDays = new Set(updates.filter((x) => x.teacherId === u.id).map((x) => x.date));
    return {
      teacherId: u.id, teacher: u.name,
      classes: mine.length, attendanceMarked: mine.filter((x) => x._count.attendance > 0).length,
      classDays: classDays.size, updatesSent: [...classDays].filter((d) => updDays.has(d)).length, updatesMissing: [...classDays].filter((d) => !updDays.has(d)).length,
      lessonPlans: plans.filter((p) => p.teacherId === u.id && p.createdAt >= from && p.createdAt < to).length,
      lessonsTaught: plans.filter((p) => p.teacherId === u.id && p.status === 'TAUGHT' && p.taughtOn && p.taughtOn >= fromDay && p.taughtOn <= toDay).length,
      practicals: practicals.filter((x) => x.createdById === u.id).length, assignments: assignments.filter((x) => x.createdById === u.id).length,
      recordings: recordings.filter((x) => x.createdById === u.id).length, activities: activities.filter((x) => x.createdById === u.id).length,
      remarks: remarks.filter((x) => x.authorId === u.id).length,
      marksDraft: sheets.filter((x) => x.createdById === u.id && x.status === 'DRAFT').length, marksSubmitted: sheets.filter((x) => x.createdById === u.id && x.status === 'SUBMITTED').length, marksApproved: sheets.filter((x) => x.createdById === u.id && x.status === 'APPROVED').length,
      checkInDays: checkins.filter((x) => x.userId === u.id).length,
    };
  });
  return { from: fromDay, to: toDay, fromLabel: formatDate(from, tz), toLabel: formatDate(new Date(to.getTime() - 864e5), tz), rows };
}

const COLUMNS: [string, string][] = [
  ['teacher', 'Teacher'], ['classes', 'Classes held'], ['attendanceMarked', 'Attendance marked'], ['updatesSent', 'Daily updates sent'], ['updatesMissing', 'Daily updates missing'],
  ['lessonPlans', 'Lesson plans written'], ['lessonsTaught', 'Lessons taught'], ['practicals', 'Practicals'], ['assignments', 'Assignments / projects'], ['recordings', 'Recordings'],
  ['activities', 'Activities'], ['remarks', 'Remarks'], ['marksDraft', 'Marks: draft'], ['marksSubmitted', 'Marks: submitted'], ['marksApproved', 'Marks: approved'], ['checkInDays', 'Check-in days'],
];

/** The Nexora mark (navy circle, orange N) and name at the top of a PDF page. */
function pdfHeader(doc: InstanceType<typeof PDFDocument>, title: string, subtitle: string) {
  doc.save().translate(40, 30).scale(0.5);
  doc.circle(32, 32, 32).fill('#1e3a8a');
  doc.path('M20 46V18h6l12 16V18h6v28h-6L26 30v16z').fill('#f97316');
  doc.restore();
  doc.fillColor('#1e3a8a').font('Helvetica-Bold').fontSize(16).text('NEXORA', 80, 34, { continued: true }).fillColor('#f97316').text(' ACADEMY');
  doc.fillColor('#111').fontSize(12).text(title, 40, 75);
  doc.fillColor('#64748b').font('Helvetica').fontSize(8).text(subtitle, 40, 92);
}

r.get('/reports/teaching', can('academics:read'), ah(async (req, res) => {
  if (await batchScopeIds(req.user!)) throw forbidden('The teaching report is for Academic and Admin staff.');
  const { today } = await academyDay();
  const fromDay = String(req.query.from ?? `${today.slice(0, 7)}-01`);
  const toDay = String(req.query.to ?? today);
  if (!parseIsoDate(fromDay) || !parseIsoDate(toDay) || fromDay > toDay) throw badRequest('Choose a valid date range.');
  if ((Date.parse(toDay) - Date.parse(fromDay)) / 864e5 > 366) throw badRequest('Choose a range of one year or less.');
  const rep = await teachingReport(fromDay, toDay);
  const format = String(req.query.format ?? '');
  if (format === 'xlsx' || format === 'pdf') {
    await audit(prisma, req, 'EXPORT', 'teaching_report', null, null, { from: fromDay, to: toDay, format, rows: rep.rows.length });
    const name = `teaching-report-${fromDay}-to-${toDay}`;
    if (format === 'xlsx') {
      res.setHeader('Content-Type', XLSX_TYPE);
      res.setHeader('Content-Disposition', `attachment; filename="${name}.xlsx"`);
      return res.send(toXlsx([{ name: 'Teaching report', title: 'Teaching report', subtitle: `${rep.fromLabel} to ${rep.toLabel}`, header: COLUMNS.map((c) => c[1]), rows: rep.rows.map((x: any) => COLUMNS.map(([k]) => x[k])) }]));
    }
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${name}.pdf"`);
    const doc = new PDFDocument({ size: 'A4', layout: 'landscape', margin: 40 });
    doc.pipe(res);
    pdfHeader(doc, 'Teaching report', `${rep.fromLabel} to ${rep.toLabel} · generated ${formatDate(new Date(), (await getSettings()).academy.timeZone)}`);
    const widths = [130, ...COLUMNS.slice(1).map(() => (doc.page.width - 80 - 130) / (COLUMNS.length - 1))];
    let y = 115;
    const line = (cells: string[], bold: boolean) => {
      let x = 40;
      doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(bold ? 6.5 : 7.5).fillColor('#111');
      const h = Math.max(...cells.map((c, i) => doc.heightOfString(c, { width: widths[i] - 4 })));
      if (y + h > doc.page.height - 40) { doc.addPage(); y = 40; }
      cells.forEach((c, i) => { doc.text(c, x + 2, y, { width: widths[i] - 4, align: i ? 'center' : 'left' }); x += widths[i]; });
      y += h + 5;
      doc.moveTo(40, y - 2).lineTo(doc.page.width - 40, y - 2).strokeColor('#e2e8f0').lineWidth(0.5).stroke();
    };
    line(COLUMNS.map((c) => c[1]), true);
    for (const x of rep.rows as any[]) line(COLUMNS.map(([k]) => String(x[k] ?? '')), false);
    if (!rep.rows.length) doc.font('Helvetica').fontSize(9).text('No teaching activity in this period.', 40, y);
    doc.end();
    return;
  }
  res.json(rep);
}));

export default r;
