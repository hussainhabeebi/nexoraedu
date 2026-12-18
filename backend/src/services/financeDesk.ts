/**
 * Finance phase (client document §6). Every check here is a plain rule that shows its reasons. Nothing here changes
 * an amount ("AI never changes an amount. It only flags, matches and drafts"): matches and flags are suggestions,
 * and payments are recorded only when a person confirms them through the normal payment flow.
 */
import { prisma } from '../lib/prisma';
import { money } from '../lib/util';
import { ddmmyyyy } from '../lib/exportFormats';
import { endOfDayUtc, parseIsoDate } from '../lib/caldate';

// ───────────── Education loans ─────────────

export const LOAN_STAGES = {
  DOCUMENTS_PENDING: { label: 'Documents pending', next: 'Follow up with the student; list the missing items', stuckDays: 7 },
  SUBMITTED: { label: 'Submitted', next: 'Wait for the bank; set a follow-up date', stuckDays: 7 },
  UNDER_REVIEW: { label: 'Under review', next: 'Follow up with the bank if the stage does not change', stuckDays: 14 },
  SANCTIONED: { label: 'Sanctioned', next: 'Confirm the disbursement date and amount', stuckDays: 7 },
  DISBURSED: { label: 'Disbursed', next: 'Record the payment and generate the receipt', stuckDays: null },
  REJECTED: { label: 'Rejected', next: 'Tell the student; discuss another bank or a fee plan', stuckDays: null },
} as const;
export type LoanStage = keyof typeof LOAN_STAGES;
export const LOAN_STAGE_KEYS = Object.keys(LOAN_STAGES) as [LoanStage, ...LoanStage[]];
export const FINAL_STAGES: LoanStage[] = ['DISBURSED', 'REJECTED'];
export const DEFAULT_LOAN_DOCUMENTS = ['Admission letter', 'Fee structure', 'Student ID proof (Aadhaar)', 'Student PAN card', 'Co-applicant ID and PAN', 'Co-applicant income proof', 'Bank statements (6 months)', 'Mark sheets', 'Passport-size photos'];

type LoanDoc = { name: string; received: boolean };
export const loanDocs = (v: unknown): LoanDoc[] => (Array.isArray(v) ? v.filter((d: any) => d && typeof d.name === 'string').map((d: any) => ({ name: String(d.name), received: !!d.received })) : []);

export function loanView(l: { stage: string; stageChangedAt: Date; documents: unknown; followUpAt: Date | null }, now = Date.now()) {
  const st = LOAN_STAGES[l.stage as LoanStage];
  const days = Math.floor((now - l.stageChangedAt.getTime()) / 864e5);
  const missing = loanDocs(l.documents).filter((d) => !d.received).map((d) => d.name);
  const stuck = !!st?.stuckDays && days >= st.stuckDays;
  const reasons: string[] = [];
  if (stuck) reasons.push(`${days} days in "${st.label}" (limit ${st.stuckDays})`);
  if (l.followUpAt && l.followUpAt.getTime() < now && !FINAL_STAGES.includes(l.stage as LoanStage)) reasons.push('Follow-up date has passed');
  return { stageLabel: st?.label ?? l.stage, nextAction: st?.next ?? '', daysInStage: days, stuck, missing, flags: reasons };
}

/** Plain bank follow-up text for staff to review and send from their own email (no data leaves the portal here). */
export function bankFollowUpDraft(l: { bank: string; branch: string | null; applicationRef: string | null; amountRequested: unknown; stage: string; stageChangedAt: Date; student: { fullName: string; studentCode: string; course?: { name: string } | null } }, sender: string) {
  const v = loanView({ ...l, documents: [], followUpAt: null });
  const subject = `Education loan ${l.applicationRef ? `${l.applicationRef} ` : ''}— ${l.student.fullName} — status request`;
  const ask = l.stage === 'SANCTIONED' ? 'Could you please confirm the disbursement date and the amount to be paid to Nexora Academy?' : l.stage === 'SUBMITTED' ? 'Could you please confirm that the application has been received and let us know if anything else is needed?' : 'Could you please share the current status and let us know if any further documents are required?';
  const body = [
    `Dear Sir/Madam,`, '',
    `We are writing about the education loan application for our student ${l.student.fullName} (${l.student.studentCode})${l.student.course ? `, ${l.student.course.name}` : ''}, for ₹${money(Number(l.amountRequested)).toLocaleString('en-IN')}${l.applicationRef ? `, reference ${l.applicationRef}` : ''}, at ${l.bank}${l.branch ? `, ${l.branch}` : ''}.`,
    `The application has been "${v.stageLabel}" since ${ddmmyyyy(l.stageChangedAt.toISOString().slice(0, 10))} (${v.daysInStage} days).`, '',
    ask, '', 'Thank you,', sender, 'Accounts, Nexora Academy',
  ].join('\n');
  return { subject, body };
}

