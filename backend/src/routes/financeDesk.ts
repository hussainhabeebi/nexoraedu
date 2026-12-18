/**
 * Finance phase (client document §6), mounted at /finance next to the fee and payment routes:
 *   GET/POST/PATCH /finance/loans, POST /finance/loans/:id/stage   education loans, one stage each, date of every change
 *   GET  /finance/loans/:id/bank-draft                             bank follow-up text for staff to review and send
 *   GET  /finance/follow-up                                        fee follow-up list: overdue and at-risk instalments
 *   GET/POST /finance/students/:id/fee-follow-ups                  notes with promised payment dates
 *   POST /finance/matching/suggest                                 match bank credits to students and instalments
 *   GET  /finance/receipt-checks                                   receipt sequence gaps, duplicate references
 *   GET/POST/PATCH/DELETE /finance/expenses, POST .../submit       expenses, approved by Admin
 * Amounts are never changed by a suggestion. Payments are recorded only through recordPayment, which issues the
 * numbered receipt and updates the student's balance in the same transaction.
 */
import { Router, type Request } from 'express';
import { z } from 'zod';
import type { Prisma } from '#prisma';
import { prisma } from '../lib/prisma';
import { atomic } from '../lib/db';
import { ah, badRequest, conflict, forbidden, notFound } from '../lib/http';
import { can, userCan } from '../lib/auth';
import { audit } from '../lib/audit';
import { getSettings } from '../lib/settings';
import { nextNumber } from '../lib/sequence';
import { dayDiff, endOfDayUtc, isoDate, parseIsoDate, toCalendarDate, zonedTimeToUtc } from '../lib/caldate';
import { ddmmyyyy, sendTable } from '../lib/exportFormats';
import { money } from '../lib/util';
import { createApproval } from '../services/approvals';
import { recordPayment } from '../services/finance';
import { bestTime, slotRates } from '../services/sales';
import {
  DEFAULT_LOAN_DOCUMENTS, EXPENSE_CATEGORIES, EXPENSE_CATEGORY_KEYS, EXPENSE_MODES, FINAL_STAGES, FOLLOW_UP_KEYS, FOLLOW_UP_OUTCOMES,
  LOAN_STAGES, LOAN_STAGE_KEYS, bankFollowUpDraft, expenseFlags, followUpSummary, lateRisk, loanDocs, loanView, matchRow, promiseStatus, receiptChecks,
  type LoanStage,
} from '../services/financeDesk';
import { collectionScope } from './finance';

const r = Router();
const tzNow = async () => {
  const tz = (await getSettings()).academy.timeZone;
  const today = toCalendarDate(new Date(), tz);
  return { tz, today, todayIso: isoDate(today) };
};
const ACTIVE_STUDENT: Prisma.StudentWhereInput = { status: { notIn: ['WITHDRAWN', 'TERMINATED', 'COMPLETED'] as any } };

r.get('/desk/meta', can('finance:read'), ah(async (_req, res) => {
  res.json({
    loanStages: Object.entries(LOAN_STAGES).map(([value, v]) => ({ value, ...v })), defaultLoanDocuments: DEFAULT_LOAN_DOCUMENTS,
    followUpOutcomes: Object.entries(FOLLOW_UP_OUTCOMES).map(([value, v]) => ({ value, ...v })),
    expenseCategories: Object.entries(EXPENSE_CATEGORIES).map(([value, label]) => ({ value, label })), expenseModes: EXPENSE_MODES,
  });
}));

// ───────────── Education loans ─────────────

const loanInclude = { student: { select: { id: true, fullName: true, studentCode: true, phone: true, course: { select: { name: true } }, batch: { select: { code: true } } } } } satisfies Prisma.EducationLoanInclude;

