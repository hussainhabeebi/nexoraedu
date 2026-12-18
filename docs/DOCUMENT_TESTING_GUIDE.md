# Nexora Academy portal — manual setup and test guide

This guide covers the client document "Centralized Management Portal, Advanced AI-Integrated Update" (16-12-2026).
Part A lists what someone has to do by hand. Part B is a test script, section by section, so the team can confirm
that every item in the document works on https://nexoraed.com.

Use **made-up students, leads, applicants and phone numbers** for testing. Never use real student or parent
data, and never paste keys or passwords into a chat or a document.

---

## Part A — Things to complete manually

| # | Task | Who | Where |
|---|------|-----|-------|
| A1 | **Data-privacy review** of AI use on student and staff data (§7, §8). Use the checklist in Part C. Until it is signed off, keep the three AI-on-personal-data switches off. | Management + a privacy lead | Offline, then Settings |
| A2 | After A1 is signed off, a **Super Administrator** turns on only the features that were approved: Settings → Academics "AI summaries of student remarks"; Settings → CRM "AI summaries of call notes"; Settings → Recruitment "AI screening of CVs". | Super Admin | Settings |
| A3 | **Text messages (SMS).** Choose a provider. MSG91 suits India because of DLT; Twilio is the other option. Register the sender and template on DLT. Then add these to the Cloudflare Worker `nexoraedu` (Settings → Variables and Secrets):<br>• Plain variable `SMS_PROVIDER` = `msg91` or `twilio`<br>• For MSG91, secrets `MSG91_AUTH_KEY` and `MSG91_TEMPLATE_ID`. The template needs one variable, `##message##`.<br>• For Twilio, secrets `TWILIO_ACCOUNT_SID` and `TWILIO_AUTH_TOKEN`, plus `TWILIO_FROM` or `TWILIO_MESSAGING_SERVICE_SID`.<br>Then redeploy. To send fee reminders by text, add `SMS` to Settings → Finance → reminder channels. | Owner / IT | Cloudflare dashboard |
| A4 | **WhatsApp chatbot** is in test mode. To go live: Settings → WhatsApp AI Chatbot, turn test mode off. Do this only after testing with the test numbers. | Owner decision | Settings |
| A5 | **Policy pages.** HR replaces the text of the four TEMPLATE handbook pages (Leave, Attendance and check-in, Salary and payroll, Code of conduct) with the academy's real policy, then publishes them. The assistant only uses published pages. | HR | Policies & handbook |
| A6 | **First job openings.** HR creates openings, sets them to Open and ticks "Show on the careers page". | HR | Recruitment |
| A7 | **Check-in points.** Print the QR code for each point. Optionally set each point's location ("Set location" while standing there). Decide whether to record locations: Settings → Check-in review → "Record the phone's location". **Tell staff before turning this on.** | Admin | Check-in → QR check-in points |
| A8 | **Required document types.** Mark which document types are mandatory, so the "missing documents" list is right. Run Administration → Documents → "Check older uploads" until nothing is left, so older files get the readability check. | Admin | Settings → Masters; Administration |
| A9 | **HR basics.** Set working days, office start time, leave allowances and holidays. Create HR records for existing staff ("Create missing records"). Enter salaries; only people with payroll permission see them. | HR / Finance | Staff, leave & payroll |
| A10 | **Thresholds to review after one term.** Settings → Advanced flags (students at risk) and Settings → Check-in review. Adjust them once real data shows which flags were useful. This is the "after one term of real data" step in phase 7. | Management | Settings |
| A11 | **Accounts for real staff**, with the right roles (Users & roles). Each person activates their account through the e-mailed link. | Admin | Users & roles |

---

## Part B — Test script

### Before you start

1. Create one **test user for each role** in Users & roles, with made-up names and e-mails you can receive:
   - Admin
   - Management
   - Sales manager and Counsellor
   - Finance manager and Accounts
   - Academic manager and Faculty
   - Exam officer
   - HR manager
2. Create a test **course, batch, timetable** and two or three **made-up students**.
3. Work from a phone for the Faculty screens, because they are meant to be used on a phone.
4. After each step, check **Audit logs** (Super Admin or Management). The action should be listed with your name.

Mark each line ✅ or ❌. For any ❌, note the screen, the role and what happened.

