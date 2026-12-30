/**
 * Built-in education template library.
 *
 * Ready-to-submit WhatsApp templates for an academy. Bodies use Meta's {{1}}, {{2}}… placeholders;
 * `params` suggests which broadcast variable fills each one, so importing a template pre-fills the
 * broadcast wizard. Imported templates start as DRAFT. "Submit to WhatsApp" sends them to Meta for approval; the
 * result arrives on the Meta webhook or with the next "Sync from WhatsApp".
 */
export interface LibraryTemplate {
  key: string;
  group: 'Admissions' | 'Fees' | 'Exams & results' | 'Classes' | 'Events' | 'Engagement';
  title: string;
  name: string;
  category: 'MARKETING' | 'UTILITY';
  headerType: 'NONE' | 'TEXT' | 'IMAGE' | 'VIDEO' | 'DOCUMENT';
  header?: string;
  body: string;
  footer?: string;
  buttons?: { type: 'QUICK_REPLY' | 'URL' | 'PHONE_NUMBER'; text: string; /** page of this site a URL button opens */ path?: string }[];
  /** Suggested value for each {{n}} — broadcast variables in {{curly}} form */
  params: string[];
  /** Visual theme for the slide preview */
  theme: { from: string; to: string; emoji: string };
  useCase: string;
}