// ───────────── Fee follow-up and late-payer risk ─────────────

export const FOLLOW_UP_OUTCOMES = {
  PROMISED: { label: 'Promised to pay', connected: true },
  TALKED: { label: 'Talked, no date yet', connected: true },
  ALREADY_PAID: { label: 'Says already paid', connected: true },
  DISPUTE: { label: 'Disputes the amount', connected: true },
  NO_ANSWER: { label: 'No answer', connected: false },
  WRONG_NUMBER: { label: 'Wrong number', connected: false },
} as const;
export type FollowUpOutcome = keyof typeof FOLLOW_UP_OUTCOMES;
export const FOLLOW_UP_KEYS = Object.keys(FOLLOW_UP_OUTCOMES) as [FollowUpOutcome, ...FollowUpOutcome[]];

type Promise_ = { promisedDate: string | null; promisedAmount: unknown; createdAt: Date };
type Pay = { amount: unknown; paidAt: Date; status: string };

/** Was a promise kept? KEPT = paid at least the promised amount (or anything, if no amount) by the date + 1 day. */
export function promiseStatus(p: Promise_, payments: Pay[], todayIso: string, tz = 'Asia/Kolkata') {
  const c = p.promisedDate ? parseIsoDate(p.promisedDate) : null;
  if (!c) return null;
  const until = endOfDayUtc(c, tz).getTime() + 864e5;
  const paid = payments.filter((x) => x.status !== 'CANCELLED' && x.paidAt.getTime() >= p.createdAt.getTime() && x.paidAt.getTime() <= until).reduce((s, x) => s + Number(x.amount), 0);
  const need = p.promisedAmount != null ? Number(p.promisedAmount) : 0.01;
  if (paid + 0.001 >= need) return 'KEPT' as const;
  return p.promisedDate! < todayIso ? ('BROKEN' as const) : ('OPEN' as const);
}

/**
 * Late-payer risk, from the student's own record only: earlier instalments paid late, how overdue they are now,
 * broken promises, part-payments and unanswered follow-up calls. HIGH ≥ 50, MEDIUM ≥ 25.
 */
export function lateRisk(p: { paidLate: number; paidTotal: number; overdueDays: number; brokenPromises: number; partial: boolean; unansweredInARow: number }) {
  const reasons: string[] = [];
  let score = 0;
  if (p.paidTotal >= 2 && p.paidLate / p.paidTotal >= 0.5) { score += 25; reasons.push(`${p.paidLate} of ${p.paidTotal} earlier instalments paid late`); }
  else if (p.paidLate >= 1) { score += 10; reasons.push(`${p.paidLate} earlier instalment${p.paidLate > 1 ? 's' : ''} paid late`); }
  if (p.overdueDays > 30) { score += 30; reasons.push(`Overdue ${p.overdueDays} days`); }
  else if (p.overdueDays > 7) { score += 15; reasons.push(`Overdue ${p.overdueDays} days`); }
  else if (p.overdueDays > 0) { score += 5; reasons.push(`Overdue ${p.overdueDays} day${p.overdueDays > 1 ? 's' : ''}`); }
  if (p.brokenPromises) { score += Math.min(40, p.brokenPromises * 20); reasons.push(`${p.brokenPromises} broken payment promise${p.brokenPromises > 1 ? 's' : ''}`); }
  if (p.partial) { score += 10; reasons.push('Current instalment part-paid'); }
  if (p.unansweredInARow >= 3) { score += 10; reasons.push(`${p.unansweredInARow} unanswered calls in a row`); }
  return { score, level: score >= 50 ? 'HIGH' as const : score >= 25 ? 'MEDIUM' as const : 'LOW' as const, reasons };
}

