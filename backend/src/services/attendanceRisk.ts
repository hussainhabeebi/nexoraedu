/**
 * Faculty step 2: below-threshold report and early warning for attendance (default threshold 75%).
 *
 * The early warning is a transparent rule, not a black box: a student still at or above the threshold is flagged as
 * "trending toward" it when any of these holds, and every flag lists its reasons:
 *   NEXT_ABSENCE  one more absence would take them below the threshold;
 *   RECENT_LOW    attendance over the last RECENT_DAYS days is below the threshold (at least MIN_RECENT classes);
 *   FALLING_NEAR  within `margin` points of the threshold and recent attendance is lower than overall.
 * Students below the threshold get the number of classes in a row they must attend to get back to it.
 * Counts use the student's current batch, sessions that have started and were not cancelled; Present and Late count
 * as attended (the same rule as the existing batch summary).
 */
import { prisma } from '../lib/prisma';
import { getSettings } from '../lib/settings';

export const RECENT_DAYS = 14;
export const MIN_SESSIONS = 3;
export const MIN_RECENT = 3;

export interface Counts { present: number; total: number; recentPresent: number; recentTotal: number }
export type Reason = 'NEXT_ABSENCE' | 'RECENT_LOW' | 'FALLING_NEAR';

const pctOf = (p: number, t: number) => (t ? Math.round((p / t) * 1000) / 10 : null);

/** Pure assessment of one student's counts (unit-tested). */
export function assess(c: Counts, threshold: number, margin: number) {
  const percentage = pctOf(c.present, c.total);
  const recentPercentage = pctOf(c.recentPresent, c.recentTotal);
  if (percentage == null || c.total < MIN_SESSIONS) return { percentage, recentPercentage, status: 'INSUFFICIENT' as const, reasons: [] as Reason[], classesToRecover: 0 };
  if (percentage < threshold) {
    // Smallest k with (present + k) / (total + k) >= threshold / 100.
    const k = threshold >= 100 ? Infinity : Math.max(0, Math.ceil((threshold * c.total - 100 * c.present) / (100 - threshold)));
    return { percentage, recentPercentage, status: 'BELOW' as const, reasons: [] as Reason[], classesToRecover: Number.isFinite(k) ? k : null };
  }
  const reasons: Reason[] = [];
  if ((c.present / (c.total + 1)) * 100 < threshold) reasons.push('NEXT_ABSENCE');
  if (recentPercentage != null && c.recentTotal >= MIN_RECENT && recentPercentage < threshold) reasons.push('RECENT_LOW');
  if (percentage < threshold + margin && recentPercentage != null && c.recentTotal >= MIN_RECENT && recentPercentage < percentage) reasons.push('FALLING_NEAR');
  return { percentage, recentPercentage, status: reasons.length ? ('TRENDING' as const) : ('OK' as const), reasons, classesToRecover: 0 };
}

export const REASON_TEXT: Record<Reason, string> = {
  NEXT_ABSENCE: 'One more absence takes them below the threshold',
  RECENT_LOW: `Below the threshold over the last ${RECENT_DAYS} days`,
  FALLING_NEAR: 'Close to the threshold and falling',
};

/**
 * Report for the given batches (null = all running batches). Only active students (Admitted / Active) are listed.
 */
export async function attendanceRiskReport(batchIds: string[] | null, now = new Date()) {
  const s = await getSettings();
  const threshold = s.academics.attendanceThreshold;
  const margin = s.academics.attendanceEarlyWarningMargin ?? 5;
  const batches = await prisma.batch.findMany({
    where: { ...(batchIds ? { id: { in: batchIds } } : {}), status: { in: ['PLANNED', 'RUNNING'] } },
    select: { id: true, code: true, name: true },
    orderBy: { code: 'asc' },
  });
  const ids = batches.map((b) => b.id);
  const recentFrom = new Date(now.getTime() - RECENT_DAYS * 864e5);
  const [students, rows] = await Promise.all([
    prisma.student.findMany({ where: { batchId: { in: ids }, status: { in: ['ADMITTED', 'ACTIVE'] } }, select: { id: true, studentCode: true, fullName: true, batchId: true }, orderBy: { fullName: 'asc' } }),
    prisma.attendance.findMany({
      where: { session: { batchId: { in: ids }, cancelled: false, startsAt: { lte: now } } },
      select: { studentId: true, status: true, session: { select: { batchId: true, startsAt: true } } },
    }),
  ]);
  const counts = new Map<string, Counts>();
  const studentBatch = new Map(students.map((x) => [x.id, x.batchId]));
  for (const r of rows) {
    if (studentBatch.get(r.studentId) !== r.session.batchId) continue; // only the student's current batch
    const c = counts.get(r.studentId) ?? { present: 0, total: 0, recentPresent: 0, recentTotal: 0 };
    const attended = r.status === 'PRESENT' || r.status === 'LATE';
    c.total++;
    if (attended) c.present++;
    if (r.session.startsAt >= recentFrom) {
      c.recentTotal++;
      if (attended) c.recentPresent++;
    }
    counts.set(r.studentId, c);
  }
  const batchOf = new Map(batches.map((b) => [b.id, b]));
  const assessed = students.map((st) => {
    const c = counts.get(st.id) ?? { present: 0, total: 0, recentPresent: 0, recentTotal: 0 };
    const a = assess(c, threshold, margin);
    const b = batchOf.get(st.batchId!)!;
    return { studentId: st.id, studentCode: st.studentCode, name: st.fullName, batch: { id: b.id, code: b.code, name: b.name }, ...c, ...a, reasonText: a.reasons.map((r) => REASON_TEXT[r]) };
  });
  const below = assessed.filter((x) => x.status === 'BELOW').sort((a, b) => (a.percentage ?? 0) - (b.percentage ?? 0));
  const trending = assessed.filter((x) => x.status === 'TRENDING').sort((a, b) => (a.percentage ?? 0) - (b.percentage ?? 0));
  return {
    threshold, margin, recentDays: RECENT_DAYS, minSessions: MIN_SESSIONS,
    batches,
    summary: { students: assessed.length, below: below.length, trending: trending.length, ok: assessed.filter((x) => x.status === 'OK').length, insufficient: assessed.filter((x) => x.status === 'INSUFFICIENT').length },
    byBatch: batches.map((b) => ({ ...b, students: assessed.filter((x) => x.batch.id === b.id).length, below: below.filter((x) => x.batch.id === b.id).length, trending: trending.filter((x) => x.batch.id === b.id).length })),
    below, trending,
  };
}
