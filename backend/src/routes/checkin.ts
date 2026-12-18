/**
 * Staff check-in (Faculty module, step 1). Teachers check in once per academy day (Asia/Kolkata):
 *  - by scanning the QR code of a check-in point (offline class), or
 *  - manually: for an online class, or for an offline class without the QR (a reason is required).
 * Check-out can be added once. HR will read this data for staff attendance, so it is entered only once.
 * Admins and Academic Managers (checkin:manage) manage the points and see everyone's check-ins, with late and missed
 * check-ins worked out from each teacher's timetable. Every check-in, change and export is audit-logged; check-ins are
 * never deleted (database triggers).
 */
import { Router, type Request } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma';
import { ah, badRequest, conflict, forbidden, notFound } from '../lib/http';
import { can, userCan } from '../lib/auth';
import { audit } from '../lib/audit';
import { atomic } from '../lib/db';
import { getSettings } from '../lib/settings';
import { randomToken, toCsv } from '../lib/util';
import { formatDate, isoDate, parseIsoDate, toCalendarDate, zonedTimeToUtc } from '../lib/caldate';
import { flagsFor } from '../services/checkinFlags';

const r = Router();
const placeFields = { latitude: z.number().min(-90).max(90).nullable().optional(), longitude: z.number().min(-180).max(180).nullable().optional(), radiusM: z.number().int().min(20).max(20000).nullable().optional() };

/** Minutes after a teacher's first class of the day after which a check-in counts as late. */
export const LATE_GRACE_MIN = 10;

/** Staff only: students and parents never check in. */
function staffOnly(req: Request) {
  const roles = req.user!.roles;
  if (!roles.length || roles.every((x) => x === 'student' || x === 'parent')) throw forbidden('Check-in is for staff.');
}

async function today() {
  const s = await getSettings();
  return { tz: s.academy.timeZone, date: isoDate(toCalendarDate(new Date(), s.academy.timeZone)) };
}

/** UTC range of an academy day. */
function dayRange(date: string, tz: string) {
  const c = parseIsoDate(date);
  if (!c) throw badRequest('Use a date in the form YYYY-MM-DD.');
  const from = zonedTimeToUtc(c, tz);
  return { from, to: new Date(from.getTime() + 864e5) };
}

const view = (c: any, tz: string) => ({
  id: c.id, date: c.date, method: c.method, mode: c.mode, point: c.point ? { id: c.point.id, name: c.point.name } : null,
  checkInAt: c.checkInAt, checkOutAt: c.checkOutAt, note: c.note, user: c.user ? { id: c.user.id, name: c.user.name } : undefined,
  dateLabel: formatDate(c.checkInAt, tz),
});

// ── Teacher / staff: own check-in ──

// Name of the point behind a scanned QR code (so the page can say where you are checking in).
r.get('/points/resolve', ah(async (req, res) => {
  staffOnly(req);
  const code = String(req.query.code ?? '');
  const p = code ? await prisma.checkInPoint.findUnique({ where: { code } }) : null;
  if (!p || !p.isActive) throw notFound('This check-in QR code is not valid. Ask the office for the current code.');
  res.json({ name: p.name });
}));

r.get('/me', ah(async (req, res) => {
  staffOnly(req);
  const { tz, date } = await today();
  const month = /^\d{4}-\d{2}$/.test(String(req.query.month ?? '')) ? String(req.query.month) : date.slice(0, 7);
  const items = await prisma.staffCheckIn.findMany({ where: { userId: req.user!.id, date: { startsWith: month } }, orderBy: { date: 'desc' }, include: { point: true } });
  const t = items.find((i) => i.date === date) ?? null;
  res.json({ today: date, todayCheckIn: t && view(t, tz), month, items: items.map((i) => view(i, tz)), captureLocation: !!(await getSettings()).checkin.captureLocation });
}));

