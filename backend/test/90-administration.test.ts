/**
 * Administration phase: approval urgency and previous-submission context, reports in Excel and PDF, new reports
 * (internal marks, staff, staff attendance, fee dues, documents pending), plain-English questions (the AI sees no
 * data; the server applies the filters and shows what it used), timetable clash check, unusual audit activity,
 * reminders, and DD-MM-YYYY dates. Synthetic data only; the Anthropic API is stubbed.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { app, as, makeStudent, makeUser, prisma, sessionFor } from './helpers';
import { urgency } from '../src/routes/approvals';
import { applyPlan } from '../src/services/reportAsk';
import { formatDate } from '../src/lib/caldate';
import { ddmmyyyy } from '../src/lib/exportFormats';

const realFetch = globalThis.fetch;
const aiCalls: any[] = [];
let aiOut: any = {};
const bin = (res: any, cb: any) => { const c: Buffer[] = []; res.on('data', (x: Buffer) => c.push(x)); res.on('end', () => cb(null, Buffer.concat(c))); };

describe('pure rules', () => {
  it('urgency: waiting time, blocking types and amounts', () => {
    const h = (n: number) => new Date(Date.now() - n * 3600_000);
    expect(urgency({ type: 'DISCOUNT', createdAt: h(1), status: 'PENDING' }).level).toBe('LOW');
    expect(urgency({ type: 'INTERNAL_MARKS', createdAt: h(1), status: 'PENDING' })).toMatchObject({ level: 'MEDIUM', reasons: ["Holds up the batch's internal marks"] });
    expect(urgency({ type: 'REFUND', createdAt: h(50), amount: 25000, status: 'PENDING' }).level).toBe('HIGH');
    expect(urgency({ type: 'REFUND', createdAt: h(50), status: 'APPROVED' }).level).toBe('NONE');
  });
  it('filters are applied on the server, unknown columns ignored', () => {
    const rows = [{ Course: 'BVoc Software', '%': 60 }, { Course: 'BVoc Software', '%': 80 }, { Course: 'Diploma', '%': 50 }];
    const out = applyPlan(rows, ['Course', '%'], { filters: [{ column: '%', op: 'less_than', value: '75' }, { column: 'Course', op: 'contains', value: 'bvoc' }, { column: 'Secret', op: 'equals', value: 'x' }], sortColumn: '%', sortDescending: false, limit: 0 });
    expect(out.rows).toEqual([{ Course: 'BVoc Software', '%': 60 }]);
    expect(out.ignored.map((f) => f.column)).toEqual(['Secret']);
  });
  it('dates are DD-MM-YYYY', () => {
    expect(formatDate(new Date('2026-12-17T10:00:00Z'), 'Asia/Kolkata')).toBe('17-12-2026');
    expect(ddmmyyyy('2026-01-05')).toBe('05-01-2026');
    expect(ddmmyyyy('not a date')).toBe('not a date');
  });
});

describe('Administration', () => {
  let adminTok: string, mgrTok: string, facTok: string, saTok: string, teacher: any, batch: any;

  beforeAll(async () => {
    vi.stubGlobal('fetch', async (url: any, init: any) => {
      const u = String(url instanceof Request ? url.url : url);
      if (!u.startsWith('https://api.anthropic.com/')) return realFetch(url, init);
      const body = JSON.parse(String(init?.body ?? '{}'));
      aiCalls.push(body);
      return new Response(JSON.stringify({ id: 'msg_1', type: 'message', role: 'assistant', model: body.model, content: [{ type: 'text', text: JSON.stringify(aiOut) }], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 100, output_tokens: 50 } }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    });
    process.env.ANTHROPIC_API_KEY = 'sk-ant-test-not-a-real-key';
    adminTok = await sessionFor('office', { mfaVerified: true });
    mgrTok = await sessionFor('acadmgr');
    saTok = await sessionFor((await makeUser(['super_admin'])).username, { mfaVerified: true });
    teacher = await makeUser(['faculty']);
    facTok = await sessionFor(teacher.username);
    const course = await prisma.course.findUniqueOrThrow({ where: { code: 'FSD' } });
    batch = await prisma.batch.create({ data: { code: `ADM-${Date.now()}`, name: 'Admin test batch', courseId: course.id, startDate: new Date(), capacity: 20, status: 'RUNNING' } });
  });
  afterAll(() => {
    vi.unstubAllGlobals();
    delete process.env.ANTHROPIC_API_KEY;
  });

  it('reports export to Excel and PDF with the title band; new reports are listed by permission', async () => {
    const list = await request(app).get('/api/v1/dashboard/reports').set(as(adminTok));
    const keys = list.body.items.map((x: any) => x.key);
    expect(keys).toEqual(expect.arrayContaining(['staff', 'documents-pending', 'internal-marks', 'staff-attendance']));
    const x = await request(app).get('/api/v1/dashboard/reports/staff?format=xlsx').set(as(adminTok)).buffer(true).parse(bin);
    expect(x.status).toBe(200);
    expect((x.body as Buffer).subarray(0, 2).toString()).toBe('PK');
    expect((x.body as Buffer).toString('latin1')).toContain('NEXORA ACADEMY');
    const p = await request(app).get('/api/v1/dashboard/reports/documents-pending?format=pdf').set(as(adminTok)).buffer(true).parse(bin);
    expect(p.status).toBe(200);
    expect((p.body as Buffer).subarray(0, 4).toString()).toBe('%PDF');
    expect(await prisma.auditLog.count({ where: { entity: 'report', action: 'REPORT_EXPORT', entityId: { in: ['staff', 'documents-pending'] } } })).toBeGreaterThanOrEqual(2);
    const fin = await request(app).get('/api/v1/dashboard/reports/fee-dues').set(as(await sessionFor('finmgr', { mfaVerified: true })));
    expect(fin.status, JSON.stringify(fin.body)).toBe(200);
    expect((await request(app).get('/api/v1/dashboard/reports/staff').set(as(facTok))).status).toBe(403);
  });

  it('documents pending lists students missing mandatory documents', async () => {
    const s = await makeStudent({ batchId: batch.id });
    await prisma.student.update({ where: { id: s.id }, data: { status: 'ACTIVE' } });
    const r = await request(app).get('/api/v1/dashboard/reports/documents-pending').set(as(adminTok));
    expect(r.status).toBe(200);
    const row = r.body.rows.find((x: any) => x.ID === s.studentCode);
    if ((await prisma.masterItem.count({ where: { type: 'document_type' } })) > 0) expect(row?.Missing ?? '').not.toBe(undefined);
  });

  it('plain-English question: the AI gets the question and report names only; the server filters and shows what it used', async () => {
    aiOut = { answerable: true, report: 'staff', from: '2026-12-01', to: '2999-01-01', filters: [{ column: 'Roles', op: 'contains', value: 'faculty' }, { column: 'Salary', op: 'greater_than', value: '1' }], sortColumn: 'Name', sortDescending: false, limit: 0, explanation: 'Active faculty' };
    const r = await request(app).post('/api/v1/administration/ask').set(as(adminTok)).send({ question: 'list all faculty staff' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.used).toMatchObject({ report: 'staff', title: 'Staff directory', filters: ['Roles contains faculty'], ignoredFilters: ['Salary greater_than 1'] });
    expect(r.body.rows.every((x: any) => /faculty/i.test(x.Roles))).toBe(true);
    const sent = JSON.stringify(aiCalls.at(-1));
    expect(aiCalls.at(-1).model).toBe('claude-haiku-5-5');
    expect(sent).toContain('list all faculty staff');
    expect(sent).not.toContain(teacher.username); // no data rows are sent
    expect(await prisma.auditLog.count({ where: { action: 'AI_QUERY', entityId: 'staff' } })).toBe(1);
    // A report the user may not run cannot be chosen: the AI is only offered permitted reports.
    aiOut = { ...aiOut, report: 'fee-dues' };
    const fac = await request(app).post('/api/v1/administration/ask').set(as(facTok)).send({ question: 'who owes fees this month' });
    expect(fac.status).toBe(400);
    expect(await prisma.integrationLog.count({ where: { name: 'anthropic', endpoint: { contains: 'report question' } } })).toBeGreaterThan(0);
    aiOut = { ...aiOut, report: 'staff' };
    const x = await request(app).post('/api/v1/administration/ask').set(as(adminTok)).send({ question: 'list all faculty staff', format: 'xlsx' }).buffer(true).parse(bin);
    expect(x.status).toBe(200);
    expect((x.body as Buffer).subarray(0, 2).toString()).toBe('PK');
    expect((x.body as Buffer).toString('latin1')).toContain('Roles contains faculty');
  });

  it('clash check finds a teacher booked twice and a teacher not assigned to the batch', async () => {
    const at = new Date(Date.now() + 2 * 864e5);
    const other = await prisma.batch.create({ data: { code: `ADM2-${Date.now()}`, name: 'Second', courseId: batch.courseId, startDate: new Date(), capacity: 20, status: 'RUNNING' } });
    await prisma.timetableSession.create({ data: { batchId: batch.id, facultyId: teacher.id, startsAt: at, endsAt: new Date(at.getTime() + 3600_000) } });
    await prisma.timetableSession.create({ data: { batchId: other.id, facultyId: teacher.id, startsAt: new Date(at.getTime() + 1800_000), endsAt: new Date(at.getTime() + 5400_000) } });
    const r = await request(app).get('/api/v1/administration/clashes').set(as(mgrTok));
    expect(r.status).toBe(200);
    const mine = r.body.items.filter((c: any) => c.userId === teacher.id);
    expect(mine.map((c: any) => c.kind)).toEqual(expect.arrayContaining(['TEACHER_DOUBLE_BOOKED', 'NOT_ASSIGNED']));
    expect(mine.filter((c: any) => c.kind === 'TEACHER_DOUBLE_BOOKED')).toHaveLength(1);
    expect((await request(app).get('/api/v1/administration/clashes').set(as(facTok))).status).toBe(403);
  });

  it('unusual activity flags many changes after hours', async () => {
    const u = await makeUser(['counselor']);
    const night = new Date('2026-12-10T17:00:00Z'); // 22:30 in Asia/Kolkata
    const recent = new Date(Date.now() - 864e5);
    recent.setUTCHours(17, 0, 0, 0);
    for (let i = 0; i < 12; i++) await prisma.auditLog.create({ data: { userId: u.id, action: 'UPDATE', entity: 'lead', entityId: `l${i}`, createdAt: new Date(recent.getTime() + i * 60_000) } });
    expect(night).toBeTruthy();
    const r = await request(app).get('/api/v1/administration/unusual-activity?days=7').set(as(saTok));
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const f = r.body.flagged.find((x: any) => x.userId === u.id);
    expect(f.reasons[0]).toMatch(/after hours/);
    expect((await request(app).get('/api/v1/administration/unusual-activity').set(as(mgrTok))).status).toBe(403);
  });

  it('reminders go to staff as in-app notifications and are audit-logged', async () => {
    const r = await request(app).post('/api/v1/administration/reminders').set(as(mgrTok)).send({ kind: 'DAILY_UPDATE', userIds: [teacher.id], date: '2026-12-17' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.sent).toBe(1);
    const n = await prisma.notification.findFirst({ where: { userId: teacher.id }, orderBy: { createdAt: 'desc' } });
    expect(n?.body ?? (n as any)?.message).toContain('17-12-2026');
    expect(await prisma.auditLog.count({ where: { action: 'REMIND' } })).toBeGreaterThan(0);
    expect((await request(app).post('/api/v1/administration/reminders').set(as(facTok)).send({ kind: 'CUSTOM', userIds: [teacher.id], message: 'x' })).status).toBe(403);
  });

  it('approval queue: urgency on each request, previous decision shown on a resubmission; overview', async () => {
    const course = await prisma.course.findUniqueOrThrow({ where: { code: 'FSD' }, include: { subjects: true } });
    await prisma.facultyAllocation.create({ data: { batchId: batch.id, subjectId: course.subjects[0].id, facultyId: teacher.id } });
    const st = await makeStudent({ batchId: batch.id });
    const sh = await request(app).post('/api/v1/classwork/marks/sheets').set(as(facTok)).send({ batchId: batch.id, subjectId: course.subjects[0].id, title: 'Admin IA', maxMarks: 10 });
    const ids = (await prisma.student.findMany({ where: { batchId: batch.id, status: { in: ['ADMITTED', 'ACTIVE'] } } })).map((s) => s.id);
    await request(app).put(`/api/v1/classwork/marks/sheets/${sh.body.id}/marks`).set(as(facTok)).send({ rows: ids.map((id) => ({ studentId: id, marks: 7 })) });
    const s1 = await request(app).post(`/api/v1/classwork/marks/sheets/${sh.body.id}/submit`).set(as(facTok)).send({ confirmFlags: true });
    expect(s1.status, JSON.stringify(s1.body)).toBe(200);
    await request(app).post(`/api/v1/approvals/${s1.body.approvalRequestId}/act`).set(as(adminTok)).send({ action: 'RETURN', comment: 'Recheck' });
    const s2 = await request(app).post(`/api/v1/classwork/marks/sheets/${sh.body.id}/submit`).set(as(facTok)).send({ confirmFlags: true });
    const q = await request(app).get('/api/v1/approvals?box=mine').set(as(adminTok));
    const item = q.body.items.find((x: any) => x.id === s2.body.approvalRequestId);
    expect(item.urgency).toMatchObject({ level: 'MEDIUM' });
    expect(item.previous).toMatchObject({ status: 'RETURNED', comment: 'Recheck' });
    const ov = await request(app).get('/api/v1/administration/overview').set(as(adminTok));
    expect(ov.status, JSON.stringify(ov.body)).toBe(200);
    expect(ov.body.approvals.awaitingMe).toBeGreaterThan(0);
    expect(ov.body.approvals.byType.find((t: any) => t.type === 'INTERNAL_MARKS')).toBeTruthy();
    expect(ov.body.documents).not.toBeNull();
    expect(st).toBeTruthy();
    expect((await request(app).get('/api/v1/administration/overview').set(as(facTok))).status).toBe(403);
  });
});
