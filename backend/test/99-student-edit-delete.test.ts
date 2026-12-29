/**
 * Student edit and delete (Admin). Delete hides the student everywhere (history kept for audit), frees the phone
 * and e-mail, disables the portal login and ID card, and is refused while payments are not cancelled.
 * Synthetic data only.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { app, as, makeStudent, makeUser, prisma, sessionFor } from './helpers';
import { atomic } from '../src/lib/db';
import { createFeePlan } from '../src/services/finance';

let admin: string, counselor: string, fin: string;
beforeAll(async () => {
  [admin, counselor, fin] = await Promise.all([sessionFor('office', { mfaVerified: true }), sessionFor('counselor1'), sessionFor('finmgr')]);
});

describe('student edit', () => {
  it('admin edits personal details; history and audit record it; others cannot', async () => {
    const st = await makeStudent({});
    const r = await request(app).patch(`/api/v1/students/${st.id}`).set(as(admin)).send({ fullName: 'Synthetic Edited Name', city: 'Kochi' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ fullName: 'Synthetic Edited Name', city: 'Kochi' });
    expect(await prisma.studentHistory.count({ where: { studentId: st.id, type: 'PROFILE' } })).toBe(1);
    expect((await request(app).patch(`/api/v1/students/${st.id}`).set(as(counselor)).send({ fullName: 'Nope' })).status).toBe(403);
  });
});

describe('student delete', () => {
  it('needs the typed student ID and a reason, and is refused while payments are not cancelled', async () => {
    const st = await makeStudent({});
    expect((await request(app).delete(`/api/v1/students/${st.id}`).set(as(admin)).send({ reason: 'Test entry', confirmCode: 'WRONG' })).status).toBe(400);
    expect((await request(app).delete(`/api/v1/students/${st.id}`).set(as(admin)).send({ reason: 'x', confirmCode: st.studentCode })).status).toBe(422);
    await atomic((tx) => createFeePlan(tx, { studentId: st.id, courseId: st.courseId, installments: 2, startDate: '2031-06-03' }));
    const p = await request(app).post('/api/v1/finance/payments').set(as(fin)).set('Idempotency-Key', `del-${st.id}`).send({ studentId: st.id, amount: 100, mode: 'CASH' });
    expect(p.status, JSON.stringify(p.body)).toBe(201);
    const r = await request(app).delete(`/api/v1/students/${st.id}`).set(as(admin)).send({ reason: 'Test entry', confirmCode: st.studentCode });
    expect(r.status).toBe(409);
    expect(r.body.error.message).toMatch(/payment/);
    expect((await request(app).delete(`/api/v1/students/${st.id}`).set(as(counselor)).send({ reason: 'Test entry', confirmCode: st.studentCode })).status).toBe(403);
  });

  it('hides the student everywhere, frees phone and e-mail, and disables login, ID card and parent view', async () => {
    const st = await makeStudent({});
    const u = await makeUser(['student']);
    await prisma.student.update({ where: { id: st.id }, data: { userId: u.id } });
    const parent = await makeUser(['parent']);
    await prisma.guardian.create({ data: { studentId: st.id, name: 'Synthetic Guardian', relation: 'Mother', phone: '+919000000101', userId: parent.id } });
    await request(app).get(`/api/v1/id-cards/students/cards.pdf?ids=${st.id}`).set(as(admin)).buffer(true).parse((res: any, cb: any) => { res.on('data', () => undefined); res.on('end', () => cb(null, null)); });
    const card = await prisma.idCard.findFirstOrThrow({ where: { kind: 'STUDENT', subjectId: st.id } });
    const parentTok = await sessionFor(parent.username);
    expect((await request(app).get('/api/v1/parent/children').set(as(parentTok))).body.items.map((x: any) => x.id)).toContain(st.id);

    const r = await request(app).delete(`/api/v1/students/${st.id}`).set(as(admin)).send({ reason: 'Test student created for a demo', confirmCode: st.studentCode.toLowerCase() });
    expect(r.status, JSON.stringify(r.body)).toBe(200);

    expect((await request(app).get(`/api/v1/students/${st.id}`).set(as(admin))).status).toBe(404);
    const list = await request(app).get(`/api/v1/students?q=${st.studentCode}`).set(as(admin));
    expect(list.body.items.map((x: any) => x.id)).not.toContain(st.id);
    expect((await request(app).get('/api/v1/parent/children').set(as(parentTok))).body.items.map((x: any) => x.id)).not.toContain(st.id);
    expect((await request(app).get(`/api/v1/parent/children/${st.id}/fees`).set(as(parentTok))).status).toBe(404);
    expect((await request(app).get(`/api/v1/public/id-cards/verify/${card.token}`)).body).toMatchObject({ valid: false });
    expect((await prisma.user.findUniqueOrThrow({ where: { id: u.id } })).isActive).toBe(false);
    expect((await request(app).delete(`/api/v1/students/${st.id}`).set(as(admin)).send({ reason: 'Again please', confirmCode: st.studentCode })).status).toBe(404);

    // Kept for audit: the row (marked deleted), its history and the audit log entry.
    const row = await prisma.student.findFirstOrThrow({ where: { id: st.id, deletedAt: { not: null } } });
    expect(row).toMatchObject({ status: 'WITHDRAWN', batchId: null, deletedReason: 'Test student created for a demo' });
    expect(await prisma.studentHistory.count({ where: { studentId: st.id, type: 'DELETED' } })).toBe(1);
    expect(await prisma.auditLog.count({ where: { action: 'DELETE', entity: 'student', entityId: st.id } })).toBe(1);

    // The phone and e-mail can be registered again.
    const again = await prisma.student.create({ data: { studentCode: `TST-R${Date.now()}`.slice(0, 20), fullName: 'Synthetic Re-registered', dob: new Date('2001-01-01'), gender: 'Other', phone: st.phone, phoneNormalized: st.phoneNormalized, email: st.email, emailNormalized: st.emailNormalized, address: 'Synthetic address 2', courseId: st.courseId, status: 'ADMITTED' } });
    expect(again.id).not.toBe(st.id);
  });
});