r.get('/loans', can('finance:read'), ah(async (req, res) => {
  const q = z.object({ stage: z.enum(LOAN_STAGE_KEYS).optional(), bank: z.string().optional(), stuck: z.enum(['true']).optional(), q: z.string().optional(), open: z.enum(['true', 'false']).optional() }).parse(req.query);
  const where: Prisma.EducationLoanWhereInput = {
    ...(q.stage && { stage: q.stage }), ...(q.bank && { bank: q.bank }), ...(q.open === 'true' && { stage: { notIn: FINAL_STAGES } }),
    ...(q.q && { OR: [{ student: { fullName: { contains: q.q } } }, { student: { studentCode: { contains: q.q } } }, { applicationRef: { contains: q.q } }] }),
  };
  const loans = await prisma.educationLoan.findMany({ where, include: loanInclude, orderBy: { stageChangedAt: 'asc' }, take: 500 });
  let items = loans.map((l) => ({ ...l, ...loanView(l) }));
  if (q.stuck) items = items.filter((i) => i.flags.length);
  // Per bank: open loans, how many are stuck, and how long sanction takes (from submitted to sanctioned).
  const all = await prisma.educationLoan.findMany({ select: { id: true, bank: true, stage: true, stageChangedAt: true, documents: true, followUpAt: true } });
  const hist = await prisma.loanStageChange.findMany({ where: { toStage: { in: ['SUBMITTED', 'SANCTIONED'] } }, select: { loanId: true, toStage: true, createdAt: true } });
  const banks = [...new Set(all.map((l) => l.bank))].map((bank) => {
    const ls = all.filter((l) => l.bank === bank);
    const days = ls.map((l) => {
      const sub = hist.find((h) => h.loanId === l.id && h.toStage === 'SUBMITTED');
      const san = hist.find((h) => h.loanId === l.id && h.toStage === 'SANCTIONED');
      return sub && san && san.createdAt > sub.createdAt ? (san.createdAt.getTime() - sub.createdAt.getTime()) / 864e5 : null;
    }).filter((x): x is number => x != null);
    return {
      bank, total: ls.length, open: ls.filter((l) => !FINAL_STAGES.includes(l.stage as LoanStage)).length,
      byStage: Object.fromEntries(LOAN_STAGE_KEYS.map((s) => [s, ls.filter((l) => l.stage === s).length])),
      stuck: ls.filter((l) => loanView(l).stuck).length, avgDaysToSanction: days.length ? Math.round(days.reduce((a, b) => a + b, 0) / days.length) : null,
    };
  }).sort((a, b) => b.open - a.open);
  res.json({ items, banks, byStage: Object.fromEntries(LOAN_STAGE_KEYS.map((s) => [s, all.filter((l) => l.stage === s).length])) });
}));

r.get('/loans/:id', can('finance:read'), ah(async (req, res) => {
  const l = await prisma.educationLoan.findUnique({ where: { id: req.params.id }, include: { ...loanInclude, stages: { orderBy: { createdAt: 'asc' } } } });
  if (!l) throw notFound('Loan not found');
  const users = await prisma.user.findMany({ where: { id: { in: [...new Set(l.stages.map((s) => s.userId))] } }, select: { id: true, name: true } });
  const payment = l.disbursedPaymentId ? await prisma.payment.findUnique({ where: { id: l.disbursedPaymentId }, select: { id: true, receiptNumber: true, amount: true, paidAt: true, status: true } }) : null;
  res.json({ ...l, ...loanView(l), payment, stages: l.stages.map((s) => ({ ...s, user: users.find((u) => u.id === s.userId)?.name ?? null, fromLabel: s.fromStage ? LOAN_STAGES[s.fromStage as LoanStage]?.label : null, toLabel: LOAN_STAGES[s.toStage as LoanStage]?.label })) });
}));

r.get('/loans/:id/bank-draft', can('finance:read'), ah(async (req, res) => {
  const l = await prisma.educationLoan.findUnique({ where: { id: req.params.id }, include: loanInclude });
  if (!l) throw notFound('Loan not found');
  res.json(bankFollowUpDraft(l, req.user!.name ?? 'Accounts'));
}));

const loanInput = z.object({
  bank: z.string().trim().min(2).max(80), branch: z.string().trim().max(80).nullable().optional(), applicationRef: z.string().trim().max(60).nullable().optional(),
  amountRequested: z.coerce.number().positive().max(10_000_000), followUpAt: z.coerce.date().nullable().optional(), notes: z.string().trim().max(2000).nullable().optional(),
});

r.post('/loans', can('finance:collect'), ah(async (req, res) => {
  const d = loanInput.extend({ studentId: z.string(), documents: z.array(z.string().trim().min(2).max(80)).max(30).optional() }).parse(req.body);
  const st = await prisma.student.findUnique({ where: { id: d.studentId }, select: { id: true, fullName: true } });
  if (!st) throw notFound('Student not found');
  const loan = await atomic(async (tx) => {
    const open = await tx.educationLoan.findFirst({ where: { studentId: st.id, stage: { notIn: FINAL_STAGES } } });
    if (open) throw conflict(`${st.fullName} already has an open loan with ${open.bank}. Close it (disbursed or rejected) first.`);
    const { documents, studentId, ...rest } = d;
    const l = await tx.educationLoan.create({ data: { ...rest, studentId, documents: (documents ?? DEFAULT_LOAN_DOCUMENTS).map((name) => ({ name, received: false })), createdById: req.user!.id } });
    await tx.loanStageChange.create({ data: { loanId: l.id, fromStage: null, toStage: 'DOCUMENTS_PENDING', note: 'Loan application started', userId: req.user!.id } });
    await tx.studentHistory.create({ data: { studentId, type: 'FEE', message: `Education loan started with ${d.bank} for ₹${money(d.amountRequested).toFixed(2)}`, userId: req.user!.id } });
    await audit(tx, req, 'CREATE', 'education_loan', l.id, null, l);
    return l;
  });
  res.status(201).json(loan);
}));