r.post('/', ah(async (req, res) => {
  staffOnly(req);
  const d = z.object({
    pointCode: z.string().trim().min(8).max(64).optional(), mode: z.enum(['OFFLINE', 'ONLINE']).default('OFFLINE'), note: z.string().trim().max(500).optional(),
    latitude: z.number().min(-90).max(90).optional(), longitude: z.number().min(-180).max(180).optional(), accuracyM: z.number().min(0).max(100000).optional(),
  }).parse(req.body);
  // The location is kept only when Settings → Check-in asks for it (and only for offline classes).
  const loc = (await getSettings()).checkin.captureLocation && d.latitude != null && d.longitude != null && (d.pointCode || d.mode === 'OFFLINE')
    ? { latitude: d.latitude, longitude: d.longitude, accuracyM: d.accuracyM ?? null } : {};
  const { tz, date } = await today();
  let pointId: string | null = null;
  let method: 'QR' | 'MANUAL' = 'MANUAL';
  if (d.pointCode) {
    const p = await prisma.checkInPoint.findUnique({ where: { code: d.pointCode } });
    if (!p || !p.isActive) throw badRequest('This check-in QR code is not valid. Ask the office for the current code.');
    pointId = p.id;
    method = 'QR';
  } else if (d.mode === 'OFFLINE' && !d.note) {
    throw badRequest('Without the QR code, give a reason for checking in manually.');
  }
  const mode = method === 'QR' ? 'OFFLINE' : d.mode;
  const existing = await prisma.staffCheckIn.findUnique({ where: { userId_date: { userId: req.user!.id, date } } });
  if (existing) throw conflict('You have already checked in today.');
  let created;
  try {
    created = await atomic(async (tx) => {
      const c = await tx.staffCheckIn.create({ data: { userId: req.user!.id, date, method, mode, pointId, note: d.note || null, ...loc } });
      await audit(tx, req, 'CHECK_IN', 'staff_checkin', c.id, null, { date, method, mode, pointId, location: 'latitude' in loc });
      return c;
    });
  } catch (e: any) {
    if (e?.code === 'P2002' || /UNIQUE constraint failed/i.test(String(e?.message))) throw conflict('You have already checked in today.');
    throw e;
  }
  const full = await prisma.staffCheckIn.findUniqueOrThrow({ where: { id: created.id }, include: { point: true } });
  res.status(201).json(view(full, tz));
}));

r.post('/checkout', ah(async (req, res) => {
  staffOnly(req);
  const { tz, date } = await today();
  const c = await prisma.staffCheckIn.findUnique({ where: { userId_date: { userId: req.user!.id, date } } });
  if (!c) throw badRequest('Check in first.');
  if (c.checkOutAt) throw conflict('You have already checked out today.');
  await atomic(async (tx) => {
    await tx.staffCheckIn.update({ where: { id: c.id }, data: { checkOutAt: new Date() } });
    await audit(tx, req, 'CHECK_OUT', 'staff_checkin', c.id, null, { date });
  });
  res.json(view(await prisma.staffCheckIn.findUniqueOrThrow({ where: { id: c.id }, include: { point: true } }), tz));
}));

// ── Admin / Academic Manager ──

r.get('/points', can('checkin:manage'), ah(async (_req, res) => {
  const items = await prisma.checkInPoint.findMany({ orderBy: [{ isActive: 'desc' }, { name: 'asc' }], include: { _count: { select: { checkIns: true } } } });
  res.json({ items });
}));

r.post('/points', can('checkin:manage'), ah(async (req, res) => {
  const { name, ...place } = z.object({ name: z.string().trim().min(2).max(80), ...placeFields }).parse(req.body);
  const p = await atomic(async (tx) => {
    const p = await tx.checkInPoint.create({ data: { name, code: randomToken(18), ...place } });
    await audit(tx, req, 'CREATE', 'checkin_point', p.id, null, { name, ...place });
    return p;
  });
  res.status(201).json(p);
}));

// Rename, deactivate / reactivate, or issue a new QR code (old printouts stop working).
r.patch('/points/:id', can('checkin:manage'), ah(async (req, res) => {
  const d = z.object({ name: z.string().trim().min(2).max(80).optional(), isActive: z.boolean().optional(), newCode: z.boolean().optional(), ...placeFields }).parse(req.body);
  const before = await prisma.checkInPoint.findUnique({ where: { id: req.params.id } });
  if (!before) throw notFound('Check-in point not found');
  const p = await atomic(async (tx) => {
    const place = Object.fromEntries((['latitude', 'longitude', 'radiusM'] as const).filter((k) => d[k] !== undefined).map((k) => [k, d[k]]));
    const p = await tx.checkInPoint.update({ where: { id: before.id }, data: { ...(d.name ? { name: d.name } : {}), ...(d.isActive !== undefined ? { isActive: d.isActive } : {}), ...(d.newCode ? { code: randomToken(18) } : {}), ...place } });
    await audit(tx, req, 'UPDATE', 'checkin_point', p.id, { name: before.name, isActive: before.isActive, latitude: before.latitude, longitude: before.longitude, radiusM: before.radiusM }, { name: p.name, isActive: p.isActive, newCode: !!d.newCode, ...place });
    return p;
  });
  res.json(p);
}));

