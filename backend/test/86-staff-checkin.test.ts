/**
 * Staff check-in (Faculty step 1): QR and manual check-in for offline / online classes, one per academy day,
 * check-out once, history that cannot be deleted or rewritten, check-in points with replaceable QR codes,
 * permissions, and the daily report with late and missed teachers worked out from the timetable. Synthetic data only.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { app, as, makeUser, prisma, sessionFor } from './helpers';
import { isoDate, toCalendarDate } from '../src/lib/caldate';

const TZ = 'Asia/Kolkata';
const todayIso = () => isoDate(toCalendarDate(new Date(), TZ));
let acad: string, admin: string, point: { id: string; code: string; name: string };

beforeAll(async () => {
  [acad, admin] = await Promise.all([sessionFor('acadmgr'), sessionFor('office')]);
});

const teacher = async () => {
  const u = await makeUser(['faculty']);
  return { u, tok: await sessionFor(u.username) };
};
const checkIn = (tok: string, body: object) => request(app).post('/api/v1/checkin').set(as(tok)).send(body);

describe('check-in points (QR codes)', () => {
  it('Academic Managers and Admins manage points; teachers and others cannot', async () => {
    const r = await request(app).post('/api/v1/checkin/points').set(as(acad)).send({ name: 'Classroom 1' });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    point = r.body;
    expect(point.code).toMatch(/^[A-Za-z0-9_-]{24}$/);
    expect((await request(app).get('/api/v1/checkin/points').set(as(admin))).body.items.some((p: any) => p.id === point.id)).toBe(true);
    for (const u of ['faculty1', 'counselor1', 'finmgr']) {
      const tok = await sessionFor(u);
      expect((await request(app).get('/api/v1/checkin/points').set(as(tok))).status, u).toBe(403);
      expect((await request(app).post('/api/v1/checkin/points').set(as(tok)).send({ name: 'X room' })).status, u).toBe(403);
      expect((await request(app).get('/api/v1/checkin/report').set(as(tok))).status, u).toBe(403);
    }
    expect(await prisma.auditLog.count({ where: { action: 'CREATE', entity: 'checkin_point', entityId: point.id } })).toBe(1);
  });

  it('a scanned code shows the point name; unknown codes are refused', async () => {
    const { tok } = await teacher();
    expect((await request(app).get(`/api/v1/checkin/points/resolve?code=${point.code}`).set(as(tok))).body).toEqual({ name: 'Classroom 1' });
    expect((await request(app).get('/api/v1/checkin/points/resolve?code=not-a-real-code-123').set(as(tok))).status).toBe(404);
  });
});

describe('teacher check-in', () => {
  it('QR check-in: once per academy day, offline, linked to the point, audited', async () => {
    const { u, tok } = await teacher();
    const r = await checkIn(tok, { pointCode: point.code, mode: 'ONLINE' }); // a QR check-in is always offline
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body).toMatchObject({ date: todayIso(), method: 'QR', mode: 'OFFLINE', point: { id: point.id, name: 'Classroom 1' } });
    expect((await checkIn(tok, { pointCode: point.code })).status).toBe(409);
    expect((await checkIn(tok, { mode: 'ONLINE' })).status).toBe(409);
    expect(await prisma.staffCheckIn.count({ where: { userId: u.id } })).toBe(1);
    expect(await prisma.auditLog.count({ where: { action: 'CHECK_IN', userId: u.id } })).toBe(1);
    const me = await request(app).get('/api/v1/checkin/me').set(as(tok));
    expect(me.body).toMatchObject({ today: todayIso(), todayCheckIn: { method: 'QR' } });
    expect(me.body.items).toHaveLength(1);
  });

  it('manual: online class allowed; offline without the QR needs a reason', async () => {
    const a = await teacher();
    const on = await checkIn(a.tok, { mode: 'ONLINE', note: 'Batch on Google Meet' });
    expect(on.status).toBe(201);
    expect(on.body).toMatchObject({ method: 'MANUAL', mode: 'ONLINE', point: null, note: 'Batch on Google Meet' });
    const b = await teacher();
    expect((await checkIn(b.tok, { mode: 'OFFLINE' })).status).toBe(400);
    const off = await checkIn(b.tok, { mode: 'OFFLINE', note: 'QR code missing in the classroom' });
    expect(off.status).toBe(201);
    expect(off.body).toMatchObject({ method: 'MANUAL', mode: 'OFFLINE' });
  });

  it('check-out once; history cannot be deleted or rewritten', async () => {
    const { u, tok } = await teacher();
    expect((await request(app).post('/api/v1/checkin/checkout').set(as(tok))).status).toBe(400); // not checked in
    await checkIn(tok, { mode: 'ONLINE' });
    const out = await request(app).post('/api/v1/checkin/checkout').set(as(tok));
    expect(out.status).toBe(200);
    expect(out.body.checkOutAt).toBeTruthy();
    expect((await request(app).post('/api/v1/checkin/checkout').set(as(tok))).status).toBe(409);
    const row = await prisma.staffCheckIn.findFirstOrThrow({ where: { userId: u.id } });
    await expect(prisma.staffCheckIn.delete({ where: { id: row.id } })).rejects.toThrow(/never deleted/);
    await expect(prisma.staffCheckIn.update({ where: { id: row.id }, data: { checkInAt: new Date(0) } })).rejects.toThrow(/only the check-out/);
    await expect(prisma.staffCheckIn.update({ where: { id: row.id }, data: { checkOutAt: new Date() } })).rejects.toThrow(/already recorded/);
  });

  it('deactivated points and replaced QR codes stop working; points are never deleted', async () => {
    const p = (await request(app).post('/api/v1/checkin/points').set(as(admin)).send({ name: 'Front office' })).body;
    const renewed = await request(app).patch(`/api/v1/checkin/points/${p.id}`).set(as(admin)).send({ newCode: true });
    expect(renewed.body.code).not.toBe(p.code);
    const a = await teacher();
    expect((await checkIn(a.tok, { pointCode: p.code })).status).toBe(400); // old printout
    expect((await checkIn(a.tok, { pointCode: renewed.body.code })).status).toBe(201);
    await request(app).patch(`/api/v1/checkin/points/${p.id}`).set(as(admin)).send({ isActive: false });
    const b = await teacher();
    expect((await checkIn(b.tok, { pointCode: renewed.body.code })).status).toBe(400);
    await expect(prisma.checkInPoint.delete({ where: { id: p.id } })).rejects.toThrow(/never deleted/);
  });

  it('students and parents cannot check in', async () => {
    for (const role of ['student', 'parent']) {
      const u = await makeUser([role]);
      const tok = await sessionFor(u.username);
      expect((await checkIn(tok, { mode: 'ONLINE' })).status, role).toBe(403);
      expect((await request(app).get('/api/v1/checkin/me').set(as(tok))).status, role).toBe(403);
    }
  });
});

describe('daily report', () => {
  it('late after the first class, missed when a teacher had classes but no check-in; CSV export audited', async () => {
    const batch = await prisma.batch.findFirstOrThrow();
    const now = Date.now();
    const late = await teacher();
    const missed = await teacher();
    const noClass = await teacher();
    // First classes of the day: 60 minutes ago (late teacher) and 30 minutes ago (missed teacher).
    await prisma.timetableSession.create({ data: { batchId: batch.id, facultyId: late.u.id, startsAt: new Date(now - 60 * 60_000), endsAt: new Date(now + 60 * 60_000) } });
    await prisma.timetableSession.create({ data: { batchId: batch.id, facultyId: missed.u.id, startsAt: new Date(now - 30 * 60_000), endsAt: new Date(now + 30 * 60_000) } });
    await checkIn(late.tok, { mode: 'ONLINE' });
    await checkIn(noClass.tok, { mode: 'ONLINE' });

    const rep = await request(app).get(`/api/v1/checkin/report?date=${todayIso()}`).set(as(acad));
    expect(rep.status, JSON.stringify(rep.body)).toBe(200);
    const lateRow = rep.body.rows.find((x: any) => x.user.id === late.u.id);
    expect(lateRow).toMatchObject({ late: true, status: 'CHECKED_IN' });
    expect(lateRow.lateMinutes).toBeGreaterThanOrEqual(59);
    expect(rep.body.rows.find((x: any) => x.user.id === noClass.u.id)).toMatchObject({ late: false, firstClassAt: null });
    expect(rep.body.missed.map((x: any) => x.user.id)).toContain(missed.u.id);
    expect(rep.body.missed.map((x: any) => x.user.id)).not.toContain(late.u.id);
    expect(rep.body.summary.late).toBeGreaterThanOrEqual(1);
    expect(rep.body.dateLabel).toMatch(/\d{4}/);

    const csv = await request(app).get(`/api/v1/checkin/report?date=${todayIso()}&format=csv`).set(as(admin));
    expect(csv.status).toBe(200);
    expect(csv.headers['content-type']).toMatch(/text\/csv/);
    expect(csv.text).toContain('Missed');
    expect(csv.text).toContain('Late');
    expect(await prisma.auditLog.count({ where: { action: 'EXPORT', entity: 'staff_checkin' } })).toBeGreaterThan(0);
    expect((await request(app).get('/api/v1/checkin/report?date=17-12-2026').set(as(acad))).status).toBe(400);
  });
});