r.patch('/loans/:id', can('finance:collect'), ah(async (req, res) => {
  const before = await prisma.educationLoan.findUnique({ where: { id: req.params.id } });
  if (!before) throw notFound('Loan not found');
  if (FINAL_STAGES.includes(before.stage as LoanStage)) throw badRequest('This loan is closed.');
  const d = loanInput.partial().extend({ documents: z.array(z.object({ name: z.string().trim().min(2).max(80), received: z.boolean() })).max(30).optional() }).parse(req.body);
  const l = await prisma.educationLoan.update({ where: { id: before.id }, data: d });
  await audit(prisma, req, 'UPDATE', 'education_loan', l.id, before, l);
  res.json({ ...l, ...loanView(l) });
}));

r.post('/loans/:id/stage', can('finance:collect'), ah(async (req, res) => {
  const d = z.object({
    stage: z.enum(LOAN_STAGE_KEYS), note: z.string().trim().max(1000).optional(), followUpAt: z.coerce.date().nullable().optional(),
    amountSanctioned: z.coerce.number().positive().max(10_000_000).optional(), rejectionReason: z.string().trim().min(3).max(300).optional(),
    payment: z.object({ amount: z.coerce.number().positive(), reference: z.string().trim().min(3).max(60), paidAt: z.coerce.date().optional() }).optional(),
  }).parse(req.body);
  const result = await atomic(async (tx) => {
    await tx.lock(`loan:${req.params.id}`);
    const l = await tx.educationLoan.findUnique({ where: { id: req.params.id } });
    if (!l) throw notFound('Loan not found');
    if (FINAL_STAGES.includes(l.stage as LoanStage)) throw badRequest(`This loan is already ${LOAN_STAGES[l.stage as LoanStage].label.toLowerCase()}.`);
    if (l.stage === d.stage) throw badRequest('The loan is already at this stage.');
    const missing = loanDocs(l.documents).filter((x) => !x.received);
    if (['SUBMITTED', 'UNDER_REVIEW', 'SANCTIONED'].includes(d.stage) && missing.length) throw badRequest(`Mark all documents as received first. Missing: ${missing.map((m) => m.name).join(', ')}.`);
    if (d.stage === 'SANCTIONED' && !d.amountSanctioned) throw badRequest('Enter the sanctioned amount.');
    if (d.stage === 'REJECTED' && !d.rejectionReason) throw badRequest("Enter the bank's reason for rejecting the loan.");
    let paymentId: string | null = null;
    if (d.stage === 'DISBURSED') {
      if (l.stage !== 'SANCTIONED') throw badRequest('A loan is disbursed only after it is sanctioned.');
      if (!d.payment) throw badRequest('Record the amount the bank paid and its transfer reference.');
      // The disbursement is a payment like any other: numbered receipt and balance update in this same transaction.
      const p = await recordPayment(tx, { studentId: l.studentId, amount: d.payment.amount, mode: 'BANK_TRANSFER', reference: d.payment.reference, payer: `${l.bank} (education loan)`, paidAt: d.payment.paidAt, userId: req.user!.id });
      await audit(tx, req, 'CREATE', 'payment', p.id, null, { via: 'loan_disbursement', loanId: l.id, amount: d.payment.amount, receiptNumber: p.receiptNumber });
      paymentId = p.id;
    }
    const u = await tx.educationLoan.update({
      where: { id: l.id },
      data: {
        stage: d.stage, stageChangedAt: new Date(), ...(d.followUpAt !== undefined && { followUpAt: d.followUpAt }), ...(FINAL_STAGES.includes(d.stage) && { followUpAt: null }),
        ...(d.amountSanctioned && { amountSanctioned: d.amountSanctioned }), ...(d.rejectionReason && { rejectionReason: d.rejectionReason }), ...(paymentId && { disbursedPaymentId: paymentId }),
      },
    });
    await tx.loanStageChange.create({ data: { loanId: l.id, fromStage: l.stage, toStage: d.stage, note: d.note ?? d.rejectionReason ?? null, userId: req.user!.id } });
    await tx.studentHistory.create({ data: { studentId: l.studentId, type: 'FEE', message: `Education loan (${l.bank}): ${LOAN_STAGES[l.stage as LoanStage].label} → ${LOAN_STAGES[d.stage].label}`, userId: req.user!.id } });
    await audit(tx, req, 'LOAN_STAGE', 'education_loan', l.id, { stage: l.stage }, { stage: d.stage, note: d.note ?? null, amountSanctioned: d.amountSanctioned ?? null, paymentId });
    return u;
  });
  res.json({ ...result, ...loanView(result) });
}));

