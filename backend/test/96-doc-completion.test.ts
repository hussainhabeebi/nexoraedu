/**
 * Completing the client document: unusual check-in flags with Admin review (Faculty module 2), possibly unreadable
 * documents (Administration), text messages through a replaceable provider, students at risk (advanced flags),
 * and a staff account for a hired applicant. Synthetic data only; outside services are stubbed.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { app, as, makeStudent, makeUser, prisma, sessionFor } from './helpers';
import { invalidateSettings } from '../src/lib/settings';
import { atomic } from '../src/lib/db';
import { createFeePlan } from '../src/services/finance';
import { checkFileQuality, imageSize } from '../src/lib/fileQuality';
import { distanceM, flagsFor } from '../src/services/checkinFlags';
import { sendSms, smsProblem } from '../src/services/sms';

/** A PNG header of the given size (enough for the size check; the rest is padding). */
const png = (w: number, h: number, pad = 100) => {
  const b = Buffer.alloc(33 + pad);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b, 0);
  b.writeUInt32BE(13, 8); b.write('IHDR', 12, 'latin1'); b.writeUInt32BE(w, 16); b.writeUInt32BE(h, 20);
  return b;
};

describe('rules', () => {
  it('reads image sizes and flags files that may be unreadable', () => {
    expect(imageSize(png(1200, 1600), 'image/png')).toEqual({ width: 1200, height: 1600 });
    expect(checkFileQuality(png(100, 120), 'image/png').flags.join(' ')).toContain('Low resolution (100×120)');
    expect(checkFileQuality(Buffer.concat([png(2000, 3000), Buffer.alloc(40000)]), 'image/png').flags).toEqual([]);
    const pdf = Buffer.from('%PDF-1.4\n/Encrypt 5 0 R\n' + 'x'.repeat(3000));
    expect(checkFileQuality(pdf, 'application/pdf').flags.join(' ')).toMatch(/Password-protected.*cut off/);
  });
  it('flags unusual times, far-away scans and repeated manual check-ins', () => {
    const s = { captureLocation: true, earliestTime: '06:30', latestTime: '20:00', unusualMinutes: 90, defaultRadiusM: 300, manualRepeatCount: 3 };
    const row = (date: string, iso: string, extra: any = {}) => ({ id: date, userId: 'u', date, method: 'QR', mode: 'OFFLINE', pointId: 'p', checkInAt: new Date(iso), latitude: null, longitude: null, accuracyM: null, ...extra });
    const earlier = ['05', '04', '03', '02', '01'].map((d) => row(`2026-11-${d}`, `2026-11-${d}T03:30:00Z`));
    const points = [{ id: 'p', name: 'Main gate', latitude: 11.2588, longitude: 75.7804, radiusM: 200, isActive: true }];
    expect(flagsFor(row('2026-11-06', '2026-11-06T03:40:00Z'), earlier, points, s, 'Asia/Kolkata')).toEqual([]);
    expect(flagsFor(row('2026-11-06', '2026-11-06T07:30:00Z'), earlier, points, s, 'Asia/Kolkata').map((f) => f.code)).toEqual(['UNUSUAL_TIME']);
    expect(flagsFor(row('2026-11-06', '2026-11-06T16:45:00Z'), earlier, points, s, 'Asia/Kolkata').map((f) => f.code)).toEqual(['OUTSIDE_HOURS', 'UNUSUAL_TIME']);
    expect(flagsFor(row('2026-11-06', '2026-11-06T03:30:00Z', { latitude: 11.30, longitude: 75.80, accuracyM: 20 }), earlier, points, s, 'Asia/Kolkata')[0].message).toMatch(/QR scanned .* km from Main gate/);
    const manual = ['05', '04'].map((d) => row(`2026-11-${d}`, `2026-11-${d}T03:30:00Z`, { method: 'MANUAL', pointId: null }));
    expect(flagsFor(row('2026-11-06', '2026-11-06T03:30:00Z', { method: 'MANUAL', pointId: null }), manual, points, s, 'Asia/Kolkata').map((f) => f.code)).toEqual(['MANUAL_REPEAT']);
    expect(Math.round(distanceM({ lat: 11.2588, lng: 75.7804 }, { lat: 11.2678, lng: 75.7804 }))).toBeGreaterThan(990);
  });
});

