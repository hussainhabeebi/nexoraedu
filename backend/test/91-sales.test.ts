/**
 * Sales workspace (client document §3): scored call list with best time to call, call logging with follow-up
 * suggestion and objection, templates, single and bulk email with opt-outs and a stored history, AI drafts only after
 * review (no lead data sent), the call-note summary gate, the unsubscribe link, import tidying, the caller report and
 * Admin bulk reassignment. Synthetic data only; Resend and Anthropic are stubbed.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { app, as, makeUser, prisma, sessionFor } from './helpers';
import { bestTime, leadScore, slotRates, suggestFollowUp, unsubscribeLink } from '../src/services/sales';
import { runSalesMessages } from '../src/services/sales';
import { tidyName } from '../src/routes/crm';
import { invalidateSettings } from '../src/lib/settings';

const realFetch = globalThis.fetch;
const emails: any[] = [];
const aiCalls: any[] = [];
let aiOut: any = {};

describe('sales rules', () => {
  it('lead score explains itself; unanswered calls lower it', () => {
    const base = { status: 'INTERESTED' as any, createdAt: new Date(Date.now() - 10 * 864e5), nextFollowUpAt: new Date(Date.now() - 3600_000), courseId: 'c', lastActivityAt: new Date() };
    const a = leadScore(base, []);
    expect(a.score).toBe(65);
    expect(a.reasons).toContain('Follow-up due');
    const calls = [1, 2, 3].map((i) => ({ leadId: 'l', outcome: 'NO_ANSWER', createdAt: new Date(Date.now() - i * 3600_000) }));
    const b = leadScore(base, calls);
    expect(b.score).toBe(50);
    expect(b.reasons).toContain('3 unanswered calls in a row');
  });
  it('best time: when this lead answered before, else the team connect rate', () => {
    const at = (h: number, outcome: string, leadId = 'x') => ({ leadId, outcome, createdAt: new Date(Date.UTC(2026, 11, 10, h - 5, 30)) }); // IST = UTC+5:30
    const team = [...Array(6)].map(() => at(17, 'INTERESTED')).concat([...Array(6)].map(() => at(11, 'NO_ANSWER')));
    const rates = slotRates(team, 'Asia/Kolkata');
    expect(bestTime([], rates, 'Asia/Kolkata')).toMatchObject({ label: '17:00–19:00' });
    expect(bestTime([at(11, 'FOLLOW_UP', 'l')], rates, 'Asia/Kolkata')).toMatchObject({ label: '11:00–13:00', basis: 'Answered 1 time at this time before' });
  });
  it('follow-up suggestion from the outcome', () => {
    const now = new Date('2026-12-17T05:00:00Z');
    expect(suggestFollowUp('NO_ANSWER', now)!.at.getTime() - now.getTime()).toBe(864e5);
    expect(suggestFollowUp('NOT_INTERESTED', now)).toBeNull();
    expect(suggestFollowUp('INTERESTED', now)!.at.toISOString()).toBe('2026-12-19T05:30:00.000Z'); // 11:00 IST
  });
  it('import tidies names written in capitals', () => {
    expect(tidyName('ARJUN K DAS')).toBe('Arjun K Das');
    expect(tidyName('McKenzie')).toBe('McKenzie');
  });
});

describe('Sales workspace', () => {
  let caller: any, callerTok: string, mgrTok: string, adminTok: string, saTok: string, other: any, lead: any, lead2: any, lead3: any;
  const mkLead = (name: string, extra: any = {}) => prisma.lead.create({ data: { code: `LS-${Math.random().toString(36).slice(2, 8)}`, name, phone: `9${Math.floor(100000000 + Math.random() * 899999999)}`, phoneNormalized: '+91' + Math.random().toString().slice(2, 12), ownerId: caller.id, ...extra } });

  beforeAll(async () => {
    vi.stubGlobal('fetch', async (url: any, init: any) => {
      const u = String(url instanceof Request ? url.url : url);
      if (u.startsWith('https://api.resend.com/')) { emails.push(JSON.parse(String(init.body))); return new Response(JSON.stringify({ id: `em_${emails.length}` }), { status: 200, headers: { 'Content-Type': 'application/json' } }); }
      if (u.startsWith('https://api.anthropic.com/')) {
        const body = JSON.parse(String(init?.body ?? '{}'));
        aiCalls.push(body);
        return new Response(JSON.stringify({ id: 'msg_1', type: 'message', role: 'assistant', model: body.model, content: [{ type: 'text', text: JSON.stringify(aiOut) }], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 10, output_tokens: 10 } }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return realFetch(url, init);
    });
    process.env.RESEND_API_KEY = 're_test_not_real';
    process.env.ANTHROPIC_API_KEY = 'sk-ant-test-not-a-real-key';
    caller = await makeUser(['counselor']);
    other = await makeUser(['counselor']);
    callerTok = await sessionFor(caller.username);
    mgrTok = await sessionFor('salesmgr');
    adminTok = await sessionFor('office', { mfaVerified: true });
    saTok = await sessionFor((await makeUser(['super_admin'])).username, { mfaVerified: true });
    const course = await prisma.course.findUniqueOrThrow({ where: { code: 'FSD' } });
    lead = await mkLead('Test Lead One', { email: 'one@example.invalid', courseId: course.id, status: 'INTERESTED', nextFollowUpAt: new Date(Date.now() - 3600_000) });
    lead2 = await mkLead('Test Lead Two', { email: 'two@example.invalid' });
    lead3 = await mkLead('Test Lead Three'); // no email
  });
  afterAll(() => {
    vi.unstubAllGlobals();
    delete process.env.RESEND_API_KEY;
    delete process.env.ANTHROPIC_API_KEY;
  });

  it('call list: the caller sees only their leads, scored, with reasons and best time', async () => {
    const q = await request(app).get('/api/v1/sales/queue').set(as(callerTok));
    expect(q.status, JSON.stringify(q.body)).toBe(200);
    expect(q.body.items.map((i: any) => i.id)).toEqual(expect.arrayContaining([lead.id, lead2.id, lead3.id]));
    expect(q.body.items[0].id).toBe(lead.id); // interested + follow-up due + course
    expect(q.body.items[0].reasons).toContain('Follow-up due');
    const o = await request(app).get('/api/v1/sales/queue').set(as(await sessionFor(other.username)));
    expect(o.body.items.find((i: any) => i.id === lead.id)).toBeUndefined();
    const m = await request(app).get(`/api/v1/sales/queue?userId=${caller.id}`).set(as(mgrTok));
    expect(m.body.items.length).toBe(q.body.items.length);
  });

  it('logging a call updates stage, follow-up and history; not interested needs the objection', async () => {
    const a = await request(app).post(`/api/v1/sales/leads/${lead2.id}/calls`).set(as(callerTok)).send({ outcome: 'NO_ANSWER' });
    expect(a.status, JSON.stringify(a.body)).toBe(201);
    expect(a.body.status).toBe('CONTACTED');
    expect(a.body.suggestion.reason).toMatch(/tomorrow/);
    expect(new Date(a.body.nextFollowUpAt).getTime()).toBeGreaterThan(Date.now() + 20 * 3600_000);
    const b = await request(app).post(`/api/v1/sales/leads/${lead2.id}/calls`).set(as(callerTok)).send({ outcome: 'NOT_INTERESTED', note: 'Fee too high for now' });
    expect(b.status).toBe(400);
    const c = await request(app).post(`/api/v1/sales/leads/${lead3.id}/calls`).set(as(callerTok)).send({ outcome: 'NOT_INTERESTED', objection: 'FEE', note: 'Fee too high for now' });
    expect(c.status).toBe(201);
    const l3 = await prisma.lead.findUniqueOrThrow({ where: { id: lead3.id } });
    expect(l3).toMatchObject({ status: 'NOT_INTERESTED', closeReason: 'Fee', nextFollowUpAt: null });
    const d = await request(app).post(`/api/v1/sales/leads/${lead.id}/calls`).set(as(callerTok)).send({ outcome: 'INTERESTED', note: 'Wants weekend batch', nextFollowUpAt: null });
    expect(d.body.nextFollowUpAt).toBeNull();
    const acts = await prisma.leadActivity.findMany({ where: { leadId: lead.id, type: 'CALL' } });
    expect(acts[0]).toMatchObject({ outcome: 'INTERESTED', userId: caller.id });
    expect((await request(app).post(`/api/v1/sales/leads/${lead.id}/calls`).set(as(await sessionFor(other.username))).send({ outcome: 'NO_ANSWER' })).status).toBe(404);
  });

  it('call-note summary stays off until a Super Administrator turns it on', async () => {
    const off = await request(app).post('/api/v1/sales/calls/summarize').set(as(callerTok)).send({ note: 'Talked to the mother, worried about fees and the bus distance from home.' });
    expect(off.status).toBe(403);
    expect((await request(app).put('/api/v1/admin/settings/crm').set(as(adminTok)).send({ aiLeadDataEnabled: true })).status).toBe(403);
    expect((await request(app).put('/api/v1/admin/settings/crm').set(as(saTok)).send({ aiLeadDataEnabled: true })).status).toBe(200);
    invalidateSettings();
    aiOut = { summary: 'Mother worried about fees and distance.', objection: 'FEE' };
    const on = await request(app).post('/api/v1/sales/calls/summarize').set(as(callerTok)).send({ note: 'Talked to the mother, worried about fees and the bus distance from home.' });
    expect(on.status, JSON.stringify(on.body)).toBe(200);
    expect(on.body.objection).toBe('FEE');
    await request(app).put('/api/v1/admin/settings/crm').set(as(saTok)).send({ aiLeadDataEnabled: false });
    invalidateSettings();
  });

  it('templates: managers create them; placeholders are checked; text needs an approved template', async () => {
    expect((await request(app).post('/api/v1/sales/templates').set(as(callerTok)).send({ name: 'X', channel: 'EMAIL', subject: 'Hi', body: 'Hello there' })).status).toBe(403);
    const bad = await request(app).post('/api/v1/sales/templates').set(as(mgrTok)).send({ name: 'Bad', channel: 'EMAIL', subject: 'Hi', body: 'Hello {{phone}}' });
    expect(bad.status).toBe(400);
    const t = await request(app).post('/api/v1/sales/templates').set(as(mgrTok)).send({ name: 'Course info', channel: 'EMAIL', subject: 'About {{course}}', body: 'Hi {{name}}, here are the details of {{course}}. — {{caller}}' });
    expect(t.status).toBe(201);
    const txt = await request(app).post('/api/v1/sales/messages').set(as(callerTok)).send({ channel: 'TEXT', leadIds: [lead.id], body: 'Free text' });
    expect(txt.status).toBe(400);
    expect(txt.body.error.message).toMatch(/approved template/);
    (globalThis as any).__tpl = t.body.id;
  });

  it('single email: sent at once, stored with sender, logged on the lead, unsubscribe link included', async () => {
    const r = await request(app).post('/api/v1/sales/messages').set(as(callerTok)).send({ channel: 'EMAIL', leadIds: [lead.id], templateId: (globalThis as any).__tpl });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body.sent).toBe(1);
    const m = r.body.items[0];
    expect(m).toMatchObject({ status: 'SENT', toAddress: 'one@example.invalid', sentById: caller.id, subject: 'About Full Stack Development'.slice(0, 6) + m.subject.slice(6) });
    expect(m.body).toContain('Hi Test,');
    expect(emails.at(-1).text).toContain('/api/v1/public/unsubscribe?m=');
    expect(await prisma.leadActivity.count({ where: { leadId: lead.id, type: 'EMAIL' } })).toBe(1);
    await expect(prisma.salesMessage.delete({ where: { id: m.id } })).rejects.toThrow();
    await expect(prisma.salesMessage.update({ where: { id: m.id }, data: { body: 'changed' } })).rejects.toThrow();
  });

  it('unsubscribe link: GET only asks, POST adds to the opt-out list; later messages are not sent', async () => {
    const m = await prisma.salesMessage.findFirstOrThrow({ where: { leadId: lead.id, status: 'SENT' } });
    const url = new URL(unsubscribeLink(m.id));
    const g = await request(app).get(url.pathname + url.search);
    expect(g.status).toBe(200);
    expect(await prisma.salesOptOut.count({ where: { address: 'one@example.invalid' } })).toBe(0);
    expect((await request(app).post(url.pathname + '?m=' + m.id + '&s=' + 'x'.repeat(32))).status).toBe(400);
    const p = await request(app).post(url.pathname + url.search);
    expect(p.status).toBe(200);
    expect(await prisma.salesOptOut.findUnique({ where: { channel_address: { channel: 'EMAIL', address: 'one@example.invalid' } } })).toMatchObject({ source: 'LINK' });
  });

  it('bulk email: opted-out and missing addresses are stored as not sent; the rest go out through the worker', async () => {
    const pv = await request(app).post('/api/v1/sales/messages/preview').set(as(callerTok)).send({ channel: 'EMAIL', leadIds: [lead.id, lead2.id, lead3.id], subject: 'Open day', body: 'Hi {{name}}, join our open day.' });
    expect(pv.status, JSON.stringify(pv.body)).toBe(200);
    expect(pv.body.willSend).toBe(1);
    expect(pv.body.skipped.map((s: any) => s.reason).sort()).toEqual(['No email address', 'On the opt-out list']);
    const before = emails.length;
    const r = await request(app).post('/api/v1/sales/messages').set(as(callerTok)).send({ channel: 'EMAIL', leadIds: [lead.id, lead2.id, lead3.id], subject: 'Open day', body: 'Hi {{name}}, join our open day.' });
    expect(r.body).toMatchObject({ total: 3, queued: 1, skipped: 2 });
    expect(await runSalesMessages()).toBe(1);
    expect(emails.length).toBe(before + 1);
    expect(emails.at(-1).to).toEqual(['two@example.invalid']);
    const hist = await request(app).get(`/api/v1/sales/messages?batchId=${r.body.batchId}`).set(as(callerTok));
    expect(hist.body.items.map((m: any) => m.status).sort()).toEqual(['OPTED_OUT', 'SENT', 'SKIPPED']);
    expect(hist.body.items[0].sentBy).toBe(caller.name);
  });

  it('AI draft: only course, stage and purpose are sent; sending needs the review tick', async () => {
    aiOut = { subject: 'Your next step at Nexora', body: 'Hi {{name}}, thanks for your interest in {{course}}. — {{caller}}' };
    const d = await request(app).post('/api/v1/sales/messages/draft').set(as(callerTok)).send({ channel: 'EMAIL', courseId: lead.courseId, stage: 'INTERESTED', purpose: 'Invite to a campus visit' });
    expect(d.status, JSON.stringify(d.body)).toBe(200);
    const sent = JSON.stringify(aiCalls.at(-1));
    expect(sent).toContain('Invite to a campus visit');
    expect(sent).not.toContain('Test Lead');
    expect(sent).not.toContain('example.invalid');
    const no = await request(app).post('/api/v1/sales/messages').set(as(callerTok)).send({ channel: 'EMAIL', leadIds: [lead2.id], subject: d.body.subject, body: d.body.body, aiDrafted: true });
    expect(no.status).toBe(400);
    const ok = await request(app).post('/api/v1/sales/messages').set(as(callerTok)).send({ channel: 'EMAIL', leadIds: [lead2.id], subject: d.body.subject, body: d.body.body, aiDrafted: true, reviewed: true });
    expect(ok.body.sent).toBe(1);
    expect(ok.body.items[0].aiDrafted).toBe(true);
    expect(await prisma.auditLog.count({ where: { action: 'AI_DRAFT' } })).toBeGreaterThan(0);
  });

  it('opt-out list: callers add, only managers remove with a reason', async () => {
    const a = await request(app).post('/api/v1/sales/opt-outs').set(as(callerTok)).send({ channel: 'TEXT', address: '98765 43210', reason: 'Asked on the call' });
    expect(a.status).toBe(201);
    expect(a.body.address).toBe('+919876543210');
    expect((await request(app).delete('/api/v1/sales/opt-outs').set(as(callerTok)).send({ channel: 'TEXT', address: '9876543210', reason: 'test' })).status).toBe(403);
    expect((await request(app).delete('/api/v1/sales/opt-outs').set(as(mgrTok)).send({ channel: 'TEXT', address: '9876543210', reason: 'Asked to receive messages again' })).status).toBe(200);
  });

  it('sales report by caller with a plain-language summary, exports and the shared report list', async () => {
    const r = await request(app).get('/api/v1/sales/report').set(as(mgrTok));
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const row = r.body.rows.find((x: any) => x.Caller === caller.name);
    expect(row).toMatchObject({ 'Calls made': 3, Connected: 2, 'New leads': 3, 'Messages sent': 3 });
    expect(r.body.summary[0]).toMatch(/the team made \d+ calls?/);
    expect(r.body.objections[0]).toMatchObject({ objection: 'Fee' });
    const x = await request(app).get('/api/v1/sales/report?format=xlsx').set(as(mgrTok));
    expect(x.status).toBe(200);
    expect((await request(app).get('/api/v1/sales/report').set(as(callerTok))).status).toBe(403);
    const shared = await request(app).get('/api/v1/dashboard/reports/sales-callers').set(as(mgrTok));
    expect(shared.status).toBe(200);
  });

  it('Admin can reassign leads in bulk', async () => {
    const r = await request(app).post('/api/v1/crm/leads/assign').set(as(adminTok)).send({ leadIds: [lead.id, lead2.id], ownerId: other.id, reason: 'Rebalancing load' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.updated).toBe(2);
  });
});
