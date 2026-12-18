/**
 * Finance phase (client document §6): education loans (stages, dates, documents, disbursement with receipt),
 * fee follow-up with promised payment dates and late-payer risk, matching bank credits, receipt checks, expenses
 * approved by Admin with duplicate and unusual-amount flags, and the new reports. Synthetic data only.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { app, as, makeStudent, prisma, sessionFor } from './helpers';
import { atomic } from '../src/lib/db';
import { createFeePlan } from '../src/services/finance';
import { lateRisk, loanView, matchRow, promiseStatus } from '../src/services/financeDesk';

describe('finance rules', () => {
  it('loan stuck flag after the stage limit', () => {
    const v = loanView({ stage: 'UNDER_REVIEW', stageChangedAt: new Date(Date.now() - 15 * 864e5), documents: [{ name: 'PAN', received: true }], followUpAt: null });
    expect(v).toMatchObject({ stuck: true, daysInStage: 15, stageLabel: 'Under review' });
    expect(loanView({ stage: 'DISBURSED', stageChangedAt: new Date(0), documents: [], followUpAt: null }).stuck).toBe(false);
  });
  it('late-payer risk shows its reasons', () => {
    const r = lateRisk({ paidLate: 2, paidTotal: 3, overdueDays: 40, brokenPromises: 1, partial: false, unansweredInARow: 0 });
    expect(r.level).toBe('HIGH');
    expect(r.reasons).toEqual(['2 of 3 earlier instalments paid late', 'Overdue 40 days', '1 broken payment promise']);
    expect(lateRisk({ paidLate: 0, paidTotal: 4, overdueDays: 0, brokenPromises: 0, partial: false, unansweredInARow: 0 }).level).toBe('LOW');
  });
  it('promise kept, broken or open', () => {
    const p = { promisedDate: '2026-12-10', promisedAmount: 5000, createdAt: new Date('2026-12-05T05:00:00Z') };
    expect(promiseStatus(p, [{ amount: 5000, paidAt: new Date('2026-12-10T08:00:00Z'), status: 'POSTED' }], '2026-12-17')).toBe('KEPT');
    expect(promiseStatus(p, [{ amount: 1000, paidAt: new Date('2026-12-10T08:00:00Z'), status: 'POSTED' }], '2026-12-17')).toBe('BROKEN');
    expect(promiseStatus(p, [], '2026-12-09')).toBe('OPEN');
  });
  it('bank credit matching needs more than the amount alone', () => {
    const c = [{ id: 's1', studentCode: 'NXA-2026-00001', fullName: 'Anu Mathew', phone: '+919812345678', due: 5000, open: [{ id: 'i1', balance: 5000, dueDate: new Date('2026-12-10') }] }, { id: 's2', studentCode: 'NXA-2026-00002', fullName: 'Biju Raj', phone: null, due: 5000, open: [{ id: 'i2', balance: 5000, dueDate: new Date('2026-12-10') }] }];
    const m = matchRow({ amount: 5000, narration: 'UPI/9812345678/ANU MATHEW' }, c);
    expect(m).toHaveLength(1);
    expect(m[0]).toMatchObject({ studentId: 's1', installmentId: 'i1' });
    expect(matchRow({ amount: 5000, narration: 'NEFT transfer' }, c)).toHaveLength(0);
  });
});

describe('Finance desk', () => {
  let fin: string, accounts: string, admin: string, counselor: string, st: any, st2: any;

  beforeAll(async () => {
    [fin, accounts, counselor] = await Promise.all([sessionFor('finmgr'), sessionFor('accounts'), sessionFor('counselor1')]);
    admin = await sessionFor('office', { mfaVerified: true });
    st = await makeStudent({});
    st2 = await makeStudent({});
    for (const s of [st, st2]) await atomic((tx) => createFeePlan(tx, { studentId: s.id, courseId: s.courseId, installments: 4, startDate: new Date(Date.now() - 70 * 864e5) }));
  });

  it('loan: documents, stages with dates, sanction, disbursement creates the receipt and updates the balance', async () => {
    const c = await request(app).post('/api/v1/finance/loans').set(as(accounts)).send({ studentId: st.id, bank: 'Synthetic Bank', amountRequested: 20000, documents: ['Admission letter', 'PAN card'] });
    expect(c.status, JSON.stringify(c.body)).toBe(201);
    const id = c.body.id;
    expect((await request(app).post('/api/v1/finance/loans').set(as(accounts)).send({ studentId: st.id, bank: 'Other Bank', amountRequested: 1000 })).status).toBe(409);
    const early = await request(app).post(`/api/v1/finance/loans/${id}/stage`).set(as(accounts)).send({ stage: 'SUBMITTED' });
    expect(early.status).toBe(400);
    expect(early.body.error.message).toMatch(/Missing: Admission letter, PAN card/);
    await request(app).patch(`/api/v1/finance/loans/${id}`).set(as(accounts)).send({ documents: [{ name: 'Admission letter', received: true }, { name: 'PAN card', received: true }] });
    expect((await request(app).post(`/api/v1/finance/loans/${id}/stage`).set(as(accounts)).send({ stage: 'SUBMITTED', note: 'Sent to branch' })).status).toBe(200);
    expect((await request(app).post(`/api/v1/finance/loans/${id}/stage`).set(as(accounts)).send({ stage: 'SANCTIONED' })).status).toBe(400);
    expect((await request(app).post(`/api/v1/finance/loans/${id}/stage`).set(as(accounts)).send({ stage: 'SANCTIONED', amountSanctioned: 15000 })).status).toBe(200);
    const due = (await prisma.installment.findMany({ where: { feePlan: { studentId: st.id } } })).reduce((s, i) => s + Number(i.amount) - Number(i.paidAmount), 0);
    const amt = Math.min(15000, Math.floor(due));
    const d = await request(app).post(`/api/v1/finance/loans/${id}/stage`).set(as(accounts)).send({ stage: 'DISBURSED', payment: { amount: amt, reference: 'SYNTH-UTR-001' } });
    expect(d.status, JSON.stringify(d.body)).toBe(200);
    const pay = await prisma.payment.findUniqueOrThrow({ where: { id: d.body.disbursedPaymentId } });
    expect(pay).toMatchObject({ mode: 'BANK_TRANSFER', reference: 'SYNTH-UTR-001' });
    expect(pay.receiptNumber).toMatch(/^RCP-/);
    expect((await request(app).post(`/api/v1/finance/loans/${id}/stage`).set(as(accounts)).send({ stage: 'REJECTED', rejectionReason: 'Bank declined' })).status).toBe(400);
    const detail = await request(app).get(`/api/v1/finance/loans/${id}`).set(as(fin));
    expect(detail.body.stages.map((s: any) => s.toStage)).toEqual(['DOCUMENTS_PENDING', 'SUBMITTED', 'SANCTIONED', 'DISBURSED']);
    expect(detail.body.payment.receiptNumber).toBe(pay.receiptNumber);
    await expect(prisma.loanStageChange.deleteMany({ where: { loanId: id } })).rejects.toThrow();
    const list = await request(app).get('/api/v1/finance/loans').set(as(fin));
    expect(list.body.banks.find((b: any) => b.bank === 'Synthetic Bank')).toMatchObject({ total: 1, open: 0 });
    const draft = await request(app).get(`/api/v1/finance/loans/${id}/bank-draft`).set(as(fin));
    expect(draft.body.body).toContain(st.fullName);
    expect((await request(app).get('/api/v1/finance/loans').set(as(counselor))).status).toBe(403);
  });

  it('fee follow-up: promised date, list with risk and reasons, history summary and draft', async () => {
    const p = await request(app).post(`/api/v1/finance/students/${st2.id}/fee-follow-ups`).set(as(fin)).send({ outcome: 'PROMISED', note: 'Father will pay on salary day', promisedDate: '2999-01-05', promisedAmount: 1000 });
    expect(p.status, JSON.stringify(p.body)).toBe(201);
    expect(new Date(p.body.nextFollowUpAt).toISOString().slice(0, 10)).toBe('2999-01-06');
    expect((await request(app).post(`/api/v1/finance/students/${st2.id}/fee-follow-ups`).set(as(fin)).send({ outcome: 'PROMISED' })).status).toBe(400);
    const list = await request(app).get('/api/v1/finance/follow-up').set(as(fin));
    expect(list.status, JSON.stringify(list.body)).toBe(200);
    const row = list.body.items.find((i: any) => i.student.id === st2.id);
    expect(row.overdue).toBeGreaterThan(0);
    expect(row.promise).toMatchObject({ status: 'OPEN', promisedDate: '2999-01-05' });
    expect(row.risk.reasons.join(' ')).toMatch(/Overdue \d+ days/);
    const h = await request(app).get(`/api/v1/finance/students/${st2.id}/fee-follow-ups`).set(as(fin));
    expect(h.body.summary).toMatch(/1 follow-up, 1 answered/);
    expect(h.body.draft).toMatch(/overdue/);
    await expect(prisma.feeFollowUp.update({ where: { id: p.body.id }, data: { note: 'x' } })).rejects.toThrow();
    // Accounts staff work only the students assigned to them.
    expect((await request(app).post(`/api/v1/finance/students/${st2.id}/fee-follow-ups`).set(as(accounts)).send({ outcome: 'NO_ANSWER' })).status).toBe(404);
  });

  it('matching bank credits suggests the student; a used reference is reported', async () => {
    const r = await request(app).post('/api/v1/finance/matching/suggest').set(as(fin)).send({ rows: [{ amount: 100, narration: `UPI ${st2.studentCode} fee` }, { amount: 100, reference: 'SYNTH-UTR-001' }, { amount: 100, narration: 'cash deposit' }] });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.items[0].suggestions[0]).toMatchObject({ studentId: st2.id });
    expect(r.body.items[1].status).toBe('ALREADY_RECORDED');
    expect(r.body.items[2].status).toBe('NO_MATCH');
  });

  it('receipt checks list duplicate references and possible double entries', async () => {
    const pay = (ref: string) => request(app).post('/api/v1/finance/payments').set(as(fin)).send({ studentId: st2.id, amount: 100, mode: 'UPI', reference: ref });
    expect((await pay('SYNTH-DUP-1')).status).toBe(201);
    expect((await pay('SYNTH-DUP-1')).status).toBe(201);
    const r = await request(app).get('/api/v1/finance/receipt-checks').set(as(fin));
    expect(r.status).toBe(200);
    expect(r.body.duplicateReferences.find((d: any) => d.reference === 'SYNTH-DUP-1').receipts).toHaveLength(2);
    expect(r.body.possibleDoubleEntries.some((d: any) => d.student === st2.fullName)).toBe(true);
    expect((await request(app).get('/api/v1/finance/receipt-checks').set(as(accounts))).status).toBe(403);
  });

  it('expenses: draft, duplicate flag needs confirming, Admin approves with name and time; approved is final', async () => {
    const body = { spentOn: '2026-12-15', category: 'OFFICE', amount: 2450, payee: 'Synthetic Stationers', mode: 'UPI', reference: 'SYN-EXP-1', description: 'Printer paper and toner' };
    const a = await request(app).post('/api/v1/finance/expenses').set(as(accounts)).send(body);
    expect(a.status, JSON.stringify(a.body)).toBe(201);
    expect(a.body.number).toMatch(/^EXP-\d{4}-\d{5}$/);
    const s1 = await request(app).post(`/api/v1/finance/expenses/${a.body.id}/submit`).set(as(accounts)).send({});
    expect(s1.status, JSON.stringify(s1.body)).toBe(200);
    const b = await request(app).post('/api/v1/finance/expenses').set(as(accounts)).send({ ...body, reference: 'SYN-EXP-2' });
    const s2 = await request(app).post(`/api/v1/finance/expenses/${b.body.id}/submit`).set(as(accounts)).send({});
    expect(s2.status).toBe(400);
    expect(s2.body.error.details.flags[0]).toMatch(new RegExp(`Possible duplicate of ${a.body.number}`));
    const ap = await request(app).post(`/api/v1/approvals/${s1.body.approvalRequestId}/act`).set(as(admin)).send({ action: 'APPROVE' });
    expect(ap.status, JSON.stringify(ap.body)).toBe(200);
    const e = await prisma.expense.findUniqueOrThrow({ where: { id: a.body.id } });
    expect(e.status).toBe('APPROVED');
    expect(e.approvedById).toBeTruthy();
    expect(e.approvedAt).toBeTruthy();
    await expect(prisma.expense.update({ where: { id: e.id }, data: { amount: 1 } })).rejects.toThrow();
    expect((await request(app).delete(`/api/v1/finance/expenses/${e.id}`).set(as(fin))).status).toBe(400);
    // Returned by Admin: back to draft with the note.
    const s3 = await request(app).post(`/api/v1/finance/expenses/${b.body.id}/submit`).set(as(accounts)).send({ confirmFlags: true });
    await request(app).post(`/api/v1/approvals/${s3.body.approvalRequestId}/act`).set(as(admin)).send({ action: 'RETURN', comment: 'Attach the bill' });
    expect(await prisma.expense.findUniqueOrThrow({ where: { id: b.body.id } })).toMatchObject({ status: 'DRAFT', returnedNote: 'Attach the bill' });
    const x = await request(app).get('/api/v1/finance/expenses?format=xlsx').set(as(fin));
    expect(x.status).toBe(200);
  });

  it('new reports: loans, EMIs due, expenses', async () => {
    for (const k of ['loan-status', 'emi-due', 'expenses']) {
      const r = await request(app).get(`/api/v1/dashboard/reports/${k}`).set(as(fin));
      expect(r.status, `${k} ${JSON.stringify(r.body)}`).toBe(200);
    }
    const l = await request(app).get('/api/v1/dashboard/reports/loan-status').set(as(fin));
    expect(l.body.rows.find((x: any) => x.ID === st.studentCode)).toMatchObject({ Stage: 'Disbursed', Bank: 'Synthetic Bank' });
  });
});
