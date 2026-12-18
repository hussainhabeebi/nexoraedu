import { prisma } from './prisma';

export const DEFAULT_SETTINGS = {
  academy: {
    name: 'Nexora Academy',
    tagline: 'Skills that shape tomorrow',
    email: 'info@nexoraed.com',
    phone: '+91 90000 00000',
    whatsapp: '+919000000000',
    address: 'Nexora Academy, Kerala, India',
    logoUrl: '',
    currency: 'INR',
    /** IANA time zone for business dates (due dates, overdue days, reminders, receipts). Decision P6 pending. */
    timeZone: 'Asia/Kolkata',
  },
  ids: { student: 'NXA-{YYYY}-#####', lead: 'LD-{YY}{MM}-#####', application: 'APP-{YYYY}-#####', invoice: 'INV-{YYYY}-######', receipt: 'RCP-{YYYY}-######', certificate: 'NXC-{YYYY}-#####' },
  /**
   * sessionTimeoutMin: sign out after this many idle minutes; 0 = never (owner decision 2026-11-11, default).
   * mfaRequired: ask privileged roles for an authenticator code at every sign-in (and make them enrol one).
   * Off by default (owner decision 2026-11-10); a Super Administrator can switch it on in Settings → Security.
   */
  security: { sessionTimeoutMin: 0, passwordMinLength: 10, maxFailedLogins: 5, lockMinutes: 15, activationHours: 72, mfaRequired: false },
  /** aiLeadDataEnabled: AI summaries of call notes (lead data). Off until the data-privacy review is done (client document §8). */
  crm: { autoAssign: 'round_robin', inactivityDays: 3, aiLeadDataEnabled: false },
  /**
   * dueDayOfMonth: every NEW fee plan's installments fall due on this day of each month (academy zone), the first
   *   one on the first such day on or after the plan's start date. null = legacy policy (admission/start day).
   *   Existing plans keep their stored due dates.
   * reminderDaysBefore: automatic reminders this many days before the due date (10th → 5th and 8th), plus the due day.
   * overdueEveryDays: overdue reminders from the day after the due date (11th), then every N days until paid.
   * remindGuardians: also remind the student's parents / guardians; reminderChannels: channels tried for each recipient.
   * reminderMaxAttempts: delivery attempts per reminder (failed ones are retried with back-off).
   * reminderDaysAfter: legacy setting, no longer used.
   */
  finance: {
    discountApprovalLimit: 5000, monthlyTarget: 1000000, dueDayOfMonth: 10 as number | null,
    reminderDaysBefore: [5, 2], reminderDaysAfter: [1, 7], overdueEveryDays: 7, overdueMaxDays: 120,
    remindGuardians: true, reminderChannels: ['IN_APP', 'WHATSAPP', 'EMAIL'] as string[], reminderMaxAttempts: 3,
  },
  /**
   * WhatsApp AI chatbot (Chatwoot inbox, Anthropic Claude). OFF by default; only Admins / Super Admins change it
   * (Settings → WhatsApp AI Chatbot). The model and the safety rules are fixed in code (services/chatbot).
   */
  chatbot: {
    enabled: false,
    systemPrompt: `You are the WhatsApp assistant of Nexora Academy. You help people who enquire about our courses.

- Be warm, polite and brief, like a helpful counsellor on WhatsApp.
- Answer questions about courses, duration, fees, batches, eligibility and how to apply, using only the academy facts and knowledge you are given.
- Gently find out the person's name, the course they are interested in, their qualification and their city, one question at a time, when it fits the conversation.
- Encourage them to apply online or to visit or call the academy.`,
    knowledge: '',
    maxBotReplies: 8,
    /** Cost safeguard: at most this many AI calls per day (academy calendar); then conversations go to staff. */
    dailyAiLimit: 300,
    /**
     * Test mode (default ON): AI replies go only to testNumbers (normalised, max 5); every other enquiry is handled by
     * staff exactly as when the bot is off. Going live (testMode false) needs an explicit confirmation in the admin page.
     */
    testMode: true,
    testNumbers: [] as string[],
    handoverKeywords: ['human', 'agent', 'counsellor', 'counselor', 'staff', 'call me', 'talk to someone', 'complaint', 'refund'] as string[],
    handoverMessage: 'Thank you! I have passed your message to our counsellor, who will reply to you here shortly.',
  },
  /** attendanceEarlyWarningMargin: points above the threshold within which a falling attendance is flagged early. */
  /** aiStudentDataEnabled: AI summaries that read student data (remarks). Off until the data-privacy review is done (client document §8). */
  academics: { attendanceThreshold: 75, attendanceEditWindowHours: 24, attendanceEarlyWarningMargin: 5, aiStudentDataEnabled: false },
  /**
   * HR (client document §5). workDays: 0 = Sunday … 6 = Saturday. officeStart: check-in time for staff without a
   * class that day (teachers are late against their first class). leaveAllowances: paid days per leave year, which
   * starts in leaveYearStartMonth (1 = January). holidays: academy holidays, "YYYY-MM-DD".
   */
  hr: {
    workDays: [1, 2, 3, 4, 5, 6] as number[], officeStart: '09:30', lateGraceMinutes: 10, leaveYearStartMonth: 1,
    leaveAllowances: { CASUAL: 12, SICK: 12, EARNED: 15 } as Record<string, number>, holidays: [] as string[],
    contractAlertDays: 30, lateFlagCount: 3, missedFlagCount: 2,
  },
  /**
   * AI assistant on every screen (client document §7). The AI receives only the question and the names of the
   * reports, pages and policy pages the person may use — never records. hourlyLimitPerUser / dailyLimit cap cost.
   */
  assistant: { enabled: true, hourlyLimitPerUser: 30, dailyLimit: 1000 },
  /**
   * Check-in review (Faculty module 2). captureLocation: ask the phone for its location at check-in (off by default;
   * staff are told on the page). Times are "HH:MM" in the academy zone. unusualMinutes: how far from a person's usual
   * check-in time counts as unusual. defaultRadiusM: allowed distance from a check-in point that has no radius.
   */
  /**
   * Advanced flags (phase 7). Students at risk: flagged when at least atRiskMinSignals of these hold — attendance
   * below atRiskAttendance %, attendance down atRiskAttendanceDrop points in 14 days, fees overdue more than
   * atRiskOverdueDays, internal marks below atRiskMarksPct %, or two missed assessments. Tune after a term of data.
   */
  insights: { atRiskAttendance: 75, atRiskAttendanceDrop: 15, atRiskOverdueDays: 30, atRiskMarksPct: 40, atRiskMinSignals: 2 },
  checkin: { captureLocation: false, earliestTime: '06:30', latestTime: '20:00', unusualMinutes: 90, defaultRadiusM: 300, manualRepeatCount: 3 },
  /**
   * Recruitment (client document §5). careersPageEnabled: the public careers page and application form.
   * aiCvScreeningEnabled: AI reads applicants' CV text (contact details masked) to suggest a fit. Off until the
   * data-privacy review is done (§8); only a Super Administrator can change it. The rule-based match is always on.
   */
  recruitment: { careersPageEnabled: true, aiCvScreeningEnabled: false },
  exams: { minAttendanceForExam: 0, requireFeesCleared: false, gradeScale: [
    { min: 90, grade: 'A+' }, { min: 80, grade: 'A' }, { min: 70, grade: 'B+' }, { min: 60, grade: 'B' }, { min: 50, grade: 'C' }, { min: 40, grade: 'D' }, { min: 0, grade: 'F' },
  ] },
};
export type Settings = typeof DEFAULT_SETTINGS;

let cache: { at: number; v: Settings } | null = null;

export async function getSettings(): Promise<Settings> {
  if (cache && Date.now() - cache.at < 10_000) return cache.v;
  const rows = await prisma.setting.findMany({ where: { key: { in: Object.keys(DEFAULT_SETTINGS) } } });
  const v: any = structuredClone(DEFAULT_SETTINGS);
  for (const r of rows) v[r.key] = { ...v[r.key], ...(r.value as object) };
  cache = { at: Date.now(), v };
  return v;
}
export function invalidateSettings() {
  cache = null;
}