// ───────────── Fee follow-up ─────────────

async function followUpData(studentIds: string[], tz: string, todayIso: string) {
  const [allocs, follows, payments] = await Promise.all([
    prisma.paymentAllocation.findMany({ where: { installment: { feePlan: { studentId: { in: studentIds } }, status: 'PAID' } }, select: { installmentId: true, installment: { select: { dueDate: true, feePlan: { select: { studentId: true } } } }, payment: { select: { paidAt: true, status: true } } } }),
    prisma.feeFollowUp.findMany({ where: { studentId: { in: studentIds } }, orderBy: { createdAt: 'desc' } }),
    prisma.payment.findMany({ where: { studentId: { in: studentIds }, paidAt: { gte: new Date(Date.now() - 180 * 864e5) } }, select: { studentId: true, amount: true, paidAt: true, status: true } }),
  ]);
  const rates = slotRates(follows.map((f) => ({ leadId: f.studentId, outcome: (FOLLOW_UP_OUTCOMES as any)[f.outcome]?.connected ? 'INTERESTED' : 'NO_ANSWER', createdAt: f.createdAt })), tz);
  return (studentId: string) => {
    // An instalment counts as paid late when its last payment came more than 3 days after the due date.
    const byInst = new Map<string, { due: Date; last: Date }>();
    for (const a of allocs) {
      if (a.installment.feePlan.studentId !== studentId || a.payment.status === 'CANCELLED') continue;
      const x = byInst.get(a.installmentId);
      if (!x || a.payment.paidAt > x.last) byInst.set(a.installmentId, { due: a.installment.dueDate, last: a.payment.paidAt });
    }
    const paidLate = [...byInst.values()].filter((x) => x.last.getTime() > x.due.getTime() + 3 * 864e5).length;
    const mine = follows.filter((f) => f.studentId === studentId);
    const pays = payments.filter((p) => p.studentId === studentId);
    const promises = mine.filter((f) => f.promisedDate).map((f) => ({ id: f.id, promisedDate: f.promisedDate, promisedAmount: f.promisedAmount != null ? Number(f.promisedAmount) : null, createdAt: f.createdAt, status: promiseStatus(f, pays, todayIso, tz) }));
    let unanswered = 0;
    for (const f of mine) { if ((FOLLOW_UP_OUTCOMES as any)[f.outcome]?.connected) break; unanswered++; }
    const calls = mine.map((f) => ({ leadId: studentId, outcome: (FOLLOW_UP_OUTCOMES as any)[f.outcome]?.connected ? 'INTERESTED' : 'NO_ANSWER', createdAt: f.createdAt }));
    return { paidLate, paidTotal: byInst.size, follows: mine, promises, unanswered, bestTime: bestTime(calls, rates, tz) };
  };
}

