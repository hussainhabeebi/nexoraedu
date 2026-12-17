/**
 * Faculty step 3: lesson plans (with an AI draft that sends syllabus information only) and daily work updates
 * (pre-filled from the day's classes, editable today and yesterday, overview with missing teachers).
 * Synthetic data only; the Anthropic API is stubbed.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { app, as, makeStudent, makeUser, prisma, sessionFor } from './helpers';
import { isoDate, parseIsoDate, toCalendarDate, zonedTimeToUtc } from '../src/lib/caldate';

const TZ = 'Asia/Kolkata';
const today = isoDate(toCalendarDate(new Date(), TZ));
const dayStart = zonedTimeToUtc(parseIsoDate(today)!, TZ);
const shift = (iso: string, days: number) => isoDate(toCalendarDate(new Date(zonedTimeToUtc(parseIsoDate(iso)!, TZ).getTime() + days * 864e5 + 12 * 3600_000), TZ));

const realFetch = globalThis.fetch;
const aiCalls: any[] = [];

describe('lesson plans and daily updates', () => {
  let batch: any, other: any, subject: any, otherSubject: any, teacher: any, idle: any, tok: string, idleTok: string, mgrTok: string, session: any;

  beforeAll(async () => {
    vi.stubGlobal('fetch', async (url: any, init: any) => {
      const u = String(url instanceof Request ? url.url : url);
      if (!u.startsWith('https://api.anthropic.com/')) return realFetch(url, init);
      const body = JSON.parse(String(init?.body ?? '{}'));
      aiCalls.push(body);
      const out = { objectives: 'Explain flexbox\nBuild a layout', plan: '10 min recap\n30 min demo\n20 min practice', resources: 'Laptop, projector', homework: 'Build a navbar' };
      return new Response(JSON.stringify({ id: 'msg_1', type: 'message', role: 'assistant', model: body.model, content: [{ type: 'text', text: JSON.stringify(out) }], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 200, output_tokens: 80 } }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    });
    const course = await prisma.course.findUniqueOrThrow({ where: { code: 'FSD' }, include: { subjects: { include: { modules: true } } } });
    subject = course.subjects[0];
    const otherCourse = await prisma.course.findFirstOrThrow({ where: { code: { not: 'FSD' } }, include: { subjects: true } });
    otherSubject = otherCourse.subjects[0];
    batch = await prisma.batch.create({ data: { code: `LP-${Date.now()}`, name: 'Lesson plan batch', courseId: course.id, startDate: new Date(Date.now() - 30 * 864e5), capacity: 30, status: 'RUNNING' } });
    other = await prisma.batch.create({ data: { code: `LPX-${Date.now()}`, name: 'Not my batch', courseId: course.id, startDate: new Date(), capacity: 30, status: 'RUNNING' } });
    teacher = await makeUser(['faculty']);
    idle = await makeUser(['faculty']);
    await prisma.facultyAllocation.create({ data: { batchId: batch.id, subjectId: subject.id, facultyId: teacher.id } });
    await prisma.facultyAllocation.create({ data: { batchId: batch.id, subjectId: subject.id, facultyId: idle.id } });
    // Both teachers had a class today that has started; only `teacher` will send an update.
    const startsAt = new Date(dayStart.getTime() + 60_000);
    session = await prisma.timetableSession.create({ data: { batchId: batch.id, subjectId: subject.id, facultyId: teacher.id, startsAt, endsAt: new Date(startsAt.getTime() + 3600_000) } });
    await prisma.timetableSession.create({ data: { batchId: batch.id, subjectId: subject.id, facultyId: idle.id, startsAt, endsAt: new Date(startsAt.getTime() + 3600_000) } });
    const marker = await prisma.user.findUniqueOrThrow({ where: { username: 'acadmgr' } });
    for (const present of [true, true, false]) {
      const s = await makeStudent({ batchId: batch.id });
      await prisma.attendance.create({ data: { sessionId: session.id, studentId: s.id, status: present ? 'PRESENT' : 'ABSENT', markedById: marker.id } });
    }
    tok = await sessionFor(teacher.username);
    idleTok = await sessionFor(idle.username);
    mgrTok = await sessionFor('acadmgr');
  });
  afterAll(() => {
    vi.unstubAllGlobals();
    delete process.env.ANTHROPIC_API_KEY;
  });

  let planId: string;

  it('options list only my batches, with subjects and modules', async () => {
    const r = await request(app).get('/api/v1/teaching/options').set(as(tok));
    expect(r.status).toBe(200);
    const ids = r.body.batches.map((b: any) => b.id);
    expect(ids).toContain(batch.id);
    expect(ids).not.toContain(other.id);
    expect(r.body.batches.find((b: any) => b.id === batch.id).subjects.map((s: any) => s.id)).toContain(subject.id);
  });

  it('teacher creates a plan for their batch; other batches and other courses are refused', async () => {
    const base = { batchId: batch.id, subjectId: subject.id, topic: 'CSS flexbox', plannedDate: today, durationMin: 60, plan: 'Recap, demo, practice' };
    const r = await request(app).post('/api/v1/teaching/lesson-plans').set(as(tok)).send(base);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body).toMatchObject({ teacherId: teacher.id, status: 'PLANNED', aiDrafted: false });
    planId = r.body.id;
    expect((await request(app).post('/api/v1/teaching/lesson-plans').set(as(tok)).send({ ...base, batchId: other.id })).status).toBe(404);
    expect((await request(app).post('/api/v1/teaching/lesson-plans').set(as(tok)).send({ ...base, subjectId: otherSubject.id })).status).toBe(400);
    expect(await prisma.auditLog.count({ where: { entity: 'lesson_plan', entityId: planId, action: 'CREATE' } })).toBe(1);
  });

  it('only the author or the Academic Manager can change a plan', async () => {
    expect((await request(app).patch(`/api/v1/teaching/lesson-plans/${planId}`).set(as(idleTok)).send({ topic: 'Hijack' })).status).toBe(403);
    const r = await request(app).patch(`/api/v1/teaching/lesson-plans/${planId}`).set(as(mgrTok)).send({ objectives: 'Understand flexbox' });
    expect(r.status).toBe(200);
    expect(r.body.objectives).toBe('Understand flexbox');
  });

  it('AI draft: refused without the key; with it, sends only syllabus information to Haiku and saves nothing', async () => {
    delete process.env.ANTHROPIC_API_KEY;
    const body = { batchId: batch.id, subjectId: subject.id, topic: 'CSS grid', durationMin: 90 };
    const off = await request(app).post('/api/v1/teaching/lesson-plans/draft').set(as(tok)).send(body);
    expect(off.status).toBe(400);
    process.env.ANTHROPIC_API_KEY = 'sk-ant-test-not-a-real-key';
    const before = await prisma.lessonPlan.count();
    const r = await request(app).post('/api/v1/teaching/lesson-plans/draft').set(as(tok)).send(body);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ plan: expect.stringContaining('demo'), aiDrafted: true });
    expect(await prisma.lessonPlan.count()).toBe(before);
    const call = aiCalls.at(-1);
    expect(call.model).toBe('claude-haiku-5-5');
    const sent = JSON.stringify(call.messages);
    expect(sent).toContain('CSS grid');
    expect(sent).toContain('90 minutes');
    expect(sent).not.toContain(teacher.username);
    expect(sent).not.toContain(batch.code);
    expect(await prisma.auditLog.count({ where: { entity: 'lesson_plan', action: 'AI_DRAFT', userId: teacher.id } })).toBe(1);
    const log = await prisma.integrationLog.findFirst({ where: { name: 'anthropic', endpoint: { contains: 'lesson plan' } }, orderBy: { createdAt: 'desc' } });
    expect(log).toMatchObject({ status: 200 });
    expect(JSON.stringify(log)).not.toContain('sk-ant');
  });

  it('daily update is pre-filled from today\'s class with attendance and the planned lesson', async () => {
    const r = await request(app).get(`/api/v1/teaching/daily-updates/prefill?date=${today}`).set(as(tok));
    expect(r.status).toBe(200);
    expect(r.body.editable).toBe(true);
    expect(r.body.items).toHaveLength(1);
    expect(r.body.items[0]).toMatchObject({ sessionId: session.id, batchId: batch.id, present: 2, total: 3, lessonPlanId: planId, workDone: 'Covered: CSS flexbox' });
  });

  it('submitting marks the linked plan as taught; it can be changed today, not for older days', async () => {
    const item = { batchId: batch.id, subjectId: subject.id, sessionId: session.id, lessonPlanId: planId, workDone: 'Covered flexbox; students built a card layout', present: 2, total: 3 };
    const r = await request(app).put(`/api/v1/teaching/daily-updates/${today}`).set(as(tok)).send({ items: [item] });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(await prisma.lessonPlan.findUniqueOrThrow({ where: { id: planId } })).toMatchObject({ status: 'TAUGHT', taughtOn: today });
    const again = await request(app).put(`/api/v1/teaching/daily-updates/${today}`).set(as(tok)).send({ summary: 'Good class', items: [{ ...item, workDone: 'Covered flexbox and gap' }] });
    expect(again.status).toBe(200);
    expect(again.body.items).toHaveLength(1);
    expect(await prisma.dailyUpdate.count({ where: { teacherId: teacher.id, date: today } })).toBe(1);
    expect((await request(app).put(`/api/v1/teaching/daily-updates/${shift(today, -3)}`).set(as(tok)).send({ items: [item] })).status).toBe(400);
    expect((await request(app).put(`/api/v1/teaching/daily-updates/${today}`).set(as(tok)).send({ items: [{ ...item, batchId: other.id, sessionId: null, lessonPlanId: null }] })).status).toBe(404);
    // A taught plan is kept as a record.
    expect((await request(app).delete(`/api/v1/teaching/lesson-plans/${planId}`).set(as(tok))).status).toBe(400);
  });

  it('daily updates are never deleted', async () => {
    const u = await prisma.dailyUpdate.findFirstOrThrow({ where: { teacherId: teacher.id } });
    await expect(prisma.dailyUpdate.delete({ where: { id: u.id } })).rejects.toThrow();
  });

  it('overview: Academic Manager sees updates and who had classes but sent none; teachers cannot', async () => {
    expect((await request(app).get(`/api/v1/teaching/daily-updates?date=${today}`).set(as(tok))).status).toBe(403);
    const r = await request(app).get(`/api/v1/teaching/daily-updates?date=${today}`).set(as(mgrTok));
    expect(r.status).toBe(200);
    const mine = r.body.updates.find((u: any) => u.teacher.id === teacher.id);
    expect(mine.items[0]).toMatchObject({ workDone: 'Covered flexbox and gap', lessonPlan: { topic: 'CSS flexbox' } });
    expect(r.body.missing.map((m: any) => m.id)).toContain(idle.id);
    expect(r.body.missing.map((m: any) => m.id)).not.toContain(teacher.id);
    const csv = await request(app).get(`/api/v1/teaching/daily-updates?date=${today}&format=csv`).set(as(mgrTok));
    expect(csv.status).toBe(200);
    expect(csv.text).toContain('Covered flexbox and gap');
    expect(csv.text).toContain('NO UPDATE');
    expect(await prisma.auditLog.count({ where: { entity: 'daily_update', action: 'EXPORT' } })).toBeGreaterThan(0);
  });

  it('teacher sees their own month; a planned plan can be deleted', async () => {
    const m = await request(app).get('/api/v1/teaching/daily-updates/mine').set(as(tok));
    expect(m.status).toBe(200);
    expect(m.body.items.map((u: any) => u.date)).toContain(today);
    const p = await request(app).post('/api/v1/teaching/lesson-plans').set(as(tok)).send({ batchId: batch.id, subjectId: subject.id, topic: 'Spare', plan: 'To be removed' });
    expect((await request(app).delete(`/api/v1/teaching/lesson-plans/${p.body.id}`).set(as(tok))).status).toBe(200);
    const list = await request(app).get(`/api/v1/teaching/lesson-plans?batchId=${batch.id}`).set(as(tok));
    expect(list.body.items.map((x: any) => x.id)).toEqual([planId]);
    expect((await request(app).get(`/api/v1/teaching/lesson-plans?batchId=${other.id}`).set(as(tok))).status).toBe(404);
  });
});
