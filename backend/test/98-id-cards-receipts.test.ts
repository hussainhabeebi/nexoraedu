/**
 * ID cards and the fee receipts section: cards issued on first print and reprinted unchanged, QR verification,
 * reissue revokes the old card, the student's own card in the portal, staff cards, the receipts bundle and resend.
 * Synthetic data only.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { app, as, makeStudent, makeUser, prisma, sessionFor } from './helpers';
import { atomic } from '../src/lib/db';
import { createFeePlan } from '../src/services/finance';

let admin: string, hr: string, fin: string, counselor: string;
beforeAll(async () => {
  [admin, hr, fin, counselor] = await Promise.all([sessionFor('office', { mfaVerified: true }), sessionFor('hrmgr'), sessionFor('finmgr'), sessionFor('counselor1')]);
});

const pdf = (r: request.Response) => r.status === 200 && String(r.headers['content-type']).includes('application/pdf');
const binary = (r: any, cb: any) => { const c: Buffer[] = []; r.on('data', (x: Buffer) => c.push(x)); r.on('end', () => cb(null, Buffer.concat(c))); };

describe('student ID cards', () => {
  it('issues on first print, reprints the same card, verifies, and reissue revokes the old card', async () => {
    const st = await makeStudent({});
    const u = await makeUser(['student']);
    await prisma.student.update({ where: { id: st.id }, data: { userId: u.id } });
    const stTok = await sessionFor(u.username);

    // Not issued yet: the student cannot download it.
    expect((await request(app).get('/api/v1/portal/id-card.pdf').set(as(stTok))).status).toBe(404);
    const list = await request(app).get(`/api/v1/id-cards/students?q=${st.studentCode}&issued=no`).set(as(admin));
    expect(list.status, JSON.stringify(list.body)).toBe(200);
    expect(list.body.items.map((x: any) => x.id)).toContain(st.id);

    const p1 = await request(app).get(`/api/v1/id-cards/students/cards.pdf?ids=${st.id}`).set(as(admin)).buffer(true).parse(binary);
    expect(pdf(p1), p1.text).toBe(true);
    expect((p1.body as Buffer).subarray(0, 4).toString()).toBe('%PDF');
    const cards = await prisma.idCard.findMany({ where: { kind: 'STUDENT', subjectId: st.id } });
    expect(cards).toHaveLength(1);
    expect(cards[0]!.cardNumber).toMatch(/^IDS-\d{4}-\d{5}$/);
    expect(pdf(await request(app).get(`/api/v1/id-cards/students/cards.pdf?ids=${st.id}&layout=single`).set(as(admin)).buffer(true).parse(binary))).toBe(true);
    expect(await prisma.idCard.count({ where: { kind: 'STUDENT', subjectId: st.id } })).toBe(1); // same card reprinted

    const v = await request(app).get(`/api/v1/public/id-cards/verify/${cards[0]!.token}`);
    expect(v.body).toMatchObject({ valid: true, name: st.fullName, code: st.studentCode, cardNumber: cards[0]!.cardNumber });
    expect(v.body).not.toHaveProperty('phone');
    expect((await request(app).get('/api/v1/public/id-cards/verify/not-a-real-token-123456')).body).toMatchObject({ valid: false, reason: 'NOT_FOUND' });

    // The student can now download their own card.
    expect(pdf(await request(app).get('/api/v1/portal/id-card.pdf').set(as(stTok)).buffer(true).parse(binary))).toBe(true);

    const re = await request(app).post(`/api/v1/id-cards/${cards[0]!.id}/reissue`).set(as(admin)).send({ reason: 'Lost card' });
    expect(re.status, JSON.stringify(re.body)).toBe(200);
    expect(re.body.replaces).toBe(cards[0]!.cardNumber);
    expect((await request(app).get(`/api/v1/public/id-cards/verify/${cards[0]!.token}`)).body).toMatchObject({ valid: false, reason: 'REPLACED_OR_REVOKED' });
    const fresh = await prisma.idCard.findUniqueOrThrow({ where: { id: re.body.id } });
    expect((await request(app).get(`/api/v1/public/id-cards/verify/${fresh.token}`)).body.valid).toBe(true);
    expect((await request(app).post(`/api/v1/id-cards/${cards[0]!.id}/reissue`).set(as(admin)).send({ reason: 'Again' })).status).toBe(400);

    // A withdrawn student's card is no longer valid.
    await prisma.student.update({ where: { id: st.id }, data: { status: 'WITHDRAWN' } });
    expect((await request(app).get(`/api/v1/public/id-cards/verify/${fresh.token}`)).body).toMatchObject({ valid: false, reason: 'NOT_ACTIVE' });
    expect(await prisma.auditLog.count({ where: { entity: 'id_card', action: { in: ['GENERATE', 'REVOKE', 'ISSUE'] }, newValues: { not: undefined } } })).toBeGreaterThan(0);
  });

  it('bulk prints need a filter, and staff without permission cannot print', async () => {
    expect((await request(app).get('/api/v1/id-cards/students/cards.pdf').set(as(admin))).status).toBe(400);
    expect((await request(app).get('/api/v1/id-cards/students').set(as(counselor))).status).toBe(403);
  });

  it('cards cannot be deleted or rewritten in the database', async () => {
    const st = await makeStudent({});
    await request(app).get(`/api/v1/id-cards/students/cards.pdf?ids=${st.id}`).set(as(admin)).buffer(true).parse(binary);
    const c = await prisma.idCard.findFirstOrThrow({ where: { subjectId: st.id } });
    await expect(prisma.idCard.delete({ where: { id: c.id } })).rejects.toThrow();
    await expect(prisma.idCard.update({ where: { id: c.id }, data: { token: 'x'.repeat(24) } })).rejects.toThrow();
  });
});

describe('staff ID cards', () => {
  it('HR prints staff cards and they verify', async () => {
    const u = await makeUser(['faculty']);
    const list = await request(app).get(`/api/v1/id-cards/staff?q=${u.username}`).set(as(hr));
    expect(list.status, JSON.stringify(list.body)).toBe(200);
    expect(list.body.items[0]).toMatchObject({ id: u.id, card: null });
    expect(pdf(await request(app).get(`/api/v1/id-cards/staff/cards.pdf?ids=${u.id}`).set(as(hr)).buffer(true).parse(binary))).toBe(true);
    const c = await prisma.idCard.findFirstOrThrow({ where: { kind: 'STAFF', subjectId: u.id } });
    expect(c.cardNumber).toMatch(/^IDE-/);
    expect((await request(app).get(`/api/v1/public/id-cards/verify/${c.token}`)).body).toMatchObject({ valid: true, kind: 'STAFF' });
  });
});

describe('fee receipts section', () => {
  it('downloads all receipts of a date range in one PDF and resends a receipt', async () => {
    const st = await makeStudent({});
    await atomic((tx) => createFeePlan(tx, { studentId: st.id, courseId: st.courseId, installments: 2, startDate: '2031-06-03' }));
    const p = await request(app).post('/api/v1/finance/payments').set(as(fin)).set('Idempotency-Key', `idc-${st.id}`).send({ studentId: st.id, amount: 250, mode: 'UPI', reference: `idc-${st.id}` });
    expect(p.status, JSON.stringify(p.body)).toBe(201);
    const day = new Date(p.body.paidAt).toISOString().slice(0, 10);

    expect((await request(app).get('/api/v1/finance/receipts/bundle.pdf').set(as(fin))).status).toBe(400); // range required
    const b = await request(app).get(`/api/v1/finance/receipts/bundle.pdf?from=${day}&to=${day}&q=${p.body.receiptNumber}`).set(as(fin)).buffer(true).parse(binary);
    expect(pdf(b), b.text).toBe(true);
    expect(await prisma.auditLog.count({ where: { action: 'DOWNLOAD', entity: 'receipt', entityId: null } })).toBeGreaterThan(0);

    const before = await prisma.notificationLog.count({ where: { templateKey: 'payment.received', recipient: st.email } });
    const r = await request(app).post(`/api/v1/finance/payments/${p.body.id}/resend-receipt`).set(as(fin)).send({});
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    let after = before;
    for (let i = 0; i < 20 && after <= before; i++) { await new Promise((x) => setTimeout(x, 100)); after = await prisma.notificationLog.count({ where: { templateKey: 'payment.received', recipient: st.email } }); }
    expect(after).toBeGreaterThan(before);
    expect((await request(app).post(`/api/v1/finance/payments/${p.body.id}/resend-receipt`).set(as(counselor)).send({})).status).toBe(403);
  });
});
