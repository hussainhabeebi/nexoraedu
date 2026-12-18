/**
 * Exam result publishing: optional notification of parents / guardians, no second publish, and published
 * results in the parent portal (only for linked children, only once published). Synthetic data only.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { app, as, makeStudent, makeUser, prisma, sessionFor } from './helpers';

let exOff: string;
beforeAll(async () => {
  exOff = await sessionFor('examofficer');
});

const logsFor = async (key: string, recipients: string[]) => {
  for (let i = 0; i < 20; i++) {
    const n = await prisma.notificationLog.count({ where: { templateKey: key, recipient: { in: recipients } } });
    if (n) return n;
    await new Promise((r) => setTimeout(r, 100));
  }
  return 0;
};

describe('result publishing', () => {
  it('publishes once, notifies parents when asked, and shows results to linked parents only', async () => {
    const st = await makeStudent({});
    const parentUser = await makeUser(['parent']);
    const g = await prisma.guardian.create({ data: { studentId: st.id, name: 'Synthetic Parent', relation: 'Mother', phone: '+919000000001', email: `p${Date.now()}@example.invalid`, userId: parentUser.id } });
    const other = await makeStudent({});
    const exam = await prisma.exam.create({ data: { code: `EX-P-${Date.now()}`, title: 'Publish test', courseId: st.courseId, batchId: st.batchId, startAt: new Date(), endAt: new Date(), totalMarks: 100, passMarks: 40 } });
    await prisma.result.create({ data: { examId: exam.id, studentId: st.id, marks: 72, percentage: 72, grade: 'B', passed: true } });
    const parentTok = await sessionFor(parentUser.username);

    // Not visible to the parent before publishing.
    const before = await request(app).get(`/api/v1/parent/children/${st.id}/results`).set(as(parentTok));
    expect(before.status).toBe(200);
    expect(before.body.items).toEqual([]);

    const p = await request(app).post(`/api/v1/exams/exams/${exam.id}/publish`).set(as(exOff)).send({ notifyStudents: true, notifyGuardians: true });
    expect(p.status, JSON.stringify(p.body)).toBe(200);
    expect(p.body).toMatchObject({ published: 1, studentsNotified: 1, guardiansNotified: 1 });
    expect(await logsFor('result.published_guardian', [g.email!, g.phone, parentUser.id])).toBeGreaterThan(0);

    // A second publish is refused (it would notify everyone again).
    expect((await request(app).post(`/api/v1/exams/exams/${exam.id}/publish`).set(as(exOff)).send({})).status).toBe(409);

    const after = await request(app).get(`/api/v1/parent/children/${st.id}/results`).set(as(parentTok));
    expect(after.body.items).toHaveLength(1);
    expect(after.body.items[0]).toMatchObject({ marks: 72, grade: 'B', passed: true, exam: { title: 'Publish test', totalMarks: 100 } });
    // Another family's child is not reachable.
    expect((await request(app).get(`/api/v1/parent/children/${other.id}/results`).set(as(parentTok))).status).toBe(404);
  });

  it('does not notify parents unless asked', async () => {
    const st = await makeStudent({});
    const g = await prisma.guardian.create({ data: { studentId: st.id, name: 'Synthetic Father', relation: 'Father', phone: '+919000000002', email: `f${Date.now()}@example.invalid` } });
    const exam = await prisma.exam.create({ data: { code: `EX-Q-${Date.now()}`, title: 'Quiet publish', courseId: st.courseId, batchId: st.batchId, startAt: new Date(), endAt: new Date(), totalMarks: 50, passMarks: 20 } });
    await prisma.result.create({ data: { examId: exam.id, studentId: st.id, marks: 30, percentage: 60, grade: 'C', passed: true } });
    const p = await request(app).post(`/api/v1/exams/exams/${exam.id}/publish`).set(as(exOff)).send({});
    expect(p.body).toMatchObject({ published: 1, studentsNotified: 1, guardiansNotified: 0 });
    await new Promise((r) => setTimeout(r, 300));
    expect(await prisma.notificationLog.count({ where: { templateKey: 'result.published_guardian', recipient: { in: [g.email!, g.phone] } } })).toBe(0);
  });
});
