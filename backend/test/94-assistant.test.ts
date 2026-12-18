/**
 * AI assistant phase (client document §7, §8; policy help from §5). The AI is stubbed: it only returns plans. Checks
 * that it never receives records, that answers follow the asker's permissions, that every answer is traceable and
 * logged, and the hourly limit. Synthetic data only.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { app, as, makeStudent, prisma, sessionFor } from './helpers';
import { invalidateSettings } from '../src/lib/settings';
import { redact } from '../src/services/assistant';

const realFetch = globalThis.fetch;
const aiQueue: any[] = [];
const aiCalls: any[] = [];
const plan = (p: any) => ({ intent: 'UNANSWERABLE', report: '', from: '', to: '', filters: [], sortColumn: '', sortDescending: false, limit: 0, policySlugs: [], pagePath: '', explanation: 'Synthetic explanation', ...p });

describe('assistant rules', () => {
  it('masks phone numbers, e-mail addresses and long IDs before a question leaves the server', () => {
    expect(redact('fees of anu@example.com or +91 98123 45678, ID 1234 5678 9012')).toBe('fees of [email] or [number], ID [number]');
    expect(redact('below 75% in 2026')).toBe('below 75% in 2026');
  });
});

describe('AI assistant', () => {
  let fin: string, couns: string, fac: string, hrm: string, director: string, st: any;

  beforeAll(async () => {
    vi.stubGlobal('fetch', async (url: any, init: any) => {
      const u = String(url instanceof Request ? url.url : url);
      if (!u.startsWith('https://api.anthropic.com/')) return realFetch(url, init);
      const body = JSON.parse(String(init?.body ?? '{}'));
      aiCalls.push(body);
      const out = aiQueue.shift() ?? plan({});
      return new Response(JSON.stringify({ id: 'msg_1', type: 'message', role: 'assistant', model: body.model, content: [{ type: 'text', text: JSON.stringify(out) }], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 100, output_tokens: 50 } }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    });
    [fin, couns, fac, hrm, director] = await Promise.all([sessionFor('finmgr'), sessionFor('counselor1'), sessionFor('faculty1'), sessionFor('hrmgr'), sessionFor('director')]);
    st = await makeStudent({});
    const me = await prisma.user.findUniqueOrThrow({ where: { username: 'finmgr' } });
    await prisma.educationLoan.create({ data: { studentId: st.id, bank: 'Synthetic Bank', branch: 'Calicut Main', amountRequested: 50000, documents: [], createdById: me.id } });
  });
  afterAll(() => {
    vi.unstubAllGlobals();
    delete process.env.ANTHROPIC_API_KEY;
  });

  it('is off without the AI key', async () => {
    delete process.env.ANTHROPIC_API_KEY;
    const m = await request(app).get('/api/v1/assistant/meta').set(as(fin));
    expect(m.body).toMatchObject({ enabled: false, configured: false });
    expect((await request(app).post('/api/v1/assistant/ask').set(as(fin)).send({ question: 'Loans pending for Calicut' })).status).toBe(400);
    process.env.ANTHROPIC_API_KEY = 'sk-ant-test-not-a-real-key';
    const m2 = await request(app).get('/api/v1/assistant/meta').set(as(fin));
    expect(m2.body.enabled).toBe(true);
    expect(m2.body.examples).toContain('Loans pending for Calicut');
  });

  it('report answer: the AI plans, the server runs it with the user\'s permissions; traceable, logged, exportable', async () => {
    aiQueue.push(plan({ intent: 'REPORT', report: 'loan-status', filters: [{ column: 'Branch', op: 'contains', value: 'calicut' }, { column: 'Nonexistent', op: 'equals', value: 'x' }], explanation: 'Open education loans at Calicut' }));
    const r = await request(app).post('/api/v1/assistant/ask').set(as(fin)).send({ question: 'Loans pending for Calicut', page: '/staff/finance' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ intent: 'REPORT', answerable: true });
    expect(r.body.rows.some((x: any) => x.Student === st.fullName)).toBe(true);
    expect(r.body.rows.every((x: any) => /calicut/i.test(x.Branch))).toBe(true);
    expect(r.body.used.filters).toEqual(['Branch contains calicut']);
    expect(r.body.used.ignoredFilters).toEqual(['Nonexistent equals x']);
    // The AI got names of reports and pages only: no student data.
    const sent = JSON.stringify(aiCalls.at(-1));
    expect(sent).toContain('loan-status');
    expect(sent).not.toContain(st.fullName);
    expect(sent).not.toContain(st.studentCode);
    const q = await prisma.assistantQuery.findUniqueOrThrow({ where: { id: r.body.id } });
    expect(q).toMatchObject({ intent: 'REPORT', page: '/staff/finance' });
    expect(JSON.stringify(q.plan)).not.toContain(st.fullName);
    expect(await prisma.auditLog.count({ where: { action: 'AI_ASSISTANT', entityId: q.id } })).toBe(1);
    const x = await request(app).get(`/api/v1/assistant/queries/${q.id}/export?format=xlsx`).set(as(fin));
    expect(x.status).toBe(200);
    expect((await request(app).get(`/api/v1/assistant/queries/${q.id}/export?format=xlsx`).set(as(couns))).status).toBe(404); // someone else's
    // A logged answer cannot be rewritten (database rule); feedback can be given.
    await expect(prisma.assistantQuery.update({ where: { id: q.id }, data: { question: 'changed' } })).rejects.toThrow();
    expect((await request(app).post(`/api/v1/assistant/queries/${q.id}/feedback`).set(as(fin)).send({ helpful: true })).status).toBe(200);
  });

  it('answers only from what the person may see', async () => {
    // A counsellor cannot run the loan report: the plan is refused, nothing is shown.
    aiQueue.push(plan({ intent: 'REPORT', report: 'loan-status' }));
    const r = await request(app).post('/api/v1/assistant/ask').set(as(couns)).send({ question: 'Loans pending for Calicut' });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ answerable: false });
    expect(r.body.rows).toBeUndefined();
    expect(JSON.stringify(aiCalls.at(-1))).not.toContain('loan-status'); // not even offered to the AI
    // Navigation only to pages the role can open.
    aiQueue.push(plan({ intent: 'NAVIGATE', pagePath: '/staff/hr' }));
    expect((await request(app).post('/api/v1/assistant/ask').set(as(fac)).send({ question: 'Where is payroll?' })).body.answerable).toBe(false);
    aiQueue.push(plan({ intent: 'NAVIGATE', pagePath: '/staff/my-hr', explanation: 'Open My leave & attendance and choose Apply for leave.' }));
    const nav = await request(app).post('/api/v1/assistant/ask').set(as(fac)).send({ question: 'How do I apply for leave?' });
    expect(nav.body).toMatchObject({ answerable: true, page: { path: '/staff/my-hr' } });
  });

  it('policy help: HR publishes pages; answers come from published text only and link the page', async () => {
    const list = await request(app).get('/api/v1/assistant/policies').set(as(fac));
    expect(list.body.items.find((p: any) => p.slug === 'leave')).toBeUndefined(); // templates are unpublished
    const tpl = await request(app).get('/api/v1/assistant/policies/leave').set(as(hrm));
    expect(tpl.body.body).toMatch(/^TEMPLATE/);
    expect((await request(app).put('/api/v1/assistant/policies/leave').set(as(hrm)).send({ title: 'Leave', category: 'Leave and attendance', body: tpl.body.body, published: true })).status).toBe(400);
    const pub = await request(app).put('/api/v1/assistant/policies/leave').set(as(hrm)).send({ title: 'Leave', category: 'Leave and attendance', body: 'Apply for casual leave at least two days ahead in My leave & attendance. Sick leave can be applied up to 7 days later.', published: true });
    expect(pub.status, JSON.stringify(pub.body)).toBe(200);
    expect(pub.body.version).toBe(2);
    expect((await request(app).put('/api/v1/assistant/policies/leave').set(as(fac)).send({})).status).toBe(403);
    aiQueue.push(plan({ intent: 'POLICY', policySlugs: ['leave', 'not-a-page'] }), { answered: true, answer: 'Apply at least two days ahead.', sources: ['leave'] });
    const a = await request(app).post('/api/v1/assistant/ask').set(as(fac)).send({ question: 'How early must I apply for casual leave?' });
    expect(a.status, JSON.stringify(a.body)).toBe(200);
    expect(a.body).toMatchObject({ intent: 'POLICY', answerable: true, answer: 'Apply at least two days ahead.', sources: [{ slug: 'leave', title: 'Leave' }] });
    expect(JSON.stringify(aiCalls.at(-1))).toContain('two days ahead'); // the policy text, nothing else
    expect((await request(app).get('/api/v1/assistant/policies/leave').set(as(fac))).status).toBe(200);
    expect((await request(app).get('/api/v1/assistant/policies/code-of-conduct').set(as(fac))).status).toBe(404);
  });

  it('hourly limit per person; history and usage', async () => {
    await prisma.setting.upsert({ where: { key: 'assistant' }, create: { key: 'assistant', value: { enabled: true, hourlyLimitPerUser: 1, dailyLimit: 1000 } }, update: { value: { enabled: true, hourlyLimitPerUser: 1, dailyLimit: 1000 } } });
    invalidateSettings();
    const lim = await request(app).post('/api/v1/assistant/ask').set(as(fin)).send({ question: 'Fee dues older than 30 days' });
    expect(lim.status).toBe(429);
    await prisma.setting.delete({ where: { key: 'assistant' } });
    invalidateSettings();
    const h = await request(app).get('/api/v1/assistant/history').set(as(fin));
    expect(h.body.items[0].question).toBe('Loans pending for Calicut');
    const u = await request(app).get('/api/v1/assistant/usage').set(as(director));
    expect(u.status).toBe(200);
    expect(u.body.total).toBeGreaterThanOrEqual(4);
    expect(u.body.unanswered.length).toBeGreaterThanOrEqual(1);
    expect(u.body.helpful).toBeGreaterThanOrEqual(1);
    expect((await request(app).get('/api/v1/assistant/usage').set(as(fac))).status).toBe(403);
    expect((await request(app).get('/api/v1/assistant/meta').set(as(await sessionFor('counselor2')))).status).toBe(200);
  });
});