### 1. Common standards (§8) — check these on every screen you open
- [ ] Dates show as DD-MM-YYYY, and times are India time.
- [ ] Excel and PDF exports carry the Nexora logo (for example Reports → any report → Excel / PDF).
- [ ] The screen is usable on a phone.
- [ ] Each create, edit, approval and export appears in Audit logs.
- [ ] Each role sees only the menu items it should. Try Faculty against Admin.

### 2. Faculty (§2)
| Module | Test | Expected |
|---|---|---|
| Teacher check-in | As Faculty, scan a point's QR with the phone camera, then tap "Check in here". The next day, check in manually for an online class. | Shows "Checked in"; the method shows QR or Manual. |
| Unusual check-ins (AI flag) | As Faculty, check in manually "offline, without the QR" three days in a row, or check in at an unusual hour. As Admin, open Check-in → **For review**. | The check-in is listed with the reason. "It's fine" or "Follow up" (which needs a note) saves once with your name. |
| Location (optional) | Turn on Settings → Check-in review → record location. Set a point's location. Check in by QR from somewhere else. | A notice appears on the check-in page. Admin sees "QR scanned … km from …". |
| Student attendance | Mark attendance for a class. Try to edit it after 24 hours. | The edit needs Admin approval and appears in Approvals. |
| Below-75% report and early alert | Attendance report. | Students below 75% are listed, and students trending towards 75% are flagged separately. |
| Class recordings | Add a recording link and press "Suggest summary". | A summary and tags are suggested; you can edit them before saving. |
| Lesson plans | Create a plan and press "Draft with AI". | A draft plan appears for you to edit. |
| Daily work update | Draft the update from the day's attendance and plan, then submit it. | The draft is editable, and submitting saves it. |
| Practicals | Get suggested exercises and viva questions. | Suggestions only; nothing is saved until you save. |
| Assignments | Draft a brief and rubric. Leave a submission late or missing. | The draft appears, and late or missing submissions are flagged. |
| Class activities | Get suggested activities for a topic. | Suggestions appear. |
| Student remarks | Add remarks as Faculty, then open them as Counsellor. | The Counsellor can read but not write. The AI summary works only after A2. |
| Internal marks | Download the template, fill it with one outlier and one blank, and upload it. Submit it, then approve it as Admin. | Outliers and missing entries are flagged in Draft. It reads Submitted and then Approved, with the approver and time. |
| Teacher dashboard | Open the Dashboard as Faculty. | Shows today's classes, pending attendance and daily update, assignments due and marks status. |

### 3. Sales (§3)
- [ ] Upload an Excel or CSV of made-up leads that includes one duplicate. Phone numbers and names are cleaned, and the duplicate is detected.
- [ ] Assign the leads to callers (Admin can reassign in bulk).
- [ ] As a caller, the call queue is ordered by lead score and best time to call. Log an outcome and a note: the stage and the suggested next follow-up date update.
- [ ] Draft an email with AI and review it before sending. It is sent, stored against the lead with the date and sender, and includes an unsubscribe link.
- [ ] Send a text from an approved template. It is **sent** only after A3; before that it shows "not set up". A number on the opt-out list is skipped.
- [ ] The call-note summary and objection tag (fee, loan, distance) work after A2.
- [ ] Sales report: calls, connected, follow-ups and conversions per caller, plus the weekly summary.

### 4. Administration (§4)
- [ ] Approval queue: marks, leave and edits after lock all appear in one list. It is sorted by urgency and shows the previous submission. Only Admin can approve, and the approver and time are stored.
- [ ] Ask a report question in plain English, for example "students below 75% in BVoc". The answer shows the filters and data used.
- [ ] Documents: a student with a missing mandatory document is listed. Upload a **small, low-resolution photo**: it appears under "Possibly unreadable".
- [ ] Settings: a clash between batch and teacher assignments is flagged (Administration → Clashes).
- [ ] Notifications: drafted reminders to teachers; repeated alerts are grouped into a daily digest.
- [ ] Audit log: many edits after hours show under Unusual activity.

