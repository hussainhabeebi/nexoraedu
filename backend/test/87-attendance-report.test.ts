/**
 * Faculty step 2: attendance report (below the threshold, default 75%) and the early warning for students trending
 * toward it, with teacher scoping, CSV export audit and the daily alert to teachers and Academic Managers.
 * Synthetic data only.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { app, as, makeStudent, makeUser, prisma, sessionFor } from './helpers';
import { assess } from '../src/services/attendanceRisk';
import { attendanceDigest } from '../src/jobs/scheduler';

describe('early-warning rule (pure)', () => {
  it('below the threshold: classes in a row needed to get back', () => {
    expect(assess({ present: 6, total: 10, recentPresent: 2, recentTotal: 4 }, 75, 5)).toMatchObject({ status: 'BELOW', percentage: 60, classesToRecover: 6 }); // 12/16 = 75%
  });
  it('trending: next absence, recent low, falling near', () => {
    expect(assess({ present: 3, total: 4, recentPresent: 3, recentTotal: 4 }, 75, 5)).toMatchObject({ status: 'TRENDING', reasons: ['NEXT_ABSENCE'] });
    expect(assess({ present: 18, total: 20, recentPresent: 1, recentTotal: 4 }, 75, 5)).toMatchObject({ status: 'TRENDING', reasons: ['RECENT_LOW'] }); // 90% overall: not near the threshold
    expect(assess({ present: 78, total: 100, recentPresent: 3, recentTotal: 4 }, 75, 5)).toMatchObject({ status: 'TRENDING', reasons: ['FALLING_NEAR'] });
  });
  it('on track, and too few classes to judge', () => {
    expect(assess({ present: 19, total: 20, recentPresent: 4, recentTotal: 4 }, 75, 5)).toMatchObject({ status: 'OK', reasons: [] });
    expect(assess({ present: 0, total: 2, recentPresent: 0, recentTotal: 2 }, 75, 5).status).toBe('INSUFFICIENT');
  });
});

describe('attendance report and alerts', () => {
  let batch: { id: string; code: string }, teacher: { id: string; username: string };
  const studentIds: Record<string, string> = {};

  beforeAll(async () => {
    const course = await prisma.course.findUniqueOrThrow({ where: { code: 'FSD' }, include: { subjects: true } });
    batch = await prisma.batch.create({ data: { code: `ATT-${Date.now()}`, name: 'Attendance test batch', courseId: course.id, startDate: new Date(Date.now() - 60 * 864e5), capacity: 30, status: 'RUNNING' } });
    teacher = await makeUser(['faculty']);
    await prisma.facultyAllocation.create({ data: { batchId: batch.id, subjectId: course.subjects[0].id, facultyId: teacher.id } });
    const marker = await prisma.user.findUniqueOrThrow({ where: { username: 'acadmgr' } });
    for (const k of ['low', 'trend', 'ok', 'gone']) studentIds[k] = (await makeStudent({ batchId: batch.id })).id;
    await prisma.student.update({ where: { id: studentIds.gone }, data: { status: 'WITHDRAWN' } });
    // 8 classes: 4 more than 14 days ago, 4 in the last 14 days.
    const days = [40, 35, 30, 25, 10, 7, 5, 2];
    const plan: Record<string, boolean[]> = {
      low: [true, false, true, false, true, false, true, false], // 4/8 = 50%
      trend: [true, true, true, true, true, false, true, false], // 6/8 = 75%; last 14 days 2/4
      ok: [true, true, true, true, true, true, true, true],
      gone: [false, false, false, false, false, false, false, false],
    };
    for (const [i, d] of days.entries()) {
      const startsAt = new Date(Date.now() - d * 864e5);
      const s = await prisma.timetableSession.create({ data: { batchId: batch.id, facultyId: teacher.id, startsAt, endsAt: new Date(startsAt.getTime() + 3600_000) } });
      for (const k of Object.keys(plan)) await prisma.attendance.create({ data: { sessionId: s.id, studentId: studentIds[k], status: plan[k][i] ? 'PRESENT' : 'ABSENT', markedById: marker.id } });
    }
  });

  it('below 75% and trending toward 75% for the batch; withdrawn students left out', async () => {
    const tok = await sessionFor(teacher.username);
    const r = await request(app).get(`/api/v1/academics/attendance/report?batchId=${batch.id}`).set(as(tok));
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.threshold).toBe(75);
    expect(r.body.below.map((x: any) => x.studentId)).toEqual([studentIds.low]);
    expect(r.body.below[0]).toMatchObject({ percentage: 50, present: 4, total: 8, classesToRecover: 8 });
    expect(r.body.trending.map((x: any) => x.studentId)).toEqual([studentIds.trend]);
    expect(r.body.trending[0].reasons).toEqual(['NEXT_ABSENCE', 'RECENT_LOW', 'FALLING_NEAR']); // 75% overall, 50% recently
    expect(r.body.trending[0].reasonText[0]).toMatch(/One more absence/);
    expect(r.body.summary).toMatchObject({ students: 3, below: 1, trending: 1, ok: 1 });
    expect(JSON.stringify(r.body)).not.toContain(studentIds.gone);
  });

  it('teachers see only their own batches; Academic Managers see all; others are refused', async () => {
    const other = await makeUser(['faculty']);
    const otherTok = await sessionFor(other.username);
    expect((await request(app).get(`/api/v1/academics/attendance/report?batchId=${batch.id}`).set(as(otherTok))).status).toBe(404);
    const all = await request(app).get('/api/v1/academics/attendance/report').set(as(otherTok));
    expect(all.body.batches.map((b: any) => b.id)).not.toContain(batch.id);
    const acad = await request(app).get('/api/v1/academics/attendance/report').set(as(await sessionFor('acadmgr')));
    expect(acad.body.batches.map((b: any) => b.id)).toContain(batch.id);
    for (const u of ['counselor1', 'finmgr']) expect((await request(app).get('/api/v1/academics/attendance/report').set(as(await sessionFor(u)))).status, u).toBe(403);
  });

  it('CSV export lists both groups with reasons and is audit-logged', async () => {
    const tok = await sessionFor(teacher.username);
    const csv = await request(app).get(`/api/v1/academics/attendance/report?batchId=${batch.id}&format=csv`).set(as(tok));
    expect(csv.status).toBe(200);
    expect(csv.headers['content-type']).toMatch(/text\/csv/);
    expect(csv.text).toContain('Below');
    expect(csv.text).toContain('Trending toward threshold');
    expect(csv.text).toContain('One more absence');
    expect(await prisma.auditLog.count({ where: { action: 'EXPORT', entity: 'attendance_report', userId: teacher.id } })).toBe(1);
  });

  it('daily alert: the teacher of the batch and the Academic Managers are notified', async () => {
    await attendanceDigest();
    const n = await prisma.notification.findFirstOrThrow({ where: { userId: teacher.id, title: 'Attendance alert for your batches' } });
    expect(n.body).toMatch(/1 student\(s\) below 75% and 1 trending toward 75%/);
    expect(n.link).toBe('/staff/attendance-report');
    const acad = await prisma.user.findUniqueOrThrow({ where: { username: 'acadmgr' } });
    expect(await prisma.notification.count({ where: { userId: acad.id, title: 'Attendance alert' } })).toBeGreaterThan(0);
  });
});
