-- Deleting a student (admin): the student is marked deleted and hidden everywhere, not erased, because their
-- enrollment, fee-reminder, notification and history rows are kept for audit by design. Additive only.
ALTER TABLE "students" ADD COLUMN "deletedAt" DATETIME;
ALTER TABLE "students" ADD COLUMN "deletedById" TEXT;
ALTER TABLE "students" ADD COLUMN "deletedReason" TEXT;
CREATE INDEX "students_deletedAt_idx" ON "students"("deletedAt");