describe('text messages', () => {
  const realFetch = globalThis.fetch;
  const calls: any[] = [];
  beforeAll(() => {
    vi.stubGlobal('fetch', async (url: any, init: any) => {
      const u = String(url);
      if (u.startsWith('https://api.twilio.com/') || u.startsWith('https://control.msg91.com/')) {
        calls.push({ url: u, init });
        return new Response(JSON.stringify(u.includes('twilio') ? { sid: 'SM123' } : { type: 'success', message: 'req-1' }), { status: 201, headers: { 'Content-Type': 'application/json' } });
      }
      return realFetch(url, init);
    });
  });
  afterAll(() => {
    vi.unstubAllGlobals();
    for (const k of ['SMS_PROVIDER', 'TWILIO_ACCOUNT_SID', 'TWILIO_AUTH_TOKEN', 'TWILIO_FROM', 'MSG91_AUTH_KEY', 'MSG91_TEMPLATE_ID']) delete process.env[k];
  });
  it('is off until a provider and its keys are set; then sends through Twilio or MSG91', async () => {
    expect(smsProblem()).toMatch(/No text-message/);
    process.env.SMS_PROVIDER = 'twilio';
    expect(smsProblem()).toMatch(/incomplete/);
    await expect(sendSms('9000012345', 'Hi')).rejects.toThrow(/incomplete/);
    Object.assign(process.env, { TWILIO_ACCOUNT_SID: 'ACtest', TWILIO_AUTH_TOKEN: 'test-token-not-real', TWILIO_FROM: '+15005550006' });
    expect(await sendSms('90000 12345', 'Fee reminder')).toEqual({ id: 'SM123' });
    expect(String(calls.at(-1).init.body)).toContain('To=%2B919000012345');
    process.env.SMS_PROVIDER = 'msg91';
    Object.assign(process.env, { MSG91_AUTH_KEY: 'test-key-not-real', MSG91_TEMPLATE_ID: 'tpl1' });
    expect(await sendSms('+91 90000 12345', 'Fee reminder')).toEqual({ id: 'req-1' });
    expect(JSON.parse(calls.at(-1).init.body).recipients[0]).toMatchObject({ mobiles: '919000012345', message: 'Fee reminder' });
  });
});

