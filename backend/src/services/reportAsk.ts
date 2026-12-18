/**
 * Plain-English report questions (client document §4 and §8): "students below 75% in BVoc".
 *
 * The AI never sees any data. It receives only the question, today's date and the list of reports the signed-in
 * person may run (names and column names), and returns which report to run with which date range and filters.
 * The server then runs that report with the person's own permissions and batch scope, applies the filters itself,
 * and returns the rows together with the report, period and filters used — so every answer can be checked.
 */
import * as z from 'zod/v4';
import { aiSuggest } from './teachingAi';

/** Column names per report (what the AI may filter on). */
export const REPORT_COLUMNS: Record<string, string[]> = {
  students: ['ID', 'Name', 'Phone', 'Email', 'Course', 'Batch', 'Status', 'Admitted'],
  'batch-strength': ['Batch', 'Course', 'Status', 'Capacity', 'Enrolled', 'Utilisation'],
  admissions: ['Course', 'Source', 'Admissions'],
  leads: ['Source', 'Status', 'Owner', 'Leads', 'Avg age (days)'],
  funnel: ['Stage', 'Reached', 'Of total'],
  'lost-reasons': ['Status', 'Reason', 'Leads'],
  counselors: ['Counselor', 'Leads', 'Contacts', 'Follow-ups done', 'Follow-ups due', 'Admissions'],
  collections: ['Receipt', 'Date', 'Student', 'ID', 'Mode', 'Reference', 'Amount', 'Status'],
  'discounts-refunds': ['Kind', 'Type', 'Student', 'Amount', 'Reason', 'Status', 'Date'],
  ledger: ['Date', 'ID', 'Student', 'Type', 'Narration', 'Debit', 'Credit'],
  attendance: ['Course', 'Batch', 'ID', 'Student', 'Sessions', 'Attended', '%'],
  'exam-results': ['Exam', 'Type', 'ID', 'Student', 'Marks', 'Total', '%', 'Grade', 'Result', 'Published'],
  'internal-marks': ['Course', 'Batch', 'Subject', 'Assessment', 'Status', 'ID', 'Student', 'Marks', 'Out of', '%'],
  staff: ['Name', 'Username', 'Roles', 'Department', 'Designation', 'Joining date', 'Active', 'Last sign-in'],
  'staff-attendance': ['Staff', 'Days checked in', 'By QR', 'Manual', 'Online classes', 'Offline', 'Checked out'],
  'fee-dues': ['Course', 'Batch', 'ID', 'Student', 'Phone', 'Installments due', 'Amount due', 'Oldest due date', 'Days overdue'],
  'loan-status': ['Course', 'Batch', 'ID', 'Student', 'City', 'Bank', 'Branch', 'Stage', 'Days in stage', 'Requested', 'Sanctioned', 'Missing documents', 'Flags', 'Follow-up'],
  'emi-due': ['Course', 'Batch', 'ID', 'Student', 'Due date', 'Amount', 'Paid', 'Balance', 'Status'],
  'expenses': ['Number', 'Date', 'Category', 'Payee', 'Amount', 'Mode', 'Status', 'Description'],
  'staff-leave': ['Staff', 'Department', 'Type', 'From', 'To', 'Days', 'Status', 'Reason'],
  'students-at-risk': ['Course', 'Batch', 'ID', 'Student', 'Signals', 'Attendance', 'Attendance trend', 'Fees overdue', 'Internal marks', 'Flags'],
  'recruitment-pipeline': ['Opening', 'Department', 'Status', 'Vacancies', 'Applicants', 'Open applicants', 'Applied', 'Screening', 'Shortlisted', 'Interview', 'Offered', 'Hired', 'Rejected', 'Withdrawn'],
  'staff-hr-attendance': ['Staff', 'Department', 'Working days', 'Present', 'Late', 'Paid leave', 'Unpaid leave', 'Missed check-in', 'Flags'],
  'sales-callers': ['Caller', 'New leads', 'Calls made', 'Connected', 'Connect %', 'Interested', 'Follow-ups due', 'Overdue', 'Conversions', 'Messages sent'],
  'documents-pending': ['Course', 'Batch', 'ID', 'Student', 'Missing', 'Awaiting verification', 'Rejected', 'Possibly unreadable'],
};

