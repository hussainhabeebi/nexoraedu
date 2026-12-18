-- Completing the client document (16-12-2026):
--  * Faculty module 2: flag unusual check-in times or locations for Admin review (optional location on check-in,
--    a location and radius per check-in point, and an append-only review record).
--  * Administration: flag possibly unreadable student documents (a file-quality check made when a file is uploaded).
--  * Recruitment: link a hired applicant to the staff account created for them.
--  * Text messages: fee reminder templates can also go by SMS (only when Finance turns SMS on for reminders).
-- ADDITIVE ONLY: new nullable columns, two new tables, triggers; one idempotent template update.

ALTER TABLE "staff_checkins" ADD COLUMN "latitude" REAL;
ALTER TABLE "staff_checkins" ADD COLUMN "longitude" REAL;
ALTER TABLE "staff_checkins" ADD COLUMN "accuracyM" REAL;

ALTER TABLE "checkin_points" ADD COLUMN "latitude" REAL;
ALTER TABLE "checkin_points" ADD COLUMN "longitude" REAL;
ALTER TABLE "checkin_points" ADD COLUMN "radiusM" INTEGER;

ALTER TABLE "job_applicants" ADD COLUMN "hiredUserId" TEXT;

-- CreateTable
CREATE TABLE "checkin_reviews" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "checkInId" TEXT NOT NULL,
    "flags" JSONB NOT NULL DEFAULT '[]',
    "decision" TEXT NOT NULL,
    "note" TEXT,
    "reviewedById" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "checkin_reviews_checkInId_fkey" FOREIGN KEY ("checkInId") REFERENCES "staff_checkins" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "checkin_reviews_checkInId_key" ON "checkin_reviews"("checkInId");
CREATE TRIGGER "checkin_reviews_no_update" BEFORE UPDATE ON "checkin_reviews"
BEGIN SELECT RAISE(ABORT, 'A check-in review is kept as it was made'); END;
CREATE TRIGGER "checkin_reviews_no_delete" BEFORE DELETE ON "checkin_reviews"
BEGIN SELECT RAISE(ABORT, 'A check-in review is kept as it was made'); END;

-- CreateTable
CREATE TABLE "file_checks" (
    "storageName" TEXT NOT NULL PRIMARY KEY,
    "mimeType" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "width" INTEGER,
    "height" INTEGER,
    "flags" JSONB NOT NULL DEFAULT '[]',
    "checkedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- Fee reminders by text message: the templates accept SMS; nothing is sent by SMS unless Finance adds SMS to the
-- reminder channels (Settings → Finance) and an SMS provider is set up.
UPDATE "notification_templates" SET "channels" = json_insert("channels", '$[#]', 'SMS')
WHERE "key" IN ('fee.reminder_upcoming', 'fee.reminder_overdue', 'fee.reminder_upcoming_guardian', 'fee.reminder_overdue_guardian')
  AND json_valid("channels") AND NOT EXISTS (SELECT 1 FROM json_each("notification_templates"."channels") WHERE value = 'SMS');
