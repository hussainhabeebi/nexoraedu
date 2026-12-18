-- AI assistant phase (client document §7 and §8): one assistant on every screen that answers plain-language
-- questions from data the person may see, plus the HR policy pages / staff handbook it points to (§5 Policy help).
-- ADDITIVE ONLY: two new tables, triggers and draft handbook templates (unpublished, for HR to review).

-- CreateTable
CREATE TABLE "assistant_queries" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "question" TEXT NOT NULL,
    "page" TEXT,
    "intent" TEXT NOT NULL,
    "answerable" BOOLEAN NOT NULL DEFAULT true,
    "plan" JSONB NOT NULL DEFAULT '{}',
    "summary" TEXT,
    "helpful" BOOLEAN,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "assistant_queries_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "policy_pages" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "slug" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "category" TEXT NOT NULL DEFAULT 'General',
    "body" TEXT NOT NULL,
    "published" BOOLEAN NOT NULL DEFAULT false,
    "version" INTEGER NOT NULL DEFAULT 1,
    "updatedById" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateIndex
CREATE INDEX "assistant_queries_userId_createdAt_idx" ON "assistant_queries"("userId", "createdAt");
CREATE INDEX "assistant_queries_createdAt_idx" ON "assistant_queries"("createdAt");
CREATE UNIQUE INDEX "policy_pages_slug_key" ON "policy_pages"("slug");

-- The assistant's answers stay traceable: a logged question, its intent and the plan it used cannot be changed
-- or deleted; only the asker's "helpful?" feedback can be set.
CREATE TRIGGER "assistant_queries_no_delete" BEFORE DELETE ON "assistant_queries"
BEGIN SELECT RAISE(ABORT, 'Assistant questions are kept for the audit trail'); END;
CREATE TRIGGER "assistant_queries_fixed" BEFORE UPDATE ON "assistant_queries"
WHEN NEW."userId" IS NOT OLD."userId" OR NEW."question" IS NOT OLD."question" OR NEW."intent" IS NOT OLD."intent" OR NEW."plan" IS NOT OLD."plan" OR NEW."summary" IS NOT OLD."summary" OR NEW."answerable" IS NOT OLD."answerable" OR NEW."createdAt" IS NOT OLD."createdAt"
BEGIN SELECT RAISE(ABORT, 'A logged assistant answer cannot be changed'); END;

-- Starter handbook pages: UNPUBLISHED templates. HR edits them to the academy's real policy before publishing;
-- the assistant only uses published pages.
INSERT INTO "policy_pages" ("id", "slug", "title", "category", "body", "published", "version", "updatedById", "createdAt", "updatedAt") VALUES
('cmw7ai0policy0leave000001', 'leave', 'Leave', 'Leave and attendance', 'TEMPLATE — HR to review and edit before publishing.

How to apply: open "My leave & attendance" and choose "Apply for leave". Apply at least two days ahead for casual and earned leave. Sick leave can be applied up to 7 days after it was taken.

Leave types: casual leave, sick leave and earned leave are paid up to the yearly allowance shown on your page. Leave beyond the allowance, and unpaid leave, is loss of pay.

Approval: every request goes to your approver in the approval queue. Teachers: HR arranges cover for your classes.

Cancelling: you can cancel a request that is waiting, or approved leave that has not started.', 0, 1, NULL, '2026-12-18T00:00:00.000+00:00', '2026-12-18T00:00:00.000+00:00'),
('cmw7ai0policy0attendance1', 'attendance', 'Attendance and check-in', 'Leave and attendance', 'TEMPLATE — HR to review and edit before publishing.

Check in every working day with the QR code at the check-in point, or manually for online classes.

Teachers count as late when they check in after their first class of the day plus the grace minutes. Other staff count as late after the office start time plus the grace minutes.

A working day without a check-in or approved leave counts as a missed check-in and may be loss of pay. If a check-in is wrong, tell HR the same week.', 0, 1, NULL, '2026-12-18T00:00:00.000+00:00', '2026-12-18T00:00:00.000+00:00'),
('cmw7ai0policy0payroll0001', 'salary-and-payroll', 'Salary and payroll', 'Pay', 'TEMPLATE — HR to review and edit before publishing.

Salaries are prepared once a month. HR sends the month''s attendance and leave days to Finance; Finance prepares the salary sheet; Admin approves it.

Loss of pay is calculated as the monthly salary divided by the working days of the month, for each loss-of-pay day.

Questions about your salary go to HR or Finance, not through the assistant.', 0, 1, NULL, '2026-12-18T00:00:00.000+00:00', '2026-12-18T00:00:00.000+00:00'),
('cmw7ai0policy0conduct0001', 'code-of-conduct', 'Code of conduct', 'General', 'TEMPLATE — HR to write the academy''s code of conduct here before publishing.

Suggested sections: working hours and punctuality, dress code, behaviour with students and parents, use of student data and devices, social media, complaints and grievances.', 0, 1, NULL, '2026-12-18T00:00:00.000+00:00', '2026-12-18T00:00:00.000+00:00')
ON CONFLICT DO NOTHING;