r.get('/follow-up', can('finance:read'), ah(async (req, res) => {
  const { tz, today, todayIso } = await tzNow();
  const filter = z.enum(['all', 'overdue', 'promised', 'broken', 'risk', 'due']).default('all').parse(req.query.filter ?? 'all');
  const horizon = endOfDayUtc(toCalendarDate(new Date(Date.now() + 14 * 864e5), tz), tz);
  const insts = await prisma.installment.findMany({
    where: { status: { in: ['DUE', 'PARTIAL'] }, dueDate: { lte: horizon }, feePlan: { student: { ...ACTIVE_STUDENT, ...collectionScope(req) } } },
    select: { id: true, amount: true, paidAmount: true, dueDate: true, status: true, feePlan: { select: { student: { select: { id: true, fullName: true, studentCode: true, phone: true, course: { select: { name: true } }, batch: { select: { code: true } }, financeOwner: { select: { name: true } } } } } } },
    orderBy: { dueDate: 'asc' },
  });
  const students = new Map<string, any>();
  for (const i of insts) {
    const s = i.feePlan.student;
    const days = dayDiff(toCalendarDate(i.dueDate, tz), today);
    const bal = money(Number(i.amount) - Number(i.paidAmount));
    const x = students.get(s.id) ?? { student: s, overdue: 0, overdueDays: 0, upcoming: 0, nextDue: null as string | null, partial: false };
    if (days > 0) { x.overdue = money(x.overdue + bal); x.overdueDays = Math.max(x.overdueDays, days); } else { x.upcoming = money(x.upcoming + bal); x.nextDue ??= isoDate(toCalendarDate(i.dueDate, tz)); }
    if (i.status === 'PARTIAL') x.partial = true;
    students.set(s.id, x);
  }
  const data = await followUpData([...students.keys()], tz, todayIso);
  const lastReminders = await prisma.feeReminder.findMany({ where: { studentId: { in: [...students.keys()] }, status: 'SENT' }, orderBy: { createdAt: 'desc' }, select: { studentId: true, createdAt: true } });
  let items = [...students.values()].map((x) => {
    const d = data(x.student.id);
    const broken = d.promises.filter((p) => p.status === 'BROKEN').length;
    const risk = lateRisk({ paidLate: d.paidLate, paidTotal: d.paidTotal, overdueDays: x.overdueDays, brokenPromises: broken, partial: x.partial, unansweredInARow: d.unanswered });
    const last = d.follows[0];
    const open = d.promises.find((p) => p.status === 'OPEN');
    const next = d.follows.find((f) => f.nextFollowUpAt)?.nextFollowUpAt ?? null;
    return {
      ...x, risk, bestTime: d.bestTime, followUpDue: !!next && next <= endOfDayUtc(today, tz), nextFollowUpAt: next,
      promise: open ?? d.promises[0] ?? null, brokenPromises: broken,
      lastFollowUp: last ? { at: last.createdAt, outcome: last.outcome, label: (FOLLOW_UP_OUTCOMES as any)[last.outcome]?.label, note: last.note } : null,
      lastReminderAt: lastReminders.find((r) => r.studentId === x.student.id)?.createdAt ?? null,
      // EMI likely to be missed: due in the next 14 days and the student's risk is medium or high.
      atRiskUpcoming: x.upcoming > 0 && risk.level !== 'LOW',
    };
  });
  if (filter === 'overdue') items = items.filter((i) => i.overdue > 0);
  if (filter === 'promised') items = items.filter((i) => i.promise?.status === 'OPEN');
  if (filter === 'broken') items = items.filter((i) => i.brokenPromises > 0);
  if (filter === 'risk') items = items.filter((i) => i.risk.level !== 'LOW');
  if (filter === 'due') items = items.filter((i) => i.followUpDue);
  // Broken promises first, then follow-ups due, then risk, then the amount overdue.
  items.sort((a, b) => Number(b.brokenPromises > 0) - Number(a.brokenPromises > 0) || Number(b.followUpDue) - Number(a.followUpDue) || b.risk.score - a.risk.score || b.overdue - a.overdue);
  const all = [...students.values()];
  res.json({
    today: todayIso, items: items.slice(0, 300),
    totals: { students: all.length, overdue: money(all.reduce((s, x) => s + x.overdue, 0)), upcoming: money(all.reduce((s, x) => s + x.upcoming, 0)), highRisk: items.filter((i) => i.risk.level === 'HIGH').length, broken: items.filter((i) => i.brokenPromises).length },
  });
}));

async function scopedStudent(req: Request, id: string) {
  const s = await prisma.student.findFirst({ where: { id, ...collectionScope(req) }, select: { id: true, fullName: true, studentCode: true, phone: true } });
  if (!s) throw notFound('Student not found or not assigned to you for fee follow-up.');
  return s;
}

