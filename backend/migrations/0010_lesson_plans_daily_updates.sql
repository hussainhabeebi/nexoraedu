-- Faculty step 3: lesson plans (per batch and subject) and daily work updates (one per teacher per day).
-- ADDITIVE ONLY: three new tables. Daily updates are kept as a record (never deleted).

CREATE TABLE "lesson_plans" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "batchId" TEXT NOT NULL,
    "subjectId" TEXT NOT NULL,
    "moduleId" TEXT,
    "teacherId" TEXT NOT NULL,
    "topic" TEXT NOT NULL,
    "plannedDate" TEXT,
    "durationMin" INTEGER NOT NULL DEFAULT 60,
    "objectives" TEXT,
    "plan" TEXT NOT NULL,
    "resources" TEXT,
    "homework" TEXT,
    "status" TEXT NOT NULL DEFAULT 'PLANNED',
    "taughtOn" TEXT,
    "aiDrafted" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);
CREATE TABLE "daily_updates" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "teacherId" TEXT NOT NULL,
    "date" TEXT NOT NULL,
    "summary" TEXT,
    "submittedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);
CREATE TABLE "daily_update_items" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "updateId" TEXT NOT NULL,
    "batchId" TEXT NOT NULL,
    "subjectId" TEXT,
    "sessionId" TEXT,
    "lessonPlanId" TEXT,
    "workDone" TEXT NOT NULL,
    "present" INTEGER,
    "total" INTEGER,
    CONSTRAINT "daily_update_items_updateId_fkey" FOREIGN KEY ("updateId") REFERENCES "daily_updates" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "daily_update_items_lessonPlanId_fkey" FOREIGN KEY ("lessonPlanId") REFERENCES "lesson_plans" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE INDEX "lesson_plans_batchId_subjectId_idx" ON "lesson_plans"("batchId", "subjectId");
CREATE INDEX "lesson_plans_teacherId_plannedDate_idx" ON "lesson_plans"("teacherId", "plannedDate");
CREATE INDEX "daily_updates_date_idx" ON "daily_updates"("date");
CREATE UNIQUE INDEX "daily_updates_teacherId_date_key" ON "daily_updates"("teacherId", "date");
CREATE INDEX "daily_update_items_updateId_idx" ON "daily_update_items"("updateId");
CREATE INDEX "daily_update_items_batchId_idx" ON "daily_update_items"("batchId");

CREATE TRIGGER "daily_updates_no_delete" BEFORE DELETE ON "daily_updates" BEGIN SELECT RAISE(ABORT, 'Daily updates are never deleted (work record)'); END;
