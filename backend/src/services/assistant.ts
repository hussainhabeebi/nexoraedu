/**
 * AI assistant on every screen (client document §7, governed by §8).
 *
 * The AI never sees records. For a question it receives only: the question (with phone numbers, e-mail addresses
 * and ID numbers masked), today's date, and the NAMES of what the person may use — their reports and columns, the
 * pages their role can open, and the titles of published policy pages. It returns a plan; the server carries it out
 * with the person's own permissions:
 *   REPORT    run that report under the user's permissions and scope, filter and sort on the server
 *   POLICY    answer from the published handbook text only (no personal data) and link the policy page
 *   NAVIGATE  point to a page the user can open
 * Every answer shows what it used and is logged (assistant_queries + audit log).
 */
import * as z from 'zod/v4';
import type { Request } from 'express';
import { aiSuggest } from './teachingAi';
import { applyPlan, FILTER_OPS, REPORT_COLUMNS, type Filter } from './reportAsk';
import { ddmmyyyy } from '../lib/exportFormats';
import { isoDate, parseIsoDate, toCalendarDate } from '../lib/caldate';

export type AppPage = { path: string; label: string; about: string; perm?: string[] };

/** Pages the assistant can point to (mirrors the staff menu); a page is offered only if the user has one of its permissions. */
export const PAGES: AppPage[] = [
  { path: '/staff/dashboard', label: 'Dashboard', about: 'overview of today' },
  { path: '/staff/approvals', label: 'Approvals', about: 'approve or return requests: discounts, refunds, marks, leave, payroll, expenses', perm: ['approvals:act', 'leads:create', 'finance:collect', 'exams:manage', 'students:manage', 'academics:manage'] },
  { path: '/staff/leads', label: 'Leads', about: 'enquiries, add or import leads, assign', perm: ['leads:read'] },
  { path: '/staff/sales', label: 'Sales workspace', about: 'call queue, call outcomes, email and text templates, opt-outs', perm: ['leads:read'] },
  { path: '/staff/follow-ups', label: 'Follow-ups', about: 'lead follow-ups due', perm: ['leads:read'] },
  { path: '/staff/applications', label: 'Applications', about: 'admission applications', perm: ['leads:read', 'students:manage'] },
  { path: '/staff/whatsapp', label: 'WhatsApp inbox', about: 'chat with contacts', perm: ['whatsapp:send'] },
  { path: '/staff/whatsapp/broadcasts', label: 'WhatsApp broadcasts', about: 'bulk WhatsApp campaigns', perm: ['whatsapp:broadcast'] },
  { path: '/staff/students', label: 'Students', about: 'student records, fees tab, documents, guardians', perm: ['students:read', 'students:read_batch', 'students:read_own'] },
  { path: '/staff/documents', label: 'Document verification', about: 'verify student documents', perm: ['documents:verify'] },
  { path: '/staff/finance', label: 'Fees & payments', about: 'record payments, receipts, fee plans, dues, refunds, discounts, reminders', perm: ['finance:read'] },
  { path: '/staff/finance-desk', label: 'Follow-up, loans & expenses', about: 'fee follow-up with promised dates, education loans, expenses, bank credit matching, receipt checks', perm: ['finance:read'] },
  { path: '/staff/courses', label: 'Courses', about: 'courses, subjects, fee components', perm: ['academics:read', 'masters:manage'] },
  { path: '/staff/batches', label: 'Batches', about: 'batches and faculty allocation', perm: ['academics:read'] },
  { path: '/staff/timetable', label: 'Timetable & attendance', about: 'class timetable and marking student attendance', perm: ['academics:read', 'attendance:mark'] },
  { path: '/staff/attendance-report', label: 'Attendance report', about: 'students below the attendance threshold', perm: ['academics:read', 'attendance:mark'] },
  { path: '/staff/lesson-plans', label: 'Lesson plans', about: 'lesson plans', perm: ['academics:read', 'attendance:mark'] },
  { path: '/staff/daily-update', label: 'Daily update', about: "teacher's daily work update", perm: ['attendance:mark', 'academics:manage', 'academics:read'] },
  { path: '/staff/practicals', label: 'Practicals', about: 'practicals and records', perm: ['academics:read', 'attendance:mark'] },
  { path: '/staff/assignments', label: 'Assignments & projects', about: 'assignments, projects, submissions', perm: ['academics:read', 'materials:manage'] },
  { path: '/staff/recordings', label: 'Recordings & activities', about: 'class recordings and activities', perm: ['academics:read', 'attendance:mark'] },
  { path: '/staff/remarks', label: 'Student remarks', about: 'remarks on students', perm: ['attendance:mark', 'academics:manage'] },
  { path: '/staff/internal-marks', label: 'Internal marks', about: 'internal mark sheets', perm: ['academics:read', 'attendance:mark'] },
  { path: '/staff/check-in', label: 'Check-in', about: 'staff check-in by QR or manually' },
  { path: '/staff/my-hr', label: 'My leave & attendance', about: 'apply for leave, leave balance, my attendance, my HR record' },
  { path: '/staff/policies', label: 'Policies & handbook', about: 'HR policies and staff handbook' },
  { path: '/staff/hr', label: 'Staff, leave & payroll', about: 'staff records, staff attendance, leave requests, cover teachers, payroll', perm: ['hr:read', 'hr:manage', 'payroll:read', 'payroll:manage'] },
  { path: '/staff/exams', label: 'Exams', about: 'exams and results', perm: ['exams:read'] },
  { path: '/staff/certificates', label: 'Certificates', about: 'certificates', perm: ['exams:read'] },
  { path: '/staff/administration', label: 'Administration', about: 'approvals overview, clashes, unusual activity, reminders', perm: ['users:manage', 'academics:manage', 'audit:read'] },
  { path: '/staff/reports', label: 'Reports', about: 'all reports with Excel and PDF export', perm: ['reports:read'] },
  { path: '/staff/users', label: 'Users & roles', about: 'user accounts and roles', perm: ['users:read'] },
  { path: '/staff/settings', label: 'Settings', about: 'system settings, approval workflows, templates', perm: ['settings:manage', 'masters:manage', 'notifications:manage'] },
  { path: '/staff/audit', label: 'Audit logs', about: 'audit log', perm: ['audit:read'] },
];

