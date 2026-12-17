-- Faculty steps 4-7: practicals, assignments and projects, class recordings, class activities, student remarks,
-- internal marks (Draft -> Submitted -> Approved by Admin).
-- ADDITIVE ONLY: new tables, three new columns on assignments, one approval workflow, two role permissions.

-- CreateTable
CREATE TABLE "practicals" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "batchId" TEXT NOT NULL,
    "subjectId" TEXT,
    "title" TEXT NOT NULL,
    "aim" TEXT,
    "instructions" TEXT NOT NULL,
    "vivaQuestions" TEXT,
    "scheduledOn" TEXT,
    "durationMin" INTEGER NOT NULL DEFAULT 120,
    "maxMarks" INTEGER,
    "aiDrafted" BOOLEAN NOT NULL DEFAULT false,
    "createdById" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "practical_records" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "practicalId" TEXT NOT NULL,
    "studentId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "marks" REAL,
    "remarks" TEXT,
    "recordedById" TEXT NOT NULL,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "practical_records_practicalId_fkey" FOREIGN KEY ("practicalId") REFERENCES "practicals" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "class_recordings" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "batchId" TEXT NOT NULL,
    "subjectId" TEXT,
    "sessionId" TEXT,
    "title" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "description" TEXT,
    "recordedOn" TEXT NOT NULL,
    "summary" TEXT,
    "tags" TEXT,
    "aiSummarized" BOOLEAN NOT NULL DEFAULT false,
    "createdById" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "class_activities" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "batchId" TEXT NOT NULL,
    "subjectId" TEXT,
    "sessionId" TEXT,
    "date" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "aiSuggested" BOOLEAN NOT NULL DEFAULT false,
    "createdById" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "student_remarks" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "studentId" TEXT NOT NULL,
    "batchId" TEXT,
    "authorId" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "internal_mark_sheets" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "batchId" TEXT NOT NULL,
    "subjectId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "maxMarks" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "createdById" TEXT NOT NULL,
    "submittedAt" DATETIME,
    "approvalRequestId" TEXT,
    "approvedById" TEXT,
    "approvedAt" DATETIME,
    "returnedNote" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "internal_marks" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "sheetId" TEXT NOT NULL,
    "studentId" TEXT NOT NULL,
    "marks" REAL,
    "absent" BOOLEAN NOT NULL DEFAULT false,
    "remarks" TEXT,
    CONSTRAINT "internal_marks_sheetId_fkey" FOREIGN KEY ("sheetId") REFERENCES "internal_mark_sheets" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- Assignments and projects (additive columns, no table rebuild)
ALTER TABLE "assignments" ADD COLUMN "kind" TEXT NOT NULL DEFAULT 'ASSIGNMENT';
ALTER TABLE "assignments" ADD COLUMN "rubric" TEXT;
ALTER TABLE "assignments" ADD COLUMN "aiDrafted" BOOLEAN NOT NULL DEFAULT false;

-- CreateIndex
CREATE INDEX "practicals_batchId_idx" ON "practicals"("batchId");

-- CreateIndex
CREATE UNIQUE INDEX "practical_records_practicalId_studentId_key" ON "practical_records"("practicalId", "studentId");

-- CreateIndex
CREATE INDEX "class_recordings_batchId_recordedOn_idx" ON "class_recordings"("batchId", "recordedOn");

-- CreateIndex
CREATE INDEX "class_activities_batchId_date_idx" ON "class_activities"("batchId", "date");

-- CreateIndex
CREATE INDEX "student_remarks_studentId_createdAt_idx" ON "student_remarks"("studentId", "createdAt");

-- CreateIndex
CREATE INDEX "internal_mark_sheets_batchId_subjectId_idx" ON "internal_mark_sheets"("batchId", "subjectId");

-- CreateIndex
CREATE INDEX "internal_mark_sheets_status_idx" ON "internal_mark_sheets"("status");

-- CreateIndex
CREATE UNIQUE INDEX "internal_marks_sheetId_studentId_key" ON "internal_marks"("sheetId", "studentId");

-- Student remarks are a record: never edited or deleted.
CREATE TRIGGER "student_remarks_no_update" BEFORE UPDATE ON "student_remarks" BEGIN SELECT RAISE(ABORT, 'Student remarks are kept as written'); END;
CREATE TRIGGER "student_remarks_no_delete" BEFORE DELETE ON "student_remarks" BEGIN SELECT RAISE(ABORT, 'Student remarks are never deleted'); END;
-- Approved internal marks are final.
CREATE TRIGGER "internal_mark_sheets_approved_final" BEFORE UPDATE ON "internal_mark_sheets" WHEN OLD."status" = 'APPROVED' BEGIN SELECT RAISE(ABORT, 'Approved internal marks are final'); END;
CREATE TRIGGER "internal_mark_sheets_no_delete" BEFORE DELETE ON "internal_mark_sheets" WHEN OLD."status" <> 'DRAFT' BEGIN SELECT RAISE(ABORT, 'Only draft mark sheets can be deleted'); END;
CREATE TRIGGER "internal_marks_approved_final_u" BEFORE UPDATE ON "internal_marks" WHEN (SELECT "status" FROM "internal_mark_sheets" WHERE "id" = OLD."sheetId") = 'APPROVED' BEGIN SELECT RAISE(ABORT, 'Approved internal marks are final'); END;
CREATE TRIGGER "internal_marks_approved_final_d" BEFORE DELETE ON "internal_marks" WHEN (SELECT "status" FROM "internal_mark_sheets" WHERE "id" = OLD."sheetId") = 'APPROVED' BEGIN SELECT RAISE(ABORT, 'Approved internal marks are final'); END;

-- Internal marks are approved by Admin (client document, Faculty: "only Admin can move it to the last one").
INSERT INTO "approval_workflows" ("id", "type", "name", "levels", "isActive") VALUES ('wf_internal_marks', 'INTERNAL_MARKS', 'Internal marks approval', '[{"level":1,"role":"admin"}]', 1) ON CONFLICT DO NOTHING;
UPDATE "roles" SET "permissions" = json_insert("permissions", '$[#]', 'approvals:act')
WHERE "key" = 'admin' AND json_valid("permissions") AND NOT EXISTS (SELECT 1 FROM json_each("roles"."permissions") WHERE value = 'approvals:act');
-- Counsellors read student remarks (read-only), for the students they can already see.
UPDATE "roles" SET "permissions" = json_insert("permissions", '$[#]', 'remarks:read')
WHERE "key" = 'counselor' AND json_valid("permissions") AND NOT EXISTS (SELECT 1 FROM json_each("roles"."permissions") WHERE value = 'remarks:read');