r.get('/students/:id/fee-follow-ups', can('finance:read'), ah(async (req, res) => {
  const s = await scopedStudent(req, req.params.id);
  const { tz, today, todayIso } = await tzNow();
  const d = (await followUpData([s.id], tz, todayIso))(s.id);
  const users = await prisma.user.findMany({ where: { id: { in: [...new Set(d.follows.map((f) => f.userId))] } }, select: { id: true, name: true } });
  const open = await prisma.installment.findMany({ where: { status: { in: ['DUE', 'PARTIAL'] }, feePlan: { studentId: s.id } }, orderBy: { dueDate: 'asc' }, select: { amount: true, paidAmount: true, dueDate: true } });
  const overdue = open.filter((i) => dayDiff(toCalendarDate(i.dueDate, tz), today) > 0);
  const amt = (xs: typeof open) => money(xs.reduce((a, i) => a + Number(i.amount) - Number(i.paidAmount), 0));
  // Draft reminder for the person following up to review; sending stays with the normal reminder flow.
  const academy = (await getSettings()).academy.name;
  const draft = overdue.length
    ? `Dear ${s.fullName}, this is a reminder from ${academy} that ₹${amt(overdue).toLocaleString('en-IN')} of your fee is overdue (since ${ddmmyyyy(isoDate(toCalendarDate(overdue[0].dueDate, tz)))}). Please pay at the office or by UPI and share the reference. Thank you.`
    : open[0] ? `Dear ${s.fullName}, a gentle reminder from ${academy} that your next fee instalment of ₹${amt([open[0]]).toLocaleString('en-IN')} is due on ${ddmmyyyy(isoDate(toCalendarDate(open[0].dueDate, tz)))}. Thank you.` : null;
  res.json({
    student: s, summary: followUpSummary(d.follows, d.promises), bestTime: d.bestTime, draft, overdue: amt(overdue), due: amt(open),
    items: d.follows.map((f) => ({ ...f, label: (FOLLOW_UP_OUTCOMES as any)[f.outcome]?.label, user: users.find((u) => u.id === f.userId)?.name ?? null, promiseStatus: d.promises.find((p) => p.id === f.id)?.status ?? null })),
  });
}));

r.post('/students/:id/fee-follow-ups', can('finance:collect'), ah(async (req, res) => {
  const s = await scopedStudent(req, req.params.id);
  const { todayIso } = await tzNow();
  const d = z.object({
    outcome: z.enum(FOLLOW_UP_KEYS), note: z.string().trim().max(2000).optional(),
    promisedDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), promisedAmount: z.coerce.number().positive().optional(), nextFollowUpAt: z.coerce.date().nullable().optional(),
  }).parse(req.body);
  if (d.outcome === 'PROMISED' && !d.promisedDate) throw badRequest('Enter the date they promised to pay.');
  if (d.promisedDate && (!parseIsoDate(d.promisedDate) || d.promisedDate < todayIso)) throw badRequest('The promised date must be today or later.');
  if (d.nextFollowUpAt && d.nextFollowUpAt.getTime() < Date.now() - 60_000) throw badRequest('The next follow-up must be in the future.');
  const tz = (await getSettings()).academy.timeZone;
  // Default next follow-up: the day after the promised date, or tomorrow when nobody answered.
  const next = d.nextFollowUpAt !== undefined ? d.nextFollowUpAt
    : d.promisedDate ? zonedTimeToUtc(toCalendarDate(new Date(endOfDayUtc(parseIsoDate(d.promisedDate)!, tz).getTime() + 864e5), tz), tz, 11)
    : d.outcome === 'NO_ANSWER' ? new Date(Date.now() + 864e5) : null;
  const f = await atomic(async (tx) => {
    const f = await tx.feeFollowUp.create({ data: { studentId: s.id, outcome: d.outcome, note: d.note ?? null, promisedDate: d.promisedDate ?? null, promisedAmount: d.promisedAmount ?? null, nextFollowUpAt: next, userId: req.user!.id } });
    await audit(tx, req, 'FEE_FOLLOW_UP', 'student', s.id, null, { outcome: d.outcome, promisedDate: d.promisedDate ?? null, promisedAmount: d.promisedAmount ?? null });
    return f;
  });
  res.status(201).json(f);
}));

// ───────────── Matching bank credits ─────────────

r.post('/matching/suggest', can('finance:collect'), ah(async (req, res) => {
  const { rows } = z.object({ rows: z.array(z.object({ date: z.string().max(30).optional(), amount: z.coerce.number().positive(), reference: z.string().trim().max(80).optional(), narration: z.string().trim().max(300).optional() })).min(1).max(500) }).parse(req.body);
  const insts = await prisma.installment.findMany({
    where: { status: { in: ['DUE', 'PARTIAL'] }, feePlan: { student: { ...ACTIVE_STUDENT, ...collectionScope(req) } } },
    select: { id: true, amount: true, paidAmount: true, dueDate: true, feePlan: { select: { student: { select: { id: true, studentCode: true, fullName: true, phone: true } } } } }, orderBy: { dueDate: 'asc' },
  });
  const cands = new Map<string, any>();
  for (const i of insts) {
    const s = i.feePlan.student;
    const c = cands.get(s.id) ?? { ...s, due: 0, open: [] };
    const bal = money(Number(i.amount) - Number(i.paidAmount));
    c.due = money(c.due + bal);
    c.open.push({ id: i.id, balance: bal, dueDate: i.dueDate });
    cands.set(s.id, c);
  }
  const refs = rows.map((x) => x.reference).filter(Boolean) as string[];
  const used = refs.length ? await prisma.payment.findMany({ where: { reference: { in: refs }, status: { not: 'CANCELLED' } }, select: { reference: true, receiptNumber: true, student: { select: { fullName: true } } } }) : [];
  const out = rows.map((row, i) => {
    const dup = row.reference ? used.find((u) => u.reference === row.reference) : undefined;
    if (dup) return { row: i, ...row, status: 'ALREADY_RECORDED', message: `Already recorded as ${dup.receiptNumber} (${dup.student.fullName})`, suggestions: [] };
    const suggestions = matchRow(row, [...cands.values()]);
    return { row: i, ...row, status: suggestions.length ? (suggestions[0].score >= 60 && (suggestions.length === 1 || suggestions[0].score - suggestions[1].score >= 20) ? 'LIKELY' : 'POSSIBLE') : 'NO_MATCH', suggestions };
  });
  await audit(prisma, req, 'PAYMENT_MATCH', 'payment', null, null, { rows: rows.length, likely: out.filter((o) => o.status === 'LIKELY').length });
  res.json({ items: out });
}));