/** Masks phone numbers, e-mail addresses and long ID numbers before a question leaves the server. */
export function redact(q: string) {
  return q
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[email]')
    .replace(/\+?\d[\d -]{8,}\d/g, (m) => (m.replace(/\D/g, '').length >= 10 ? '[number]' : m));
}

export const INTENTS = ['REPORT', 'POLICY', 'NAVIGATE', 'UNANSWERABLE'] as const;
const Plan = z.object({
  intent: z.enum(INTENTS).describe('REPORT: a question about academy data answered by one of the reports. POLICY: a question about rules, leave, attendance, pay or conduct answered by the policy pages. NAVIGATE: how/where to do something in the portal. UNANSWERABLE: none of these'),
  report: z.string().describe('REPORT only: the report key from the list, else empty'),
  from: z.string().describe('REPORT only: start date YYYY-MM-DD; "this week" starts on Monday, "this month" on the 1st'),
  to: z.string().describe('REPORT only: end date YYYY-MM-DD, at most today'),
  filters: z.array(z.object({ column: z.string(), op: z.enum(FILTER_OPS), value: z.string() })).describe('REPORT only: row filters on exact column names; text matching is case-insensitive'),
  sortColumn: z.string().describe('REPORT only: column to sort by, or empty'),
  sortDescending: z.boolean(),
  limit: z.number().int().describe('REPORT only: maximum rows, 0 for all'),
  policySlugs: z.array(z.string()).describe('POLICY only: up to 3 policy page slugs from the list that may answer it'),
  pagePath: z.string().describe('NAVIGATE only: the page path from the list, else empty'),
  explanation: z.string().describe('One or two short sentences in plain English: what will be shown, or for NAVIGATE the steps to follow on that page, or why it cannot be answered'),
});
export type AssistantPlan = z.infer<typeof Plan>;

const SYSTEM = 'You are the help assistant inside the Nexora Academy staff portal. You never see records or personal data. You only decide how a question should be answered: which report to run (with dates and filters), which policy pages to read, or which portal page to open. Use only the keys, columns, slugs and paths you are given. Never invent data, numbers or names.';