/** A short history line written from the follow-up records (no AI). */
export function followUpSummary(rows: { outcome: string; createdAt: Date; promisedDate: string | null }[], promises: { status: string | null }[]) {
  if (!rows.length) return 'No fee follow-up recorded yet.';
  const calls = rows.length;
  const answered = rows.filter((r) => (FOLLOW_UP_OUTCOMES as any)[r.outcome]?.connected).length;
  const kept = promises.filter((p) => p.status === 'KEPT').length, broken = promises.filter((p) => p.status === 'BROKEN').length;
  const last = rows[0];
  return `${calls} follow-up${calls > 1 ? 's' : ''}, ${answered} answered. ${kept || broken ? `Promises: ${kept} kept, ${broken} broken. ` : ''}Last: ${(FOLLOW_UP_OUTCOMES as any)[last.outcome]?.label ?? last.outcome} on ${ddmmyyyy(last.createdAt.toISOString().slice(0, 10))}${last.promisedDate ? `, promised for ${ddmmyyyy(last.promisedDate)}` : ''}.`;
}

// ───────────── Matching bank credits to students and instalments ─────────────

export type StatementRow = { date?: string; amount: number; reference?: string; narration?: string };
type Cand = { id: string; studentCode: string; fullName: string; phone: string | null; due: number; open: { id: string; balance: number; dueDate: Date }[] };

const tokens = (s: string) => s.toLowerCase().split(/[^a-z0-9]+/).filter((t) => t.length >= 3);

/** Suggest who paid: student code or phone in the narration, name words, and amounts equal to a due instalment. */
export function matchRow(row: StatementRow, cands: Cand[]) {
  const text = `${row.narration ?? ''} ${row.reference ?? ''}`;
  const lower = text.toLowerCase();
  const digits = text.replace(/\D/g, '');
  const words = new Set(tokens(text));
  const out = [];
  for (const c of cands) {
    if (c.due <= 0) continue;
    const reasons: string[] = [];
    let score = 0;
    if (lower.includes(c.studentCode.toLowerCase())) { score += 60; reasons.push('Student ID in the narration'); }
    const ph = (c.phone ?? '').replace(/\D/g, '').slice(-10);
    if (ph.length === 10 && digits.includes(ph)) { score += 50; reasons.push('Phone number in the narration'); }
    const nameWords = tokens(c.fullName);
    const hits = nameWords.filter((w) => words.has(w)).length;
    if (hits) { score += hits === nameWords.length ? 30 : 15 * hits; reasons.push(hits === nameWords.length ? 'Full name in the narration' : 'Part of the name in the narration'); }
    const inst = c.open.find((i) => Math.abs(i.balance - row.amount) < 0.01);
    if (inst) { score += 20; reasons.push(`Amount equals the instalment due ${ddmmyyyy(inst.dueDate.toISOString().slice(0, 10))}`); }
    else if (Math.abs(c.due - row.amount) < 0.01) { score += 20; reasons.push('Amount equals the total due'); }
    if (row.amount > c.due + 0.01) { score -= 40; reasons.push('More than the amount due'); }
    if (score >= 30 && reasons.some((r) => !r.startsWith('Amount') && !r.startsWith('More'))) out.push({ studentId: c.id, studentCode: c.studentCode, name: c.fullName, due: c.due, installmentId: inst?.id ?? null, score, reasons });
  }
  return out.sort((a, b) => b.score - a.score).slice(0, 3);
}

// ───────────── Receipt checks ─────────────