// ───────────── Receipt checks ─────────────

const periodOf = async (q: any) => {
  const { tz, today } = await tzNow();
  const toC = (q.to && parseIsoDate(String(q.to))) || today;
  const fromC = (q.from && parseIsoDate(String(q.from))) || toCalendarDate(new Date(zonedTimeToUtc(toC, tz).getTime() - 30 * 864e5), tz);
  return { from: zonedTimeToUtc(fromC, tz), to: endOfDayUtc(toC, tz), fromIso: isoDate(fromC), toIso: isoDate(toC) };
};

r.get('/receipt-checks', can('finance:manage', 'audit:read'), ah(async (req, res) => {
  const p = await periodOf(req.query);
  const out = await receiptChecks(p.from, p.to);
  res.json({ from: p.fromIso, to: p.toIso, period: `${ddmmyyyy(p.fromIso)} to ${ddmmyyyy(p.toIso)}`, ...out });
}));

// ───────────── Expenses ─────────────

const expenseInput = z.object({
  spentOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), category: z.enum(EXPENSE_CATEGORY_KEYS), amount: z.coerce.number().positive().max(10_000_000),
  payee: z.string().trim().min(2).max(120), mode: z.enum(EXPENSE_MODES), reference: z.string().trim().max(60).nullable().optional(), description: z.string().trim().min(3).max(1000),
});
const canEditExpense = (req: Request, e: { createdById: string }) => e.createdById === req.user!.id || userCan(req, 'finance:manage');

r.get('/expenses', can('finance:read'), ah(async (req, res) => {
  const q = z.object({ status: z.string().optional(), category: z.string().optional(), from: z.string().optional(), to: z.string().optional(), format: z.enum(['json', 'xlsx', 'pdf']).default('json') }).parse(req.query);
  const where: Prisma.ExpenseWhereInput = { ...(q.status && { status: q.status }), ...(q.category && { category: q.category }), ...((q.from || q.to) && { spentOn: { ...(q.from && { gte: q.from }), ...(q.to && { lte: q.to }) } }) };
  const items = await prisma.expense.findMany({ where, orderBy: [{ spentOn: 'desc' }, { number: 'desc' }], take: 1000 });
  const users = await prisma.user.findMany({ where: { id: { in: [...new Set(items.flatMap((e) => [e.createdById, e.approvedById].filter(Boolean) as string[]))] } }, select: { id: true, name: true } });
  const nm = (id: string | null) => users.find((u) => u.id === id)?.name ?? '';
  if (q.format !== 'json') {
    await audit(prisma, req, 'REPORT_EXPORT', 'report', 'expenses', null, { ...q });
    return sendTable(res, q.format, {
      filename: `expenses-${q.from ?? 'all'}`, title: 'Expenses', subtitle: q.from || q.to ? `${q.from ? ddmmyyyy(q.from) : '…'} to ${q.to ? ddmmyyyy(q.to) : '…'}` : 'All dates',
      rows: items.map((e) => ({ Number: e.number, Date: e.spentOn, Category: EXPENSE_CATEGORIES[e.category as keyof typeof EXPENSE_CATEGORIES] ?? e.category, Payee: e.payee, Amount: Number(e.amount), Mode: e.mode, Reference: e.reference ?? '', Description: e.description, Status: e.status, 'Entered by': nm(e.createdById), 'Approved by': nm(e.approvedById), 'Approved at': e.approvedAt ? e.approvedAt.toISOString().slice(0, 10) : '' })),
    });
  }
  const totals = Object.entries(items.filter((e) => e.status === 'APPROVED').reduce<Record<string, number>>((a, e) => ((a[e.category] = money((a[e.category] ?? 0) + Number(e.amount))), a), {})).map(([category, total]) => ({ category, label: EXPENSE_CATEGORIES[category as keyof typeof EXPENSE_CATEGORIES] ?? category, total }));
  res.json({ items: items.map((e) => ({ ...e, amount: Number(e.amount), createdBy: nm(e.createdById), approvedBy: nm(e.approvedById), canEdit: e.status === 'DRAFT' && canEditExpense(req, e) })), totals });
}));

