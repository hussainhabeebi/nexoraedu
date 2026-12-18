/**
 * Recruitment phase (client document §5 HR, §8 governance). The AI is stubbed. Checks: openings and the public
 * careers page, applying with a CV, rule-based screening, HR-only access with audit-logged views, stage history kept
 * with names, AI screening gated by the privacy review and sent without contact details, interview invites drafted
 * then reviewed before sending. Synthetic data only.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { app, as, makeUser, prisma, sessionFor } from './helpers';
import { invalidateSettings } from '../src/lib/settings';
import { maskPersonal, ruleInvite, ruleScreen, stageChangeProblem, words } from '../src/services/recruitment';

const realFetch = globalThis.fetch;
const aiQueue: any[] = [];
const aiCalls: any[] = [];
const PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');

describe('recruitment rules', () => {
  const opening = { title: 'Web Development Trainer', description: 'Teach web development.', requirements: ['React', 'Node.js', 'Teaching experience', 'SQL databases'], niceToHave: ['Figma'], minExperienceYears: 2 };
  it('matches requirements and experience against the CV text, with reasons and flags', () => {
    const s = ruleScreen(opening, { name: 'Synthetic Person', experienceYears: 3, currentRole: 'Frontend developer', skills: 'React, node.js, Figma', cvText: 'Built SQL reports. Taught a weekend teaching batch.', coverNote: null });
    expect(s.required.map((r) => r.match)).toEqual(['YES', 'YES', 'YES', 'PARTIAL']);
    expect(s.fit).toBe('STRONG');
    expect(s.reasons[0]).toContain('3 of 4 requirements found');
    const weak = ruleScreen(opening, { name: 'X', experienceYears: 1, currentRole: null, skills: 'Accounting', cvText: null, coverNote: null });
    expect(weak.fit).toBe('WEAK');
    expect(weak.flags.join(' ')).toContain('below the 2 asked for');
    expect(ruleScreen(opening, { name: 'X', experienceYears: null, currentRole: null, skills: null, cvText: null, coverNote: null }).fit).toBe('UNKNOWN');
    expect(words('C++, C# and node.js.')).toEqual(['c++', 'c#', 'and', 'node.js']);
  });
  it('masks the name and contact details before AI screening', () => {
    const t = maskPersonal('Anu Synthetic, anu.s@example.com, +91 98123 45678. Anu taught React.', 'Anu Synthetic');
    expect(t).not.toContain('Anu');
    expect(t).not.toContain('example.com');
    expect(t).not.toContain('98123');
    expect(t).toContain('taught React');
  });
  it('needs a reason to close an applicant and keeps a hired applicant final', () => {
    expect(stageChangeProblem('APPLIED', 'REJECTED', '')).toMatch(/reason/);
    expect(stageChangeProblem('APPLIED', 'REJECTED', 'Not enough experience')).toBeNull();
    expect(stageChangeProblem('HIRED', 'OFFERED', 'x')).toMatch(/hired/);
  });
  it('drafts the invite in DD-MM-YYYY and IST with a {name} placeholder', () => {
    const d = ruleInvite({ title: 'Trainer', round: 1, scheduledAt: new Date('2026-12-21T05:00:00Z'), durationMin: 30, mode: 'IN_PERSON', location: 'Calicut campus', timeZone: 'Asia/Kolkata' });
    expect(d.body).toContain('Dear {name},');
    expect(d.body).toContain('21-12-2026');
    expect(d.body).toContain('10:30 AM');
    expect(d.body).toContain('Calicut campus');
  });
});

describe('recruitment', () => {
  let hrm: string, sa: string, office: string, couns: string, fac: string, openingId: string, applicantId: string;

  beforeAll(async () => {
    vi.stubGlobal('fetch', async (url: any, init: any) => {
      const u = String(url instanceof Request ? url.url : url);
      if (!u.startsWith('https://api.anthropic.com/')) return realFetch(url, init);
      const body = JSON.parse(String(init?.body ?? '{}'));
      aiCalls.push(body);
      const out = aiQueue.shift() ?? {};
      return new Response(JSON.stringify({ id: 'msg_1', type: 'message', role: 'assistant', model: body.model, content: [{ type: 'text', text: JSON.stringify(out) }], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 100, output_tokens: 50 } }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    });
    [hrm, office, couns, fac] = await Promise.all([sessionFor('hrmgr'), sessionFor('office', { mfaVerified: true }), sessionFor('counselor1'), sessionFor('faculty1')]);
    sa = await sessionFor((await makeUser(['super_admin'])).username, { mfaVerified: true });
  });
  afterAll(() => {
    vi.unstubAllGlobals();
    delete process.env.ANTHROPIC_API_KEY;
  });

  it('HR creates an opening; only published OPEN openings show on the careers page', async () => {
    const body = { title: 'Web Development Trainer', department: 'Academics', location: 'Calicut', description: 'Teach full-stack web development to diploma students.', requirements: ['React', 'Node.js', 'Teaching experience'], niceToHave: ['Figma'], minExperienceYears: 2, status: 'DRAFT' };
    expect((await request(app).post('/api/v1/recruitment/openings').set(as(couns)).send(body)).status).toBe(403);
    expect((await request(app).post('/api/v1/recruitment/openings').set(as(hrm)).send({ ...body, published: true })).status).toBe(400);
    const o = await request(app).post('/api/v1/recruitment/openings').set(as(hrm)).send(body);
    expect(o.status, JSON.stringify(o.body)).toBe(201);
    openingId = o.body.id;
    expect((await request(app).get('/api/v1/public/careers')).body.items.some((x: any) => x.id === openingId)).toBe(false);
    expect((await request(app).put(`/api/v1/recruitment/openings/${openingId}`).set(as(hrm)).send({ status: 'OPEN', published: true })).status).toBe(200);
    const pub = await request(app).get('/api/v1/public/careers');
    const item = pub.body.items.find((x: any) => x.id === openingId);
    expect(item).toMatchObject({ title: 'Web Development Trainer', requirements: ['React', 'Node.js', 'Teaching experience'] });
    expect(item.createdById).toBeUndefined();
    // Admin sees recruitment too; teaching staff do not.
    expect((await request(app).get('/api/v1/recruitment/openings').set(as(office))).status).toBe(200);
    expect((await request(app).get('/api/v1/recruitment/openings').set(as(fac))).status).toBe(403);
  });

  it('applicants apply on the careers page with a CV and consent; the rule match is stored; duplicates are refused', async () => {
    const data = { name: 'Anu Synthetic', email: 'anu.synthetic@example.com', phone: '9000012345', experienceYears: 3, currentRole: 'Frontend developer', skills: 'React, Node.js, Figma', cvText: 'Anu Synthetic. Taught a weekend teaching batch of 20 students. Phone 9000012345.' };
    const noConsent = await request(app).post(`/api/v1/public/careers/${openingId}/apply`).field('data', JSON.stringify(data)).attach('cv', PDF, { filename: 'cv.pdf', contentType: 'application/pdf' });
    expect(noConsent.status).toBe(422);
    const ok = await request(app).post(`/api/v1/public/careers/${openingId}/apply`).field('data', JSON.stringify({ ...data, consent: true })).attach('cv', PDF, { filename: 'cv.pdf', contentType: 'application/pdf' });
    expect(ok.status, JSON.stringify(ok.body)).toBe(201);
    const dup = await request(app).post(`/api/v1/public/careers/${openingId}/apply`).field('data', JSON.stringify({ ...data, consent: true }));
    expect(dup.status).toBe(400);
    const list = await request(app).get(`/api/v1/recruitment/applicants?openingId=${openingId}`).set(as(hrm));
    expect(list.body.items).toHaveLength(1);
    applicantId = list.body.items[0].id;
    expect(list.body.items[0]).toMatchObject({ stage: 'APPLIED', hasCv: true, source: 'CAREERS', rule: { fit: 'STRONG' } });
    expect(list.body.items[0].email).toBeUndefined();
    const hrNote = await prisma.notification.findFirst({ where: { link: `/staff/recruitment?applicant=${applicantId}` } });
    expect(hrNote?.body).not.toContain('Anu');
  });

  it('applicant details and CV views are audit-logged and HR-only', async () => {
    expect((await request(app).get(`/api/v1/recruitment/applicants/${applicantId}`).set(as(couns))).status).toBe(403);
    const d = await request(app).get(`/api/v1/recruitment/applicants/${applicantId}`).set(as(hrm));
    expect(d.status).toBe(200);
    expect(d.body).toMatchObject({ name: 'Anu Synthetic', hasCv: true, stageChanges: [{ toStage: 'APPLIED' }] });
    expect(d.body.cvFile).toBeUndefined();
    expect(await prisma.auditLog.count({ where: { action: 'VIEW', entity: 'job_applicant', entityId: applicantId } })).toBeGreaterThan(0);
    const cv = await request(app).get(`/api/v1/recruitment/applicants/${applicantId}/cv`).set(as(hrm));
    expect(cv.status).toBe(200);
    expect(await prisma.auditLog.count({ where: { action: 'VIEW_CV', entityId: applicantId } })).toBe(1);
  });

  it('HR moves stages; every move is kept with the name; closing needs a reason; history cannot be edited', async () => {
    expect((await request(app).post(`/api/v1/recruitment/applicants/${applicantId}/stage`).set(as(hrm)).send({ stage: 'SHORTLISTED', note: 'Good React match' })).status).toBe(200);
    expect((await request(app).post(`/api/v1/recruitment/applicants/${applicantId}/stage`).set(as(hrm)).send({ stage: 'SHORTLISTED' })).status).toBe(409);
    expect((await request(app).post(`/api/v1/recruitment/applicants/${applicantId}/stage`).set(as(hrm)).send({ stage: 'REJECTED' })).status).toBe(400);
    const me = await prisma.user.findUniqueOrThrow({ where: { username: 'hrmgr' } });
    const hist = await prisma.applicantStageChange.findMany({ where: { applicantId }, orderBy: { createdAt: 'asc' } });
    expect(hist.map((h) => h.toStage)).toEqual(['APPLIED', 'SHORTLISTED']);
    expect(hist[1].byId).toBe(me.id);
    await expect(prisma.applicantStageChange.update({ where: { id: hist[1].id }, data: { note: 'edited' } })).rejects.toThrow();
    await expect(prisma.jobApplicant.delete({ where: { id: applicantId } })).rejects.toThrow();
  });

  it('AI screening is off until a Super Administrator records the privacy review, and never sees contact details', async () => {
    process.env.ANTHROPIC_API_KEY = 'sk-ant-test-not-a-real-key';
    const rule = await request(app).post(`/api/v1/recruitment/applicants/${applicantId}/screen`).set(as(hrm)).send({});
    expect(rule.status).toBe(200);
    expect(rule.body.rule.fit).toBe('STRONG');
    expect((await request(app).post(`/api/v1/recruitment/applicants/${applicantId}/screen`).set(as(hrm)).send({ ai: true })).status).toBe(400);
    expect(aiCalls).toHaveLength(0);
    expect((await request(app).put('/api/v1/admin/settings/recruitment').set(as(office)).send({ aiCvScreeningEnabled: true })).status).toBe(403);
    const on = await request(app).put('/api/v1/admin/settings/recruitment').set(as(sa)).send({ aiCvScreeningEnabled: true });
    expect(on.status, JSON.stringify(on.body)).toBe(200);
    invalidateSettings();
    expect((await request(app).get('/api/v1/recruitment/meta').set(as(hrm))).body.ai.cvScreening).toBe(true);
    aiQueue.push({ fit: 'STRONG', score: 82, strengths: ['React', 'Teaching'], gaps: ['No SQL shown'], questions: ['Describe a lesson you taught'], summary: 'Good fit for teaching React. HR decides.' });
    const ai = await request(app).post(`/api/v1/recruitment/applicants/${applicantId}/screen`).set(as(hrm)).send({ ai: true });
    expect(ai.status, JSON.stringify(ai.body)).toBe(200);
    expect(ai.body.ai).toMatchObject({ fit: 'STRONG', score: 82 });
    const sent = JSON.stringify(aiCalls.at(-1).messages);
    expect(sent).toContain('React');
    expect(sent).not.toContain('Anu');
    expect(sent).not.toContain('9000012345');
    expect(sent).not.toContain('example.com');
    expect(aiCalls.at(-1).model).toBe('claude-haiku-5-5');
    // A suggestion only: the stage is unchanged.
    expect((await prisma.jobApplicant.findUniqueOrThrow({ where: { id: applicantId } })).stage).toBe('SHORTLISTED');
    expect(await prisma.auditLog.count({ where: { action: 'AI_SCREEN', entityId: applicantId } })).toBe(1);
    await request(app).put('/api/v1/admin/settings/recruitment').set(as(sa)).send({ aiCvScreeningEnabled: false });
    invalidateSettings();
  });

  it('interviews: scheduling moves to Interview; invites are drafted, reviewed, then sent once', async () => {
    const iv = await request(app).post(`/api/v1/recruitment/applicants/${applicantId}/interviews`).set(as(hrm)).send({ scheduledAt: '2026-12-21T05:00:00.000Z', durationMin: 45, mode: 'IN_PERSON', location: 'Calicut campus' });
    expect(iv.status, JSON.stringify(iv.body)).toBe(201);
    expect((await prisma.jobApplicant.findUniqueOrThrow({ where: { id: applicantId } })).stage).toBe('INTERVIEW');
    const rule = await request(app).post(`/api/v1/recruitment/interviews/${iv.body.id}/invite-draft`).set(as(hrm)).send({});
    expect(rule.status).toBe(200);
    expect(rule.body.body).toContain('Dear Anu Synthetic,');
    expect(rule.body.body).toContain('21-12-2026');
    // AI wording gets only the job, time and place — never the applicant.
    aiQueue.push({ subject: 'Your interview at Nexora Academy', body: 'Dear {name},\n\nWe are pleased to invite you to an interview for Web Development Trainer on 21-12-2026 at 10:30 AM.\n\nKind regards' });
    const ai = await request(app).post(`/api/v1/recruitment/interviews/${iv.body.id}/invite-draft`).set(as(hrm)).send({ ai: true });
    expect(ai.status, JSON.stringify(ai.body)).toBe(200);
    expect(ai.body).toMatchObject({ source: 'AI', subject: 'Your interview at Nexora Academy' });
    expect(ai.body.body).toContain('Dear Anu Synthetic,');
    expect(JSON.stringify(aiCalls.at(-1).messages)).not.toContain('Anu');
    expect(await prisma.auditLog.count({ where: { action: 'AI_DRAFT', entityId: iv.body.id } })).toBe(1);
    // Sending needs the reviewer's confirmation; e-mail is not set up in tests, so HR records a manual send.
    expect((await request(app).post(`/api/v1/recruitment/interviews/${iv.body.id}/invite-send`).set(as(hrm)).send({ subject: ai.body.subject, body: ai.body.body, channel: 'MANUAL' })).status).toBe(422);
    const sent = await request(app).post(`/api/v1/recruitment/interviews/${iv.body.id}/invite-send`).set(as(hrm)).send({ subject: ai.body.subject, body: `${ai.body.body}\nPlease bring your certificates.`, channel: 'MANUAL', reviewed: true });
    expect(sent.status, JSON.stringify(sent.body)).toBe(200);
    expect((await request(app).post(`/api/v1/recruitment/interviews/${iv.body.id}/invite-send`).set(as(hrm)).send({ subject: 'Again', body: 'Dear Anu, again and again and again', channel: 'MANUAL', reviewed: true })).status).toBe(409);
    const log = await prisma.auditLog.findFirst({ where: { action: 'INVITE_SENT', entityId: iv.body.id } });
    expect(log?.newValues).toMatchObject({ channel: 'MANUAL', source: 'AI', editedAfterDraft: true });
    await expect(prisma.applicantInterview.update({ where: { id: iv.body.id }, data: { inviteBody: 'changed' } })).rejects.toThrow();
    const fb = await request(app).put(`/api/v1/recruitment/interviews/${iv.body.id}`).set(as(hrm)).send({ status: 'DONE', feedback: 'Strong practical answers', rating: 4, recommendation: 'HIRE' });
    expect(fb.status, JSON.stringify(fb.body)).toBe(200);
  });

  it('HR adds a referral by hand; the pipeline report and export work; hired is final', async () => {
    const add = await request(app).post('/api/v1/recruitment/applicants').set(as(hrm)).send({ openingId, name: 'Ravi Synthetic', phone: '9000099999', source: 'REFERRAL', skills: 'Accounting' });
    expect(add.status, JSON.stringify(add.body)).toBe(201);
    expect((await request(app).post(`/api/v1/recruitment/applicants/${applicantId}/stage`).set(as(hrm)).send({ stage: 'OFFERED' })).status).toBe(200);
    expect((await request(app).post(`/api/v1/recruitment/applicants/${applicantId}/stage`).set(as(hrm)).send({ stage: 'HIRED' })).status).toBe(200);
    expect((await request(app).post(`/api/v1/recruitment/applicants/${applicantId}/stage`).set(as(hrm)).send({ stage: 'OFFERED' })).status).toBe(400);
    const rep = await request(app).get('/api/v1/dashboard/reports/recruitment-pipeline').set(as(hrm));
    expect(rep.status, JSON.stringify(rep.body)).toBe(200);
    const row = (rep.body.rows ?? rep.body.items ?? []).find((x: any) => x.Opening === 'Web Development Trainer');
    expect(row).toMatchObject({ Applicants: 2, Hired: 1, 'Open applicants': 1 });
    const x = await request(app).get(`/api/v1/recruitment/export?format=xlsx&openingId=${openingId}`).set(as(hrm));
    expect(x.status).toBe(200);
    expect(await prisma.auditLog.count({ where: { action: 'EXPORT', entity: 'job_applicant' } })).toBeGreaterThan(0);
  });
});