export const FILTER_OPS = ['equals', 'contains', 'less_than', 'greater_than', 'at_most', 'at_least'] as const;
export type Filter = { column: string; op: (typeof FILTER_OPS)[number]; value: string };

export async function interpretQuestion(question: string, today: string, reports: { key: string; title: string; noDates: boolean }[]) {
  const keys = reports.map((r) => r.key) as [string, ...string[]];
  const Plan = z.object({
    answerable: z.boolean().describe('false if none of the reports can answer the question'),
    report: z.enum(keys),
    from: z.string().describe('Start date YYYY-MM-DD; for "this month" use the first day of the month'),
    to: z.string().describe('End date YYYY-MM-DD, at most today'),
    filters: z.array(z.object({ column: z.string(), op: z.enum(FILTER_OPS), value: z.string() })).describe('Row filters on the report columns; text matching is case-insensitive'),
    sortColumn: z.string().describe('Column to sort by, or an empty string'),
    sortDescending: z.boolean(),
    limit: z.number().int().describe('Maximum rows to show, 0 for all'),
    explanation: z.string().describe('One sentence in plain English: what will be shown'),
  });
  const catalogue = reports.map((r) => `- ${r.key}: ${r.title}${r.noDates ? ' (current, ignores dates)' : ''}; columns: ${(REPORT_COLUMNS[r.key] ?? []).join(' | ')}`).join('\n');
  return aiSuggest('report question', Plan, `Today is ${today} (Asia/Kolkata). The academy's courses include BVoc, diploma and certificate courses; course names appear in the "Course" column.\n\nReports available to this user:\n${catalogue}\n\nQuestion: ${question}\n\nChoose the single best report, the date range, and filters on its exact column names (use "%" for percentages). Do not invent columns.`, 800);
}

const num = (v: unknown) => (typeof v === 'number' ? v : typeof v === 'bigint' ? Number(v) : typeof v === 'string' && v.trim() !== '' && !isNaN(Number(v)) ? Number(v) : null);

/** Applies validated filters, sort and limit on the server (the AI never touches the rows). */
export function applyPlan(rows: Record<string, unknown>[], columns: string[], plan: { filters: Filter[]; sortColumn: string; sortDescending: boolean; limit: number }) {
  const filters = plan.filters.filter((f) => columns.includes(f.column));
  const ignored = plan.filters.filter((f) => !columns.includes(f.column));
  let out = rows.filter((r) => filters.every((f) => {
    const v = r[f.column];
    const n = num(v), fv = num(f.value);
    const s = String(v ?? '').toLowerCase(), q = f.value.toLowerCase();
    switch (f.op) {
      case 'equals': return n != null && fv != null ? n === fv : s === q;
      case 'contains': return s.includes(q);
      case 'less_than': return n != null && fv != null && n < fv;
      case 'greater_than': return n != null && fv != null && n > fv;
      case 'at_most': return n != null && fv != null && n <= fv;
      case 'at_least': return n != null && fv != null && n >= fv;
    }
  }));
  if (plan.sortColumn && columns.includes(plan.sortColumn)) {
    const k = plan.sortColumn, d = plan.sortDescending ? -1 : 1;
    out = [...out].sort((a, b) => { const x = num(a[k]), y = num(b[k]); return (x != null && y != null ? x - y : String(a[k] ?? '').localeCompare(String(b[k] ?? ''))) * d; });
  }
  const total = out.length;
  if (plan.limit > 0) out = out.slice(0, plan.limit);
  return { rows: out, total, filters, ignored };
}