export const TEMPLATE_LIBRARY: LibraryTemplate[] = [
  // ── Admissions ──
  {
    key: 'admission_open', group: 'Admissions', title: 'Admissions open', name: 'nx_admission_open', category: 'MARKETING', headerType: 'IMAGE',
    body: 'Hi {{1}} 👋\n\nAdmissions are now open for *{{2}}* at {{3}}! 🎓\n\n✅ Industry-ready curriculum\n✅ Placement assistance\n✅ Flexible batches\n\nSeats are limited — reply *YES* to book a free counselling session.',
    footer: 'Reply STOP to unsubscribe', buttons: [{ type: 'QUICK_REPLY', text: 'Yes, call me' }, { type: 'QUICK_REPLY', text: 'Send brochure' }],
    params: ['{{firstName}}', '{{course}}', '{{academy}}'], theme: { from: '#4f46e5', to: '#9333ea', emoji: '🎓' }, useCase: 'Announce a new intake to fresh and nurtured leads.',
  },
  {
    key: 'enquiry_thanks', group: 'Admissions', title: 'Thanks for your enquiry', name: 'nx_enquiry_thanks', category: 'UTILITY', headerType: 'NONE',
    body: 'Hi {{1}}, thank you for your interest in *{{2}}* at {{3}}. Your counselor {{4}} will contact you shortly. Reply here anytime with your questions.',
    params: ['{{firstName}}', '{{course}}', '{{academy}}', '{{owner}}'], theme: { from: '#0ea5e9', to: '#4f46e5', emoji: '🙏' }, useCase: 'Instant acknowledgement after a website or walk-in enquiry.',
  },
  {
    key: 'counselling_invite', group: 'Admissions', title: 'Free counselling session', name: 'nx_counselling_invite', category: 'MARKETING', headerType: 'TEXT', header: 'Free career counselling',
    body: 'Hi {{1}}, confused about the right course? 🤔\n\nBook a *free 1:1 counselling session* with {{2}} and get a personalised learning roadmap for {{3}}.\n\nReply with a convenient day and time.',
    buttons: [{ type: 'QUICK_REPLY', text: 'Book a slot' }], params: ['{{firstName}}', '{{owner}}', '{{course}}'], theme: { from: '#14b8a6', to: '#0ea5e9', emoji: '🧭' }, useCase: 'Re-engage interested leads who have not visited yet.',
  },
  {
    key: 'application_pending', group: 'Admissions', title: 'Complete your application', name: 'nx_application_pending', category: 'UTILITY', headerType: 'NONE',
    body: 'Hi {{1}}, your application for *{{2}}* is almost done! Please upload the pending documents to confirm your seat. Need help? Just reply to this message.',
    buttons: [{ type: 'URL', text: 'Complete application', path: '/track' }], params: ['{{firstName}}', '{{course}}'], theme: { from: '#f59e0b', to: '#ef4444', emoji: '📝' }, useCase: 'Nudge applicants with incomplete forms or documents.',
  },
  {
    key: 'admission_confirmed', group: 'Admissions', title: 'Admission confirmed', name: 'nx_admission_confirmed', category: 'UTILITY', headerType: 'IMAGE',
    body: 'Congratulations {{1}}! 🎉 Your admission to *{{2}}* is confirmed.\n\nStudent ID: *{{3}}*\nBatch: {{4}}\n\nWelcome to the {{5}} family!',
    params: ['{{firstName}}', '{{course}}', '{{code}}', '{{batch}}', '{{academy}}'], theme: { from: '#22c55e', to: '#14b8a6', emoji: '🎉' }, useCase: 'Welcome message for newly admitted students.',
  },
  {
    key: 'scholarship_offer', group: 'Admissions', title: 'Scholarship / early-bird offer', name: 'nx_scholarship_offer', category: 'MARKETING', headerType: 'IMAGE',
    body: 'Hi {{1}}, great news! 🌟 You are eligible for an *early-bird scholarship* on {{2}}. Offer valid till {{3}}.\n\nReply *INTERESTED* to lock it in.',
    footer: 'Reply STOP to unsubscribe', params: ['{{firstName}}', '{{course}}', '{{dueDate}}'], theme: { from: '#eab308', to: '#f97316', emoji: '🌟' }, useCase: 'Time-bound discount to convert warm leads.',
  },

  // ── Fees ──
  {
    key: 'fee_reminder', group: 'Fees', title: 'Fee due reminder', name: 'nx_fee_reminder', category: 'UTILITY', headerType: 'NONE',
    body: 'Dear {{1}}, this is a gentle reminder that a fee of *₹{{2}}* for {{3}} is due on *{{4}}*. Please pay on time to avoid late charges. Ignore if already paid.',
    buttons: [{ type: 'URL', text: 'Pay now', path: '/student/fees' }], params: ['{{firstName}}', '{{dueAmount}}', '{{course}}', '{{dueDate}}'], theme: { from: '#0ea5e9', to: '#22c55e', emoji: '💳' }, useCase: 'Before the due date for students with an open installment.',
  },
  {
    key: 'fee_overdue', group: 'Fees', title: 'Fee overdue', name: 'nx_fee_overdue', category: 'UTILITY', headerType: 'NONE',
    body: 'Dear {{1}}, your fee of *₹{{2}}* (Student ID {{3}}) is now overdue. Please clear it at the earliest or contact the accounts office if you need help.',
    params: ['{{firstName}}', '{{dueAmount}}', '{{code}}'], theme: { from: '#ef4444', to: '#f97316', emoji: '⏰' }, useCase: 'Students in the "Fee overdue" segment.',
  },
  {
    key: 'payment_receipt', group: 'Fees', title: 'Payment received', name: 'nx_payment_received', category: 'UTILITY', headerType: 'DOCUMENT',
    body: 'Hi {{1}}, we have received your payment of *₹{{2}}*. Thank you! Your receipt is attached. Student ID: {{3}}.',
    params: ['{{firstName}}', '{{dueAmount}}', '{{code}}'], theme: { from: '#22c55e', to: '#16a34a', emoji: '🧾' }, useCase: 'Payment confirmation with the PDF receipt as header.',
  },

  // ── Exams & results ──
  {
    key: 'exam_schedule', group: 'Exams & results', title: 'Exam schedule', name: 'nx_exam_schedule', category: 'UTILITY', headerType: 'TEXT', header: '📅 Exam schedule',
    body: 'Hi {{1}}, your *{{2}}* exam for {{3}} is scheduled on *{{4}}*. Please log in to the student portal 15 minutes early. All the best! 👍',
    params: ['{{firstName}}', 'module', '{{batch}}', '{{dueDate}}'], theme: { from: '#6366f1', to: '#0ea5e9', emoji: '📅' }, useCase: 'Notify a batch about an upcoming exam.',
  },
  {
    key: 'hall_ticket', group: 'Exams & results', title: 'Hall ticket ready', name: 'nx_hall_ticket', category: 'UTILITY', headerType: 'DOCUMENT',
    body: 'Hi {{1}}, your hall ticket for *{{2}}* is attached. Carry a printed copy and a valid photo ID to the exam centre.',
    params: ['{{firstName}}', '{{course}}'], theme: { from: '#64748b', to: '#334155', emoji: '🎫' }, useCase: 'Send hall tickets as a PDF header.',
  },
  {
    key: 'result_published', group: 'Exams & results', title: 'Results published', name: 'nx_result_published', category: 'UTILITY', headerType: 'NONE',
    body: 'Hi {{1}}, results for *{{2}}* are out! 📊 Log in to the student portal with ID {{3}} to view your scorecard.',
    buttons: [{ type: 'URL', text: 'View result', path: '/student/results' }], params: ['{{firstName}}', '{{course}}', '{{code}}'], theme: { from: '#8b5cf6', to: '#ec4899', emoji: '📊' }, useCase: 'Result announcement for a batch.',
  },
  {
    key: 'certificate_ready', group: 'Exams & results', title: 'Certificate ready', name: 'nx_certificate_ready', category: 'UTILITY', headerType: 'IMAGE',
    body: 'Congratulations {{1}}! 🏆 Your certificate for *{{2}}* is ready. Download it from the student portal or collect it from the front office.',
    params: ['{{firstName}}', '{{course}}'], theme: { from: '#f59e0b', to: '#eab308', emoji: '🏆' }, useCase: 'Course completion and certificate issue.',
  },

  // ── Classes ──
  {
    key: 'batch_starting', group: 'Classes', title: 'Batch starting soon', name: 'nx_batch_starting', category: 'UTILITY', headerType: 'IMAGE',
    body: 'Hi {{1}}, your batch *{{2}}* for {{3}} starts on *{{4}}*. 🚀 Please bring your ID card and a notebook on day one. See you there!',
    params: ['{{firstName}}', '{{batch}}', '{{course}}', '{{dueDate}}'], theme: { from: '#06b6d4', to: '#3b82f6', emoji: '🚀' }, useCase: 'Orientation reminder before a batch begins.',
  },
  {
    key: 'class_reschedule', group: 'Classes', title: 'Class rescheduled', name: 'nx_class_rescheduled', category: 'UTILITY', headerType: 'NONE',
    body: 'Hi {{1}}, please note: today\'s class for *{{2}}* has been rescheduled to *{{3}}*. Sorry for the inconvenience.',
    params: ['{{firstName}}', '{{batch}}', 'new date & time'], theme: { from: '#f97316', to: '#ef4444', emoji: '🔁' }, useCase: 'Timetable changes for a batch.',
  },
  {
    key: 'attendance_alert', group: 'Classes', title: 'Low attendance alert', name: 'nx_attendance_alert', category: 'UTILITY', headerType: 'NONE',
    body: 'Dear {{1}}, your attendance in *{{2}}* has dropped below the required level. Regular attendance is needed to be eligible for exams. Please reach out if you need support.',
    params: ['{{firstName}}', '{{course}}'], theme: { from: '#e11d48', to: '#be123c', emoji: '⚠️' }, useCase: 'At-risk students identified by the attendance report.',
  },
  {
    key: 'holiday_notice', group: 'Classes', title: 'Holiday notice', name: 'nx_holiday_notice', category: 'UTILITY', headerType: 'IMAGE',
    body: 'Hi {{1}}, {{2}} will remain closed on *{{3}}* on account of {{4}}. Classes resume as per the regular timetable after that. 🌼',
    params: ['{{firstName}}', '{{academy}}', 'date', 'occasion'], theme: { from: '#10b981', to: '#84cc16', emoji: '🌼' }, useCase: 'Closures and festival greetings.',
  },

  // ── Events ──
  {
    key: 'webinar_invite', group: 'Events', title: 'Free webinar invite', name: 'nx_webinar_invite', category: 'MARKETING', headerType: 'IMAGE',
    body: 'Hi {{1}}! 🎙️ Join our *free live webinar* on "{{2}}" on *{{3}}*. Learn from industry experts and get your questions answered.\n\nReply *JOIN* to get the link.',
    footer: 'Reply STOP to unsubscribe', buttons: [{ type: 'QUICK_REPLY', text: 'Join' }], params: ['{{firstName}}', 'topic', 'date & time'], theme: { from: '#7c3aed', to: '#2563eb', emoji: '🎙️' }, useCase: 'Top-of-funnel events for the whole lead base.',
  },
  {
    key: 'demo_class', group: 'Events', title: 'Free demo class', name: 'nx_demo_class', category: 'MARKETING', headerType: 'VIDEO',
    body: 'Hi {{1}}, experience {{2}} before you join! 🎬 Attend a *free demo class* on {{3}} at our campus. Reply *DEMO* to reserve your seat.',
    params: ['{{firstName}}', '{{course}}', 'date & time'], theme: { from: '#db2777', to: '#9333ea', emoji: '🎬' }, useCase: 'Convert counselled leads with a trial class.',
  },
  {
    key: 'parent_meeting', group: 'Events', title: 'Parent–teacher meeting', name: 'nx_parent_meeting', category: 'UTILITY', headerType: 'NONE',
    body: 'Dear Parent, a parent–teacher meeting for *{{1}}* ({{2}}) is scheduled on *{{3}}*. Your presence is highly appreciated.',
    params: ['{{name}}', '{{batch}}', 'date & time'], theme: { from: '#0f766e', to: '#0369a1', emoji: '👨‍👩‍👧' }, useCase: 'Guardian communication for a batch.',
  },
  {
    key: 'placement_drive', group: 'Events', title: 'Placement drive', name: 'nx_placement_drive', category: 'MARKETING', headerType: 'IMAGE',
    body: 'Hi {{1}}, 💼 a *placement drive* with {{2}} is happening on *{{3}}*. Eligible students from {{4}} can register by replying *REGISTER*.',
    params: ['{{firstName}}', 'company', 'date', '{{course}}'], theme: { from: '#1d4ed8', to: '#0891b2', emoji: '💼' }, useCase: 'Placement and internship announcements.',
  },

  // ── Engagement ──
  {
    key: 'festival_greeting', group: 'Engagement', title: 'Festival greeting', name: 'nx_festival_greeting', category: 'MARKETING', headerType: 'IMAGE',
    body: 'Dear {{1}}, Team {{3}} wishes you and your family a very happy {{2}}! ✨',
    params: ['{{firstName}}', 'festival', '{{academy}}'], theme: { from: '#f43f5e', to: '#f59e0b', emoji: '✨' }, useCase: 'Seasonal greetings to keep the brand top of mind.',
  },
  {
    key: 'feedback_request', group: 'Engagement', title: 'Feedback request', name: 'nx_feedback_request', category: 'MARKETING', headerType: 'NONE',
    body: 'Hi {{1}}, how is your learning experience with *{{2}}* so far? ⭐ Rate us from 1 to 5 by replying to this message — your feedback helps us improve.',
    buttons: [{ type: 'QUICK_REPLY', text: '5 ⭐ Excellent' }, { type: 'QUICK_REPLY', text: '3 ⭐ Okay' }], params: ['{{firstName}}', '{{course}}'], theme: { from: '#eab308', to: '#22c55e', emoji: '⭐' }, useCase: 'Mid-course satisfaction check.',
  },
  {
    key: 'referral_program', group: 'Engagement', title: 'Refer a friend', name: 'nx_referral_program', category: 'MARKETING', headerType: 'IMAGE',
    body: 'Hi {{1}}, love learning at {{2}}? 💙 Refer a friend and you both get *exclusive rewards* when they enrol. Just reply with your friend\'s name and number!',
    footer: 'Reply STOP to unsubscribe', params: ['{{firstName}}', '{{academy}}'], theme: { from: '#2563eb', to: '#7c3aed', emoji: '🤝' }, useCase: 'Word-of-mouth growth from current students.',
  },
  {
    key: 'reengage_lead', group: 'Engagement', title: 'Re-engage a cold lead', name: 'nx_reengage_lead', category: 'MARKETING', headerType: 'NONE',
    body: 'Hi {{1}}, we noticed you were exploring *{{2}}* with us. Still interested? New batches start soon and {{3}} is happy to help you choose. Reply *YES* to reconnect.',
    footer: 'Reply STOP to unsubscribe', params: ['{{firstName}}', '{{course}}', '{{owner}}'], theme: { from: '#475569', to: '#4f46e5', emoji: '💬' }, useCase: 'Leads with no activity for a few weeks.',
  },
];

export const LIBRARY_GROUPS = [...new Set(TEMPLATE_LIBRARY.map((t) => t.group))];

export const libraryParamCount = (body: string) => {
  const n = [...body.matchAll(/\{\{\s*(\d+)\s*\}\}/g)].map((m) => Number(m[1]));
  return n.length ? Math.max(...n) : 0;
};