/**
 * Daily report: everyone who checked in, plus teachers who had classes that day but did not check in.
 * Late = checked in more than LATE_GRACE_MIN minutes after their first class of the day.
 */
export async function dailyReport(date: string) {
  const s = await getSettings();
  const tz = s.academy.timeZone;
  const { from, to } = dayRange(date, tz);
  const [checkIns, sessions] = await Promise.all([
    prisma.staffCheckIn.findMany({ where: { date }, include: { point: true, user: { select: { id: true, name: true } } }, orderBy: { checkInAt: 'asc' } }),
    prisma.timetableSession.findMany({ where: { startsAt: { gte: from, lt: to }, cancelled: false, facultyId: { not: null } }, select: { facultyId: true, startsAt: true }, orderBy: { startsAt: 'asc' } }),
  ]);
  const firstClass = new Map<string, Date>();
  for (const x of sessions) if (!firstClass.has(x.facultyId!)) firstClass.set(x.facultyId!, x.startsAt);
  const rows = checkIns.map((c) => {
    const first = firstClass.get(c.userId) ?? null;
    const lateMin = first ? Math.floor((c.checkInAt.getTime() - first.getTime()) / 60_000) : null;
    return { ...view(c, tz), firstClassAt: first, late: lateMin != null && lateMin > LATE_GRACE_MIN, lateMinutes: lateMin != null && lateMin > LATE_GRACE_MIN ? lateMin : 0, status: 'CHECKED_IN' as const };
  });
  const checked = new Set(checkIns.map((c) => c.userId));
  const now = Date.now();
  const missingIds = [...firstClass.entries()].filter(([uid, first]) => !checked.has(uid) && first.getTime() <= now).map(([uid]) => uid);
  const missingUsers = missingIds.length ? await prisma.user.findMany({ where: { id: { in: missingIds } }, select: { id: true, name: true } }) : [];
  const missed = missingUsers.map((u) => ({ user: u, firstClassAt: firstClass.get(u.id)!, status: 'MISSED' as const }));
  return {
    date, dateLabel: formatDate(from, tz), graceMinutes: LATE_GRACE_MIN,
    summary: { checkedIn: rows.length, late: rows.filter((x) => x.late).length, missed: missed.length, qr: rows.filter((x) => x.method === 'QR').length, manual: rows.filter((x) => x.method === 'MANUAL').length, online: rows.filter((x) => x.mode === 'ONLINE').length },
    rows, missed,
  };
}

r.get('/report', can('checkin:manage'), ah(async (req, res) => {
  const date = req.query.date ? String(req.query.date) : (await today()).date;
  const rep = await dailyReport(date);
  if (req.query.format === 'csv') {
    const s = await getSettings();
    const t = (v: Date | null) => (v ? new Intl.DateTimeFormat('en-IN', { timeZone: s.academy.timeZone, hour: '2-digit', minute: '2-digit', hour12: true }).format(v) : '');
    const csv = toCsv([
      ...rep.rows.map((x) => ({ Date: rep.dateLabel, Staff: x.user?.name ?? '', Status: x.late ? 'Late' : 'Checked in', 'Check-in': t(x.checkInAt), 'Check-out': t(x.checkOutAt), Method: x.method === 'QR' ? 'QR' : 'Manual', Class: x.mode === 'ONLINE' ? 'Online' : 'Offline', Point: x.point?.name ?? '', 'First class': t(x.firstClassAt), 'Late (min)': x.lateMinutes || '', Note: x.note ?? '' })),
      ...rep.missed.map((x) => ({ Date: rep.dateLabel, Staff: x.user.name, Status: 'Missed', 'Check-in': '', 'Check-out': '', Method: '', Class: '', Point: '', 'First class': t(x.firstClassAt), 'Late (min)': '', Note: '' })),
    ]);
    await audit(prisma, req, 'EXPORT', 'staff_checkin', null, null, { date, rows: rep.rows.length + rep.missed.length });
    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', `attachment; filename="check-ins-${date}.csv"`);
    return res.send(csv);
  }
  res.json(rep);
}));

