/** Workflow automation (SRS §5.7): fee reminders, follow-up reminders, inactivity alerts, exam auto-submit. */
import { runSalesMessages } from '../services/sales';
import { prisma } from '../lib/prisma';
import { purgeExpiredRateLimits } from '../lib/rate-store';
import { getSettings } from '../lib/settings';
import { notifyRole, notifyUser } from '../services/notify';
import { runFeeReminders } from '../services/feeReminders';
import { attendanceRiskReport } from '../services/attendanceRisk';
import { finalizeAttempt } from '../routes/portal';
import { runBroadcastWorker } from '../services/broadcast';

const DAY = 864e5;

/** FIN-08 fee reminders: see services/feeReminders.ts (stages, guardians, de-duplication, retries). */
export { runFeeReminders };

/** CRM-08 reminders for due follow-ups (15 min ahead) + CRM-09 inactivity alert to Sales Manager. */
export async function runCrmReminders() {
  const soon = new Date(Date.now() + 15 * 60_000);
  const due = await prisma.followUp.findMany({ where: { status: 'PENDING', reminded: false, dueAt: { lte: soon } }, include: { lead: { select: { id: true, name: true, phone: true } } } });
  for (const f of due) {
    await notifyUser(f.userId, `Follow-up due: ${f.lead.name}`, `${f.mode} ${f.lead.phone} at ${f.dueAt.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}${f.note ? ` — ${f.note}` : ''}`, `/staff/leads/${f.lead.id}`);
    await prisma.followUp.update({ where: { id: f.id }, data: { reminded: true } });
  }
  const s = await getSettings();
  const stale = await prisma.lead.count({ where: { status: { in: ['NEW', 'CONTACTED', 'INTERESTED', 'COUNSELLED'] }, lastActivityAt: { lt: new Date(Date.now() - s.crm.inactivityDays * DAY) } } });
  return { reminders: due.length, stale };
}

export async function runDailyDigest() {
  const s = await getSettings();
  const stale = await prisma.lead.findMany({ where: { status: { in: ['NEW', 'CONTACTED', 'INTERESTED', 'COUNSELLED'] }, lastActivityAt: { lt: new Date(Date.now() - s.crm.inactivityDays * DAY) } }, select: { id: true } });
  if (stale.length) await notifyRole('sales_manager', 'Inactive leads', `${stale.length} lead(s) have had no activity for ${s.crm.inactivityDays}+ days.`, '/staff/leads?inactive=1');
  await attendanceDigest();
}

/**
 * ACD-14 / Faculty step 2: daily attendance alert. Academic Managers get the totals; each teacher gets the counts for
 * the batches they teach (students below the threshold, and students trending toward it), linking to the report.
 */
export async function attendanceDigest() {
  const rep = await attendanceRiskReport(null);
  const t = rep.threshold;
  if (rep.below.length || rep.trending.length) {
    await notifyRole('academic_manager', 'Attendance alert', `${rep.below.length} student(s) below ${t}% and ${rep.trending.length} trending toward ${t}%.`, '/staff/attendance-report');
  }
  const alloc = await prisma.facultyAllocation.findMany({ select: { facultyId: true, batchId: true } });
  const byFaculty = new Map<string, Set<string>>();
  for (const a of alloc) byFaculty.set(a.facultyId, (byFaculty.get(a.facultyId) ?? new Set()).add(a.batchId));
  for (const [facultyId, batches] of byFaculty) {
    const below = rep.below.filter((x) => batches.has(x.batch.id)).length;
    const trending = rep.trending.filter((x) => batches.has(x.batch.id)).length;
    if (below || trending) await notifyUser(facultyId, 'Attendance alert for your batches', `${below} student(s) below ${t}% and ${trending} trending toward ${t}%.`, '/staff/attendance-report');
  }
  return { below: rep.below.length, trending: rep.trending.length };
}

/** EXM-09 auto-submit on timeout. */
export async function runExamSweeper() {
  const open = await prisma.examAttempt.findMany({ where: { status: 'IN_PROGRESS' }, include: { exam: true } });
  let n = 0;
  for (const a of open) {
    const dl = Math.min(a.startedAt.getTime() + a.exam.durationMin * 60_000, a.exam.endAt.getTime());
    if (Date.now() > dl + 30_000) {
      await finalizeAttempt(a.id);
      n++;
    }
  }
  return n;
}

/**
 * Cron Triggers (wrangler.jsonc `triggers.crons`, times in UTC):
 *   * * * * *     exam auto-submit sweeper (EXM-09), WhatsApp broadcast sending (one minute's quota per run), sales emails
 *   *\/5 * * * *  CRM follow-up reminders (CRM-08/09)
 *   30 3 * * *    09:00 India time: fee reminders (FIN-08) and the daily digest
 * Every job is safe to run again (reminders are marked as sent), so a retried or overlapping run sends nothing twice.
 */
export async function runScheduled(cron: string, _at: Date = new Date()) {
  if (process.env.JOBS_ENABLED === 'false') return;
  const safe = async (name: string, fn: () => Promise<unknown>) => {
    try {
      await fn();
    } catch (e) {
      console.error(`[job ${name}]`, e);
    }
  };
  if (cron === '* * * * *') {
    await safe('exam', runExamSweeper);
    await safe('broadcasts', () => runBroadcastWorker());
    await safe('sales-messages', () => runSalesMessages());
  }
  else if (cron === '*/5 * * * *') {
    await safe('crm', runCrmReminders);
    // Fee reminders continue in small batches through the day (bounded work per run), and failed ones are retried.
    await safe('fees', () => runFeeReminders());
  }
  else if (cron === '30 3 * * *') {
    await safe('fees', () => runFeeReminders());
    await safe('digest', runDailyDigest);
    await safe('rate-limits', purgeExpiredRateLimits);
  } else console.warn(`[scheduler] no job for cron "${cron}"`);
}