### 5. HR (§5)
- [ ] Staff records: missing documents, and contracts nearing expiry, are flagged.
- [ ] Attendance comes from check-in, with repeated late arrivals and missed check-ins flagged.
- [ ] Leave: apply as Faculty, then approve in Approvals (by someone else). The balance updates, unusual patterns are flagged, and HR assigns a cover teacher from the suggested free slots.
- [ ] Recruitment:
  - [ ] Publish an opening. It shows on https://nexoraed.com/careers.
  - [ ] Apply with a made-up CV and consent.
  - [ ] HR sees the rule match. The AI suggestion appears only after A2.
  - [ ] Move the applicant through the stages. Rejecting needs a reason. The history shows names.
  - [ ] Schedule an interview, draft the invite (template or AI wording), edit it, tick "I have read this", then send or record it.
  - [ ] Mark the applicant Hired. As Admin, use **Create staff account**: an activation e-mail arrives and an HR record exists.
- [ ] Policy help: ask the assistant "how do I apply for leave?". It answers from the **published** policy page and links to it.
- [ ] Payroll inputs: HR sends the month to Finance, and the totals are checked first.
- [ ] As Faculty, you see only your own record. HR and Admin see everyone. Salary is visible only with payroll permission, and every view is in the audit log.

### 6. Finance (§6)
- [ ] Fee plan with instalments; likely late payers are flagged.
- [ ] Fee follow-up:
  - [ ] Shows the due list and the best time to contact.
  - [ ] You can draft a reminder, review it and send it.
  - [ ] You can record a promised date; a broken promise is flagged.
  - [ ] The follow-up history is summarised.
- [ ] Education loans: move one loan through every stage (documents pending → submitted → under review → sanctioned → disbursed, and one to rejected). The date of each change is stored. A loan stuck too long is flagged. You can draft a bank follow-up.
- [ ] EMI:
  - [ ] Record a payment by cash, UPI, bank or cheque against the right EMI.
  - [ ] A numbered receipt with the logo is created automatically, and the due balance updates.
  - [ ] The PDF downloads.
  - [ ] Cancelling a receipt needs Admin approval, and the receipt stays on record.
- [ ] Bank credits are matched to the right student or EMI, and mismatches are flagged.
- [ ] Receipt checks flag missing or duplicate receipts.
- [ ] Expenses: enter and approve them; a duplicate or unusual entry is flagged.
- [ ] Payroll: Finance prepares the salary sheet from HR data, errors are checked, Admin approves, and it is marked paid.
- [ ] Ask "fee dues for BVoc this month" in Reports or the assistant.
- [ ] Send fee reminders by e-mail. By SMS this works only after A3, with SMS added to the reminder channels.

### 7. One platform (§7)
- [ ] One login; each role sees only its modules.
- [ ] Open the same student from Sales (as a lead), Faculty, Finance and Admin: it is the same record.
- [ ] Assistant (the button on every screen):
  - [ ] As Faculty, ask about fees: it refuses, or answers only within Faculty's own access.
  - [ ] As Finance, ask "loans pending for Calicut": it answers and shows the data used.
- [ ] A lead confirmed as admitted becomes a student used everywhere.
- [ ] Faculty check-in feeds HR attendance, and HR feeds the Finance salary sheet.

### 8. Advanced flags (phase 7)
- [ ] Reports → **Students at risk** lists students with two or more signals: low or falling attendance, fees overdue, or low or missing internal marks. Each row says why.
- [ ] Change the thresholds in Settings → Advanced flags, and the list changes.

---

## Part C — Data-privacy review checklist (for A1)

Record the answers, then file them with the review date and the names of the reviewers.

1. **What is sent to the AI (Anthropic, model Claude Haiku):**
   - remark text, without the student's name or ID;
   - call-note text;
   - CV text, with the name, e-mail addresses and phone numbers masked;
   - assistant questions, with contacts masked. The assistant never receives records, only report, column and page names.
   - Teaching drafts send only syllabus topics.
2. **What is never sent:** amounts, documents or files, student lists, and contact details.
3. **Legal basis and notice:** students and parents are told that AI assists staff. Applicants agree on the careers form, and staff are told about location capture.
4. **Retention:** the AI provider's data-retention terms on your account, and how long the portal keeps logs.
5. **Access:** only the roles listed in the document see each feature, and every AI use is in the audit log.
6. **Human decision:** in every feature, a named person makes the decision. Check this in the test script above.
7. **Who may switch the features on:** only the Super Administrator, after sign-off. Each switch is audit-logged.

Sign-off: reviewer name, role, date, and which features are approved.