// ── Unusual check-ins for Admin review (Faculty module 2) ──

/** Flagged check-ins between two academy days, with Admin's review if made. */
export async function flaggedCheckIns(from: string, to: string) {
  const s = await getSettings();
  const tz = s.academy.timeZone;
  const start = parseIsoDate(from), end = parseIsoDate(to);
  if (!start || !end || to < from) throw badRequest('Use dates in the form YYYY-MM-DD.');
  const historyFrom = isoDate(toCalendarDate(new Date(zonedTimeToUtc(start, tz).getTime() - 60 * 864e5), tz));
  const [rows, points] = await Promise.all([
    prisma.staffCheckIn.findMany({ where: { date: { gte: historyFrom, lte: to } }, include: { user: { select: { id: true, name: true } }, point: { select: { name: true } }, review: true }, orderBy: { checkInAt: 'desc' } }),
    prisma.checkInPoint.findMany(),
  ]);
  const byUser = new Map<string, typeof rows>();
  for (const x of rows) { const l = byUser.get(x.userId) ?? []; l.push(x); byUser.set(x.userId, l); }
  const out = [];
  for (const c of rows) {
    if (c.date < from) continue;
    const earlier = (byUser.get(c.userId) ?? []).filter((e) => e.date < c.date);
    const flags = flagsFor(c, earlier, points, s.checkin, tz);
    if (flags.length) out.push({ ...view(c, tz), flags, hasLocation: c.latitude != null, review: c.review ? { decision: c.review.decision, note: c.review.note, reviewedById: c.review.reviewedById, createdAt: c.review.createdAt } : null });
  }
  return out;
}

r.get('/flags', can('checkin:manage'), ah(async (req, res) => {
  const { date } = await today();
  const q = z.object({ from: z.string().optional(), to: z.string().optional() }).parse(req.query);
  const to = q.to || date;
  const from = q.from || isoDate(toCalendarDate(new Date(Date.now() - 13 * 864e5), (await getSettings()).academy.timeZone));
  if (parseIsoDate(from) && parseIsoDate(to) && (Date.parse(to) - Date.parse(from)) / 864e5 > 92) throw badRequest('Choose at most three months.');
  const items = await flaggedCheckIns(from, to);
  const reviewers = [...new Set(items.map((i) => i.review?.reviewedById).filter((x): x is string => !!x))];
  const names = Object.fromEntries((await prisma.user.findMany({ where: { id: { in: reviewers } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]));
  res.json({ from, to, items: items.map((i) => ({ ...i, review: i.review && { ...i.review, reviewedBy: names[i.review.reviewedById] ?? null } })), pending: items.filter((i) => !i.review).length, settings: (await getSettings()).checkin });
}));

r.post('/:id/review', can('checkin:manage'), ah(async (req, res) => {
  const d = z.object({ decision: z.enum(['OK', 'FOLLOW_UP']), note: z.string().trim().max(500).optional() }).parse(req.body);
  const c = await prisma.staffCheckIn.findUnique({ where: { id: String(req.params.id) }, include: { review: true } });
  if (!c) throw notFound('Check-in not found');
  if (c.review) throw conflict('This check-in has already been reviewed.');
  if (c.userId === req.user!.id) throw forbidden('You cannot review your own check-in.');
  if (d.decision === 'FOLLOW_UP' && !d.note) throw badRequest('Add a short note on what to follow up.');
  const flags = (await flaggedCheckIns(c.date, c.date)).find((x) => x.id === c.id)?.flags ?? [];
  const rv = await atomic(async (tx) => {
    const rv = await tx.checkInReview.create({ data: { checkInId: c.id, flags, decision: d.decision, note: d.note || null, reviewedById: req.user!.id } });
    await audit(tx, req, 'REVIEW', 'staff_checkin', c.id, null, { decision: d.decision, note: d.note || null, flags: flags.map((f) => f.code) });
    return rv;
  });
  res.status(201).json(rv);
}));

// Teachers' own view of whether they may see the admin area (used by the page).
r.get('/access', ah(async (req, res) => res.json({ manage: userCan(req, 'checkin:manage') })));

export default r;
