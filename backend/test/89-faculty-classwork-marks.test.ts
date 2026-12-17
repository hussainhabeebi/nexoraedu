/**
 * Faculty steps 4–7: practicals, assignments/projects (AI draft, late and missing tracker), class recordings
 * (links, AI summary), class activities, student remarks (counsellor read-only, AI summary behind the privacy
 * switch), internal marks (Excel template, Draft → Submitted → Approved by Admin), teacher dashboard and the Admin
 * teaching report (Excel and PDF). Synthetic data only; the Anthropic API is stubbed.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { app, as, makeStudent, makeUser, prisma, sessionFor } from './helpers';
import { checkMarks } from '../src/routes/classwork';
import { isoDate, toCalendarDate } from '../src/lib/caldate';
import { invalidateSettings } from '../src/lib/settings';

const realFetch = globalThis.fetch;
const aiCalls: any[] = [];
let aiOut: any = {};
const today = isoDate(toCalendarDate(new Date(), 'Asia/Kolkata'));

describe('checkMarks (pure)', () => {
  it('lists missing entries, outliers and zeros', () => {
    const rows = [50, 52, 48, 51, 49, 50, 5].map((m, i) => ({ studentId: `s${i}`, name: `S${i}`, code: `C${i}`, marks: m, absent: false }));
    rows.push({ studentId: 'sx', name: 'SX', code: 'CX', marks: null as any, absent: false }, { studentId: 'sa', name: 'SA', code: 'CA', marks: null as any, absent: true }, { studentId: 'sz', name: 'SZ', code: 'CZ', marks: 0, absent: false });
    const c = checkMarks(rows, 60);
    expect(c.missing.map((m) => m.studentId)).toEqual(['sx']);
    expect(c.absent).toBe(1);
    expect(c.outliers.map((o) => o.studentId).sort()).toEqual(['s6', 'sz']);
  });
});

describe('Faculty classwork, remarks, marks, dashboard and reports', () => {
  let course: any, subject: any, batch: any, other: any, teacher: any, otherTeacher: any, counselor: any, students: any[] = [];
  let tok: string, otherTok: string, mgrTok: string, adminTok: string, counselTok: string, saTok: string;

  beforeAll(async () => {
    vi.stubGlobal('fetch', async (url: any, init: any) => {
      const u = String(url instanceof Request ? url.url : url);
      if (!u.startsWith('https://api.anthropic.com/')) return realFetch(url, init);
      const body = JSON.parse(String(init?.body ?? '{}'));
      aiCalls.push(body);
      return new Response(JSON.stringify({ id: 'msg_1', type: 'message', role: 'assistant', model: body.model, content: [{ type: 'text', text: JSON.stringify(aiOut) }], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 100, output_tokens: 50 } }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    });
    process.env.ANTHROPIC_API_KEY = 'sk-ant-test-not-a-real-key';
    course = await prisma.course.findUniqueOrThrow({ where: { code: 'FSD' }, include: { subjects: true } });
    subject = course.subjects[0];
    batch = await prisma.batch.create({ data: { code: `CW-${Date.now()}`, name: 'Classwork batch', courseId: course.id, startDate: new Date(Date.now() - 30 * 864e5), capacity: 30, status: 'RUNNING' } });
    other = await prisma.batch.create({ data: { code: `CWX-${Date.now()}`, name: 'Other batch', courseId: course.id, startDate: new Date(), capacity: 30, status: 'RUNNING' } });
    teacher = await makeUser(['faculty']);
    otherTeacher = await makeUser(['faculty']);
    await prisma.facultyAllocation.create({ data: { batchId: batch.id, subjectId: subject.id, facultyId: teacher.id } });
    await prisma.facultyAllocation.create({ data: { batchId: other.id, subjectId: subject.id, facultyId: otherTeacher.id } });
    counselor = await makeUser(['counselor']);
    for (let i = 0; i < 6; i++) students.push(await makeStudent({ batchId: batch.id, ownerId: i === 0 ? counselor.id : undefined }));
    tok = await sessionFor(teacher.username);
    otherTok = await sessionFor(otherTeacher.username);
    mgrTok = await sessionFor('acadmgr');
    adminTok = await sessionFor('office', { mfaVerified: true });
    counselTok = await sessionFor(counselor.username);
    saTok = await sessionFor((await makeUser(['super_admin'])).username, { mfaVerified: true });
  });
  afterAll(() => {
    vi.unstubAllGlobals();
    delete process.env.ANTHROPIC_API_KEY;
  });

  it('practicals: AI suggestion (syllabus only), create, record results; other teachers refused', async () => {
    aiOut = { aim: 'Build a REST API', instructions: 'Step 1\nStep 2', vivaQuestions: 'Q1\nQ2' };
    const sug = await request(app).post('/api/v1/classwork/practicals/suggest').set(as(tok)).send({ batchId: batch.id, subjectId: subject.id, topic: 'Express routing', durationMin: 120 });
    expect(sug.status, JSON.stringify(sug.body)).toBe(200);
    expect(sug.body).toMatchObject({ aim: 'Build a REST API', aiDrafted: true });
    expect(aiCalls.at(-1).model).toBe('claude-haiku-5-5');
    expect(JSON.stringify(aiCalls.at(-1).messages)).not.toContain(batch.code);
    const p = await request(app).post('/api/v1/classwork/practicals').set(as(tok)).send({ batchId: batch.id, subjectId: subject.id, title: 'Express lab', instructions: sug.body.instructions, vivaQuestions: sug.body.vivaQuestions, maxMarks: 20, aiDrafted: true, scheduledOn: today });
    expect(p.status, JSON.stringify(p.body)).toBe(201);
    expect((await request(app).post('/api/v1/classwork/practicals').set(as(otherTok)).send({ batchId: batch.id, title: 'Not my lab', instructions: 'Not mine' })).status).toBe(404);
    const recs = await request(app).get(`/api/v1/classwork/practicals/${p.body.id}/records`).set(as(tok));
    expect(recs.body.rows).toHaveLength(6);
    expect((await request(app).put(`/api/v1/classwork/practicals/${p.body.id}/records`).set(as(tok)).send({ records: [{ studentId: students[0].id, status: 'DONE', marks: 25 }] })).status).toBe(400);
    const ok = await request(app).put(`/api/v1/classwork/practicals/${p.body.id}/records`).set(as(tok)).send({ records: [{ studentId: students[0].id, status: 'DONE', marks: 18 }, { studentId: students[1].id, status: 'ABSENT' }] });
    expect(ok.status).toBe(200);
    expect((await request(app).delete(`/api/v1/classwork/practicals/${p.body.id}`).set(as(tok))).status).toBe(400);
    const list = await request(app).get(`/api/v1/classwork/practicals?batchId=${batch.id}`).set(as(tok));
    expect(list.body.items[0]).toMatchObject({ done: 1, absent: 1, aiDrafted: true });
  });

  it('assignments and projects: AI brief and rubric, late and missing tracker', async () => {
    aiOut = { brief: 'Build a portfolio', rubric: 'Design 10\nCode 10' };
    const dr = await request(app).post('/api/v1/classwork/assignments/draft').set(as(tok)).send({ batchId: batch.id, subjectId: subject.id, topic: 'Portfolio site', kind: 'PROJECT', maxMarks: 20 });
    expect(dr.status, JSON.stringify(dr.body)).toBe(200);
    const a = await request(app).post('/api/v1/academics/assignments').set(as(tok)).send({ batchId: batch.id, subjectId: subject.id, title: 'Portfolio project', description: dr.body.brief, rubric: dr.body.rubric, kind: 'PROJECT', aiDrafted: true, dueAt: new Date(Date.now() - 864e5).toISOString(), maxMarks: 20 });
    expect(a.status, JSON.stringify(a.body)).toBe(201);
    expect(a.body).toMatchObject({ kind: 'PROJECT', aiDrafted: true });
    await prisma.submission.create({ data: { assignmentId: a.body.id, studentId: students[0].id, content: 'done', submittedAt: new Date(Date.now() - 2 * 864e5) } });
    await prisma.submission.create({ data: { assignmentId: a.body.id, studentId: students[1].id, content: 'late', late: true } });
    const t = await request(app).get(`/api/v1/classwork/assignments/${a.body.id}/tracker`).set(as(tok));
    expect(t.body.summary).toMatchObject({ students: 6, onTime: 1, late: 1, missing: 4 });
    const flags = await request(app).get('/api/v1/classwork/assignments/flags').set(as(tok));
    expect(flags.body.items.find((x: any) => x.id === a.body.id)).toMatchObject({ missing: 4, late: 1 });
    expect((await request(app).get(`/api/v1/classwork/assignments/${a.body.id}/tracker`).set(as(otherTok))).status).toBe(404);
  });

  it('recordings (https links only) with AI summary and tags; activities with suggestions', async () => {
    aiOut = { summary: 'Covers flexbox basics.', tags: ['CSS', 'Flexbox'] };
    const s = await request(app).post('/api/v1/classwork/recordings/summarize').set(as(tok)).send({ batchId: batch.id, subjectId: subject.id, title: 'Flexbox class', description: 'Layouts' });
    expect(s.body).toMatchObject({ summary: 'Covers flexbox basics.', tags: ['css', 'flexbox'] });
    expect((await request(app).post('/api/v1/classwork/recordings').set(as(tok)).send({ batchId: batch.id, title: 'Bad', url: 'http://insecure.example/x', recordedOn: today })).status).toBe(422);
    const rec = await request(app).post('/api/v1/classwork/recordings').set(as(tok)).send({ batchId: batch.id, subjectId: subject.id, title: 'Flexbox class', url: 'https://drive.example.com/rec1', recordedOn: today, summary: s.body.summary, tags: s.body.tags, aiSummarized: true });
    expect(rec.status, JSON.stringify(rec.body)).toBe(201);
    const found = await request(app).get(`/api/v1/classwork/recordings?batchId=${batch.id}&q=flexbox`).set(as(tok));
    expect(found.body.items[0].tags).toEqual(['css', 'flexbox']);
    aiOut = { activities: [{ type: 'QUIZ', title: 'Quick quiz', description: 'Five questions' }] };
    const sug = await request(app).post('/api/v1/classwork/activities/suggest').set(as(tok)).send({ batchId: batch.id, subjectId: subject.id, topic: 'Flexbox' });
    expect(sug.body.activities[0].type).toBe('QUIZ');
    const act = await request(app).post('/api/v1/classwork/activities').set(as(tok)).send({ batchId: batch.id, subjectId: subject.id, date: today, type: 'QUIZ', title: 'Quick quiz', aiSuggested: true });
    expect(act.status).toBe(201);
    expect((await request(app).post('/api/v1/classwork/activities').set(as(tok)).send({ batchId: batch.id, date: '2999-01-01', type: 'QUIZ', title: 'Future' })).status).toBe(400);
    expect((await request(app).delete(`/api/v1/classwork/activities/${act.body.id}`).set(as(otherTok))).status).toBe(404);
  });

  it('remarks: teacher writes, counsellor reads own students only, nobody edits; AI summary needs the privacy switch', async () => {
    for (const text of ['Good progress in CSS', 'Missed two labs', 'Helped classmates']) {
      expect((await request(app).post('/api/v1/classwork/remarks').set(as(tok)).send({ studentId: students[0].id, category: 'ACADEMIC', text })).status).toBe(201);
    }
    expect((await request(app).post('/api/v1/classwork/remarks').set(as(otherTok)).send({ studentId: students[0].id, category: 'GENERAL', text: 'Not my student' })).status).toBe(404);
    expect((await request(app).post('/api/v1/classwork/remarks').set(as(counselTok)).send({ studentId: students[0].id, category: 'GENERAL', text: 'Counsellor cannot write' })).status).toBe(403);
    const read = await request(app).get(`/api/v1/classwork/remarks?studentId=${students[0].id}`).set(as(counselTok));
    expect(read.status).toBe(200);
    expect(read.body).toMatchObject({ canWrite: false, aiSummary: false });
    expect(read.body.items).toHaveLength(3);
    expect((await request(app).get(`/api/v1/classwork/remarks?studentId=${students[2].id}`).set(as(counselTok))).status).toBe(404);
    await expect(prisma.studentRemark.update({ where: { id: read.body.items[0].id }, data: { text: 'edited' } })).rejects.toThrow();
    expect((await request(app).post('/api/v1/classwork/remarks/summary').set(as(counselTok)).send({ studentId: students[0].id })).status).toBe(400);
    // Only a Super Administrator can record the privacy review.
    const settingsAdmin = await makeUser(['super_admin']);
    expect(settingsAdmin).toBeTruthy();
    const on = await request(app).put('/api/v1/admin/settings/academics').set(as(saTok)).send({ aiStudentDataEnabled: true });
    expect(on.status, JSON.stringify(on.body)).toBe(200);
    invalidateSettings();
    aiOut = { summary: 'Making progress; missed labs.', strengths: 'CSS', concerns: 'Lab attendance' };
    const sum = await request(app).post('/api/v1/classwork/remarks/summary').set(as(counselTok)).send({ studentId: students[0].id });
    expect(sum.status, JSON.stringify(sum.body)).toBe(200);
    const sent = JSON.stringify(aiCalls.at(-1).messages);
    expect(sent).toContain('Missed two labs');
    expect(sent).not.toContain(students[0].fullName);
    expect(sent).not.toContain(students[0].studentCode);
    await request(app).put('/api/v1/admin/settings/academics').set(as(saTok)).send({ aiStudentDataEnabled: false });
    invalidateSettings();
  });

  it('internal marks: template, upload with errors, flags, submit, Admin approval, final', async () => {
    const sh = await request(app).post('/api/v1/classwork/marks/sheets').set(as(tok)).send({ batchId: batch.id, subjectId: subject.id, title: 'Internal 1', maxMarks: 50 });
    expect(sh.status, JSON.stringify(sh.body)).toBe(201);
    const id = sh.body.id;
    const tpl = await request(app).get(`/api/v1/classwork/marks/sheets/${id}/template.xlsx`).set(as(tok)).buffer(true).parse((res, cb) => { const c: Buffer[] = []; res.on('data', (d) => c.push(d)); res.on('end', () => cb(null, Buffer.concat(c))); });
    expect(tpl.status).toBe(200);
    expect(tpl.headers['content-type']).toContain('spreadsheetml');
    expect((tpl.body as Buffer).subarray(0, 2).toString()).toBe('PK');
    expect((tpl.body as Buffer).toString('latin1')).toContain(students[0].studentCode);
    const bad = await request(app).put(`/api/v1/classwork/marks/sheets/${id}/marks`).set(as(tok)).send({ source: 'UPLOAD', rows: [{ studentCode: students[0].studentCode, marks: 60 }, { studentCode: 'NOPE-1', marks: 10 }] });
    expect(bad.status).toBe(400);
    expect(bad.body.error.details.errors).toHaveLength(2);
    const marks = [40, 42, 38, 41, 39];
    const up = await request(app).put(`/api/v1/classwork/marks/sheets/${id}/marks`).set(as(tok)).send({ source: 'UPLOAD', rows: students.slice(0, 5).map((s, i) => ({ studentCode: s.studentCode, marks: marks[i] })) });
    expect(up.status, JSON.stringify(up.body)).toBe(200);
    expect(up.body.check.missing).toHaveLength(1);
    expect((await request(app).post(`/api/v1/classwork/marks/sheets/${id}/submit`).set(as(tok)).send({})).status).toBe(400);
    await request(app).put(`/api/v1/classwork/marks/sheets/${id}/marks`).set(as(tok)).send({ rows: [{ studentId: students[5].id, marks: 0 }] });
    const flagged = await request(app).post(`/api/v1/classwork/marks/sheets/${id}/submit`).set(as(tok)).send({});
    expect(flagged.status).toBe(400);
    expect(flagged.body.error.details.needsConfirmation).toBe(true);
    const sub = await request(app).post(`/api/v1/classwork/marks/sheets/${id}/submit`).set(as(tok)).send({ confirmFlags: true });
    expect(sub.status, JSON.stringify(sub.body)).toBe(200);
    expect(sub.body.status).toBe('SUBMITTED');
    expect((await request(app).put(`/api/v1/classwork/marks/sheets/${id}/marks`).set(as(tok)).send({ rows: [{ studentId: students[5].id, marks: 30 }] })).status).toBe(400);
    // The Academic Manager cannot approve; Admin returns it once, then approves.
    expect((await request(app).post(`/api/v1/approvals/${sub.body.approvalRequestId}/act`).set(as(mgrTok)).send({ action: 'APPROVE' })).status).toBe(403);
    const ret = await request(app).post(`/api/v1/approvals/${sub.body.approvalRequestId}/act`).set(as(adminTok)).send({ action: 'RETURN', comment: 'Check the zero for the last student' });
    expect(ret.status, JSON.stringify(ret.body)).toBe(200);
    let view = await request(app).get(`/api/v1/classwork/marks/sheets/${id}`).set(as(tok));
    expect(view.body.sheet).toMatchObject({ status: 'DRAFT', returnedNote: 'Check the zero for the last student' });
    await request(app).put(`/api/v1/classwork/marks/sheets/${id}/marks`).set(as(tok)).send({ rows: [{ studentId: students[5].id, absent: true }] });
    const sub2 = await request(app).post(`/api/v1/classwork/marks/sheets/${id}/submit`).set(as(tok)).send({});
    expect(sub2.status, JSON.stringify(sub2.body)).toBe(200);
    const ap = await prisma.approvalRequest.findUniqueOrThrow({ where: { id: sub2.body.approvalRequestId } });
    expect((ap.payload as any).changedSinceLastSubmission).toEqual([expect.objectContaining({ before: 0, after: 'AB' })]);
    const ok = await request(app).post(`/api/v1/approvals/${sub2.body.approvalRequestId}/act`).set(as(adminTok)).send({ action: 'APPROVE' });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    view = await request(app).get(`/api/v1/classwork/marks/sheets/${id}`).set(as(tok));
    expect(view.body.sheet).toMatchObject({ status: 'APPROVED', approvedBy: expect.any(String) });
    expect(view.body.canEdit).toBe(false);
    await expect(prisma.internalMark.updateMany({ where: { sheetId: id }, data: { marks: 1 } })).rejects.toThrow();
    expect((await request(app).delete(`/api/v1/classwork/marks/sheets/${id}`).set(as(tok))).status).toBe(400);
    expect((await request(app).get(`/api/v1/classwork/marks/sheets/${id}`).set(as(otherTok))).status).toBe(404);
  });

  it('teacher dashboard: classes today, pending attendance, daily update, assignments and marks', async () => {
    const startsAt = new Date(Date.now() - 2 * 3600_000);
    await prisma.timetableSession.create({ data: { batchId: batch.id, subjectId: subject.id, facultyId: teacher.id, startsAt, endsAt: new Date(startsAt.getTime() + 3600_000) } });
    const d = await request(app).get('/api/v1/classwork/dashboard').set(as(tok));
    expect(d.status, JSON.stringify(d.body)).toBe(200);
    expect(d.body.pendingAttendance.length).toBeGreaterThan(0);
    expect(d.body.assignments.overdue[0]).toMatchObject({ title: 'Portfolio project', missing: 4 });
    expect(d.body.marks).toMatchObject({ approved: 1 });
    expect(d.body.dailyUpdate.today.sent).toBe(false);
  });

  it('Admin teaching report: per teacher, Excel and PDF exports audited; teachers refused', async () => {
    expect((await request(app).get('/api/v1/classwork/reports/teaching').set(as(tok))).status).toBe(403);
    const r = await request(app).get(`/api/v1/classwork/reports/teaching?from=${today.slice(0, 8)}01&to=${today}`).set(as(adminTok));
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.rows.find((x: any) => x.teacherId === teacher.id)).toMatchObject({ practicals: 1, assignments: 1, recordings: 1, activities: 1, remarks: 3, marksApproved: 1 });
    const bin = (res: any, cb: any) => { const c: Buffer[] = []; res.on('data', (x: Buffer) => c.push(x)); res.on('end', () => cb(null, Buffer.concat(c))); };
    const x = await request(app).get('/api/v1/classwork/reports/teaching?format=xlsx').set(as(adminTok)).buffer(true).parse(bin);
    expect(x.status).toBe(200);
    expect((x.body as Buffer).subarray(0, 2).toString()).toBe('PK');
    const p = await request(app).get('/api/v1/classwork/reports/teaching?format=pdf').set(as(adminTok)).buffer(true).parse(bin);
    expect(p.status).toBe(200);
    expect((p.body as Buffer).subarray(0, 4).toString()).toBe('%PDF');
    expect(await prisma.auditLog.count({ where: { entity: 'teaching_report', action: 'EXPORT' } })).toBe(2);
  });
});