r.post('/expenses/check', can('finance:collect', 'finance:manage'), ah(async (req, res) => {
  const d = expenseInput.extend({ id: z.string().optional() }).parse(req.body);
  res.json({ flags: await expenseFlags(d) });
}));

r.post('/expenses', can('finance:collect', 'finance:manage'), ah(async (req, res) => {
  const d = expenseInput.parse(req.body);
  const e = await atomic(async (tx) => {
    const number = await nextNumber('expense:{year}', 'EXP-{YYYY}-#####', tx);
    const e = await tx.expense.create({ data: { ...d, reference: d.reference ?? null, number, createdById: req.user!.id } });
    await audit(tx, req, 'CREATE', 'expense', e.id, null, e);
    return e;
  });
  res.status(201).json(e);
}));

r.patch('/expenses/:id', can('finance:collect', 'finance:manage'), ah(async (req, res) => {
  const before = await prisma.expense.findUnique({ where: { id: req.params.id } });
  if (!before) throw notFound('Expense not found');
  if (before.status !== 'DRAFT') throw badRequest('Only draft expenses can be changed.');
  if (!canEditExpense(req, before)) throw forbidden('Only the person who entered it or a Finance Manager can change this expense.');
  const d = expenseInput.partial().parse(req.body);
  const e = await prisma.expense.update({ where: { id: before.id }, data: d });
  await audit(prisma, req, 'UPDATE', 'expense', e.id, before, e);
  res.json(e);
}));

r.delete('/expenses/:id', can('finance:collect', 'finance:manage'), ah(async (req, res) => {
  const before = await prisma.expense.findUnique({ where: { id: req.params.id } });
  if (!before) throw notFound('Expense not found');
  if (before.status !== 'DRAFT') throw badRequest('Only draft expenses can be deleted.');
  if (!canEditExpense(req, before)) throw forbidden('Only the person who entered it or a Finance Manager can delete this expense.');
  await prisma.expense.delete({ where: { id: before.id } });
  await audit(prisma, req, 'DELETE', 'expense', before.id, before, null);
  res.json({ ok: true });
}));

r.post('/expenses/:id/submit', can('finance:collect', 'finance:manage'), ah(async (req, res) => {
  const { confirmFlags } = z.object({ confirmFlags: z.boolean().optional() }).parse(req.body ?? {});
  const e = await prisma.expense.findUnique({ where: { id: req.params.id } });
  if (!e) throw notFound('Expense not found');
  if (e.status !== 'DRAFT') throw badRequest('This expense has already been submitted.');
  if (!canEditExpense(req, e)) throw forbidden('Only the person who entered it or a Finance Manager can submit this expense.');
  const flags = await expenseFlags({ ...e, amount: Number(e.amount) });
  if (flags.length && !confirmFlags) throw badRequest(`${flags.length} thing(s) to check before submitting.`, { flags, needsConfirmation: true });
  const updated = await atomic(async (tx) => {
    await tx.lock(`expense:${e.id}`);
    const cur = await tx.expense.findUniqueOrThrow({ where: { id: e.id } });
    if (cur.status !== 'DRAFT') throw badRequest('This expense has already been submitted.');
    const cat = EXPENSE_CATEGORIES[e.category as keyof typeof EXPENSE_CATEGORIES] ?? e.category;
    const ap = await createApproval(tx, {
      type: 'EXPENSE', entityType: 'expense', entityId: e.id, requestedById: req.user!.id, amount: Number(e.amount),
      title: `Expense ${e.number} — ${cat} — ${e.payee}`,
      payload: { number: e.number, date: ddmmyyyy(e.spentOn), category: cat, payee: e.payee, mode: e.mode, reference: e.reference, description: e.description, flagged: flags },
    });
    const u = await tx.expense.update({ where: { id: e.id }, data: { status: 'SUBMITTED', approvalRequestId: ap.id, flags, returnedNote: null } });
    await audit(tx, req, 'SUBMIT', 'expense', e.id, { status: 'DRAFT' }, { status: 'SUBMITTED', approvalId: ap.id, flags });
    return u;
  });
  res.json(updated);
}));

export default r;