export async function planQuestion(question: string, today: string, ctx: { reports: { key: string; title: string; noDates: boolean }[]; pages: AppPage[]; policies: { slug: string; title: string; category: string }[]; page?: string | null }) {
  const reports = ctx.reports.map((r) => `- ${r.key}: ${r.title}${r.noDates ? ' (current, ignores dates)' : ''}; columns: ${(REPORT_COLUMNS[r.key] ?? []).join(' | ')}`).join('\n') || '(none)';
  const pages = ctx.pages.map((p) => `- ${p.path}: ${p.label} — ${p.about}`).join('\n');
  const policies = ctx.policies.map((p) => `- ${p.slug}: ${p.title} (${p.category})`).join('\n') || '(none published)';
  const prompt = `Today is ${today} (Asia/Kolkata). Course names (BVoc, diploma, certificate) appear in the "Course" column; place names may appear in "City" or "Branch".${ctx.page ? `\nThe user is on the page ${ctx.page}.` : ''}\n\nReports this user may run:\n${reports}\n\nPortal pages this user can open:\n${pages}\n\nPublished policy pages:\n${policies}\n\nQuestion: ${redact(question)}`;
  return aiSuggest('assistant plan', Plan, prompt, 900, SYSTEM);
}

const PolicyAnswer = z.object({
  answered: z.boolean().describe('false if the pages do not answer the question'),
  answer: z.string().describe('A short answer (at most 120 words) in plain English, using only the policy text given'),
  sources: z.array(z.string()).describe('Slugs of the pages the answer comes from'),
});

/** Answers from published policy text only (no personal data is sent). */
export async function answerPolicy(question: string, pages: { slug: string; title: string; body: string }[]) {
  const text = pages.map((p) => `### ${p.title} [${p.slug}]\n${p.body.slice(0, 6000)}`).join('\n\n');
  return aiSuggest('assistant policy answer', PolicyAnswer, `Policy pages:\n\n${text}\n\nStaff question: ${redact(question)}\n\nAnswer only from these pages. If they do not answer it, say so and suggest asking HR.`, 700, 'You answer staff questions about the academy\'s HR policies using only the policy text provided. Do not add rules that are not in the text. Do not give legal advice.');
}

/**
 * Runs a report plan with the user's own permissions; the AI never touches the rows. Dates are checked and clamped,
 * filters are applied only on real columns, and the result says exactly what was used.
 */
export async function executeReportPlan(req: Request, plan: { report: string; from: string; to: string; filters: Filter[]; sortColumn: string; sortDescending: boolean; limit: number }, tz: string, maxRows = 500) {
  const { runReport } = await import('../routes/dashboard');
  const today = isoDate(toCalendarDate(new Date(), tz));
  let from = parseIsoDate(plan.from) ? plan.from : isoDate(toCalendarDate(new Date(Date.now() - 30 * 864e5), tz));
  const to = parseIsoDate(plan.to) && plan.to <= today ? plan.to : today;
  if (from > to) from = to;
  const rep = await runReport(req, plan.report, new Date(from), new Date(`${to}T23:59:59`));
  const columns = REPORT_COLUMNS[plan.report] ?? Object.keys(rep.rows[0] ?? {});
  const result = applyPlan(rep.rows, columns, { filters: plan.filters, sortColumn: plan.sortColumn, sortDescending: plan.sortDescending, limit: Math.max(0, Math.min(maxRows, plan.limit || maxRows)) });
  const used = {
    report: plan.report, title: rep.title, period: rep.noDates ? `As of ${ddmmyyyy(today)}` : `${ddmmyyyy(from)} to ${ddmmyyyy(to)}`, from, to,
    filters: result.filters.map((f) => `${f.column} ${f.op.replace('_', ' ')} ${f.value}`), ignoredFilters: result.ignored.map((f) => `${f.column} ${f.op} ${f.value}`),
    sort: plan.sortColumn && columns.includes(plan.sortColumn) ? `${plan.sortColumn} ${plan.sortDescending ? 'high to low' : 'low to high'}` : null,
    rowsInReport: rep.rows.length, rowsMatching: result.total,
  };
  const rows = result.rows.map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => !k.startsWith('_'))));
  return { used, columns, rows, title: rep.title, today };
}

/** Example questions for the people who can answer them. */
export function examplesFor(can: (p: string) => boolean) {
  const ex: string[] = [];
  if (can('academics:read') || can('attendance:mark')) ex.push('Who is below 75% attendance this week?');
  if (can('finance:read')) ex.push('Loans pending for Calicut', 'Fee dues older than 30 days');
  if (can('leads:read')) ex.push('Leads not contacted in the last 3 days');
  if (can('hr:read')) ex.push('Staff who were late more than 3 times this month');
  ex.push('How do I apply for leave?', 'Where do I check in?');
  return ex.slice(0, 5);
}