/** Gaps in the receipt sequence, duplicate references and possible double entries. Read-only. */
export async function receiptChecks(from: Date, to: Date) {
  const pays = await prisma.payment.findMany({ where: { paidAt: { gte: from, lte: to } }, select: { id: true, receiptNumber: true, studentId: true, amount: true, mode: true, reference: true, paidAt: true, status: true, createdAt: true, student: { select: { fullName: true, studentCode: true } } }, orderBy: { receiptNumber: 'asc' } });
  // Sequence gaps per prefix (e.g. RCP-2026-), over the receipts issued in the period.
  const byPrefix = new Map<string, { n: number; num: string }[]>();
  for (const p of pays) {
    const m = /^(.*?)(\d+)$/.exec(p.receiptNumber);
    if (!m) continue;
    const arr = byPrefix.get(m[1]) ?? [];
    arr.push({ n: Number(m[2]), num: p.receiptNumber });
    byPrefix.set(m[1], arr);
  }
  const gaps: { after: string; before: string; missing: number }[] = [];
  for (const [, arr] of byPrefix) {
    arr.sort((a, b) => a.n - b.n);
    for (let i = 1; i < arr.length; i++) if (arr[i].n - arr[i - 1].n > 1) gaps.push({ after: arr[i - 1].num, before: arr[i].num, missing: arr[i].n - arr[i - 1].n - 1 });
  }
  const live = pays.filter((p) => p.status !== 'CANCELLED');
  const refKey = (p: (typeof pays)[number]) => (p.reference ? `${p.mode}:${p.reference.trim().toLowerCase()}` : null);
  const byRef = new Map<string, typeof pays>();
  for (const p of live) { const k = refKey(p); if (k) byRef.set(k, [...(byRef.get(k) ?? []), p]); }
  const view = (p: (typeof pays)[number]) => ({ id: p.id, receiptNumber: p.receiptNumber, student: p.student.fullName, studentCode: p.student.studentCode, amount: Number(p.amount), mode: p.mode, reference: p.reference, paidAt: p.paidAt, status: p.status });
  const duplicateReferences = [...byRef.values()].filter((g) => g.length > 1).map((g) => ({ reference: g[0].reference, mode: g[0].mode, receipts: g.map(view) }));
  const day = (d: Date) => d.toISOString().slice(0, 10);
  const byDay = new Map<string, typeof pays>();
  for (const p of live) { const k = `${p.studentId}:${Number(p.amount).toFixed(2)}:${day(p.paidAt)}`; byDay.set(k, [...(byDay.get(k) ?? []), p]); }
  const possibleDoubleEntries = [...byDay.values()].filter((g) => g.length > 1).map((g) => ({ student: g[0].student.fullName, amount: Number(g[0].amount), receipts: g.map(view) }));
  const cancelled = pays.filter((p) => p.status !== 'POSTED').map(view);
  return { receipts: pays.length, gaps, duplicateReferences, possibleDoubleEntries, cancelled };
}

// ───────────── Expenses ─────────────

export const EXPENSE_CATEGORIES = { RENT: 'Rent', UTILITIES: 'Electricity, water, internet', SALARIES: 'Salaries and honorarium', MARKETING: 'Marketing and advertising', OFFICE: 'Office supplies', TRAVEL: 'Travel', MAINTENANCE: 'Repairs and maintenance', EQUIPMENT: 'Equipment and software', EVENTS: 'Events', BANK: 'Bank charges', OTHER: 'Other' } as const;
export const EXPENSE_CATEGORY_KEYS = Object.keys(EXPENSE_CATEGORIES) as [keyof typeof EXPENSE_CATEGORIES, ...(keyof typeof EXPENSE_CATEGORIES)[]];
export const EXPENSE_MODES = ['CASH', 'UPI', 'BANK_TRANSFER', 'CHEQUE', 'CARD'] as const;

const median = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

/** Duplicate entries (same payee and amount within 7 days, or the same reference) and amounts far above usual. */
export async function expenseFlags(e: { id?: string; spentOn: string; category: string; amount: number; payee: string; reference?: string | null }) {
  const flags: string[] = [];
  const d = new Date(`${e.spentOn}T00:00:00Z`).getTime();
  const near = (n: number) => new Date(d + n * 864e5).toISOString().slice(0, 10);
  const others = await prisma.expense.findMany({ where: { id: { not: e.id ?? '' }, status: { not: 'REJECTED' }, OR: [{ spentOn: { gte: near(-7), lte: near(7) } }, ...(e.reference ? [{ reference: e.reference }] : [])] }, select: { number: true, payee: true, amount: true, reference: true, spentOn: true } });
  for (const o of others) {
    if (e.reference && o.reference && o.reference.trim().toLowerCase() === e.reference.trim().toLowerCase()) flags.push(`Same reference as ${o.number}`);
    else if (o.payee.trim().toLowerCase() === e.payee.trim().toLowerCase() && Math.abs(Number(o.amount) - e.amount) < 0.01) flags.push(`Possible duplicate of ${o.number} (same payee and amount on ${ddmmyyyy(o.spentOn)})`);
  }
  const past = await prisma.expense.findMany({ where: { id: { not: e.id ?? '' }, category: e.category, status: 'APPROVED', spentOn: { gte: near(-180) } }, select: { amount: true } });
  if (past.length >= 5) {
    const m = median(past.map((p) => Number(p.amount)));
    if (m > 0 && e.amount > 3 * m) flags.push(`Unusual amount: more than 3 times the usual ${EXPENSE_CATEGORIES[e.category as keyof typeof EXPENSE_CATEGORIES] ?? e.category} expense (median ₹${Math.round(m).toLocaleString('en-IN')})`);
  }
  return [...new Set(flags)];
}