describe('completing the document', () => {
  let office: string, hrm: string, sa: string;
  beforeAll(async () => {
    [office, hrm] = await Promise.all([sessionFor('office', { mfaVerified: true }), sessionFor('hrmgr')]);
    sa = await sessionFor((await makeUser(['super_admin'])).username, { mfaVerified: true });
  });

  it('check-in location is kept only when Settings asks for it', async () => {
    const t1 = await sessionFor((await makeUser(['faculty'])).username);
    const a = await request(app).post('/api/v1/checkin').set(as(t1)).send({ mode: 'OFFLINE', note: 'QR not working', latitude: 11.25, longitude: 75.78, accuracyM: 15 });
    expect(a.status, JSON.stringify(a.body)).toBe(201);
    expect((await prisma.staffCheckIn.findUniqueOrThrow({ where: { id: a.body.id } })).latitude).toBeNull();
    expect((await request(app).put('/api/v1/admin/settings/checkin').set(as(sa)).send({ captureLocation: true })).status).toBe(200);
    invalidateSettings();
    const t2 = await sessionFor((await makeUser(['faculty'])).username);
    expect((await request(app).get('/api/v1/checkin/me').set(as(t2))).body.captureLocation).toBe(true);
    const b = await request(app).post('/api/v1/checkin').set(as(t2)).send({ mode: 'OFFLINE', note: 'QR not working', latitude: 11.25, longitude: 75.78, accuracyM: 15 });
    expect((await prisma.staffCheckIn.findUniqueOrThrow({ where: { id: b.body.id } })).latitude).toBe(11.25);
    await request(app).put('/api/v1/admin/settings/checkin').set(as(sa)).send({ captureLocation: false });
    invalidateSettings();
  });

  it('unusual check-ins are listed for Admin, who records a review once', async () => {
    const t = await makeUser(['faculty']);
    for (const d of ['01', '02', '03', '04', '05']) await prisma.staffCheckIn.create({ data: { userId: t.id, date: `2026-10-${d}`, method: 'QR', mode: 'OFFLINE', checkInAt: new Date(`2026-10-${d}T03:30:00Z`) } });
    const odd = await prisma.staffCheckIn.create({ data: { userId: t.id, date: '2026-10-08', method: 'QR', mode: 'OFFLINE', checkInAt: new Date('2026-10-08T16:50:00Z') } });
    expect((await request(app).get('/api/v1/checkin/flags?from=2026-10-01&to=2026-10-08').set(as(await sessionFor('faculty1')))).status).toBe(403);
    const f = await request(app).get('/api/v1/checkin/flags?from=2026-10-01&to=2026-10-08').set(as(office));
    expect(f.status, JSON.stringify(f.body)).toBe(200);
    const item = f.body.items.find((i: any) => i.id === odd.id);
    expect(item.flags.map((x: any) => x.code)).toEqual(['OUTSIDE_HOURS', 'UNUSUAL_TIME']);
    expect(item.review).toBeNull();
    expect((await request(app).post(`/api/v1/checkin/${odd.id}/review`).set(as(office)).send({ decision: 'FOLLOW_UP' })).status).toBe(400);
    expect((await request(app).post(`/api/v1/checkin/${odd.id}/review`).set(as(office)).send({ decision: 'OK', note: 'Evening workshop' })).status).toBe(201);
    expect((await request(app).post(`/api/v1/checkin/${odd.id}/review`).set(as(office)).send({ decision: 'OK' })).status).toBe(409);
    const again = await request(app).get('/api/v1/checkin/flags?from=2026-10-08&to=2026-10-08').set(as(office));
    expect(again.body.items.find((i: any) => i.id === odd.id).review).toMatchObject({ decision: 'OK', note: 'Evening workshop' });
    expect(await prisma.auditLog.count({ where: { action: 'REVIEW', entityId: odd.id } })).toBe(1);
    const rv = await prisma.checkInReview.findUniqueOrThrow({ where: { checkInId: odd.id } });
    await expect(prisma.checkInReview.update({ where: { id: rv.id }, data: { note: 'changed' } })).rejects.toThrow();
  });

  it('flags a low-resolution document upload in the documents-pending report', async () => {
    const st = await makeStudent({});
    const up = await request(app).post(`/api/v1/students/${st.id}/documents`).set(as(office)).field('type', 'photo').attach('file', png(120, 150), { filename: 'photo.png', contentType: 'image/png' });
    expect(up.status, JSON.stringify(up.body)).toBe(201);
    const rep = await request(app).get('/api/v1/dashboard/reports/documents-pending').set(as(office));
    expect(rep.status).toBe(200);
    const row = (rep.body.rows ?? []).find((r: any) => r.ID === st.studentCode);
    expect(row['Possibly unreadable']).toContain('Low resolution (120×150)');
    const chk = await request(app).post('/api/v1/administration/documents/check-files').set(as(office)).send({});
    expect(chk.status).toBe(200);
  });

  it('students at risk combine fees, attendance and marks; thresholds are settings', async () => {
    const st = await makeStudent({});
    await atomic((tx) => createFeePlan(tx, { studentId: st.id, courseId: st.courseId, installments: 2, startDate: new Date(Date.now() - 120 * 864e5) }));
    const find = async () => ((await request(app).get('/api/v1/dashboard/reports/students-at-risk').set(as(office))).body.rows ?? []).find((r: any) => r.ID === st.studentCode);
    expect(await find()).toBeUndefined(); // one signal; two needed by default
    expect((await request(app).put('/api/v1/admin/settings/insights').set(as(sa)).send({ atRiskMinSignals: 1 })).status).toBe(200);
    invalidateSettings();
    const row = await find();
    expect(row.Flags).toMatch(/Fees overdue \d+ days/);
    expect((await request(app).get('/api/v1/dashboard/reports/students-at-risk').set(as(await sessionFor('counselor1')))).status).toBe(403);
    await request(app).put('/api/v1/admin/settings/insights').set(as(sa)).send({ atRiskMinSignals: 2 });
    invalidateSettings();
  });

  it('Admin creates the staff account for a hired applicant (activation link, HR record)', async () => {
    const o = await request(app).post('/api/v1/recruitment/openings').set(as(hrm)).send({ title: 'Accounts Trainer', description: 'Teach Tally and GST to diploma students.', employmentType: 'PART_TIME', status: 'OPEN' });
    const a = await request(app).post('/api/v1/recruitment/applicants').set(as(hrm)).send({ openingId: o.body.id, name: 'Meera Synthetic', email: 'meera.synthetic@example.invalid', phone: '9000077777', source: 'WALK_IN' });
    const id = a.body.id;
    const body = { username: 'meera.synthetic', roles: ['faculty'], joiningDate: '2027-01-04' };
    expect((await request(app).post(`/api/v1/recruitment/applicants/${id}/create-account`).set(as(office)).send(body)).status).toBe(400); // not hired yet
    for (const stage of ['OFFERED', 'HIRED']) await request(app).post(`/api/v1/recruitment/applicants/${id}/stage`).set(as(hrm)).send({ stage });
    expect((await request(app).post(`/api/v1/recruitment/applicants/${id}/create-account`).set(as(hrm)).send(body)).status).toBe(403);
    const c = await request(app).post(`/api/v1/recruitment/applicants/${id}/create-account`).set(as(office)).send(body);
    expect(c.status, JSON.stringify(c.body)).toBe(201);
    expect(c.body.activationSent).toBe(true);
    const u = await prisma.user.findUniqueOrThrow({ where: { id: c.body.id }, include: { staffRecord: true } });
    expect(u).toMatchObject({ name: 'Meera Synthetic', email: 'meera.synthetic@example.invalid', designation: 'Accounts Trainer' });
    expect(u.staffRecord).toMatchObject({ employmentType: 'PART_TIME', contractStart: '2027-01-04' });
    expect((await prisma.jobApplicant.findUniqueOrThrow({ where: { id } })).hiredUserId).toBe(u.id);
    expect((await request(app).post(`/api/v1/recruitment/applicants/${id}/create-account`).set(as(office)).send(body)).status).toBe(409);
  });
});
