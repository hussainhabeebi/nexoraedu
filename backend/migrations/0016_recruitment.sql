-- Recruitment phase (client document §5 HR, "Recruitment — Openings, applicants, interview stages — AI: Screen CVs
-- against the job description; draft interview invites"; governed by §8: AI only flags and suggests, HR decides).
-- ADDITIVE ONLY: four new tables and triggers. No existing table or row is changed.

-- CreateTable
CREATE TABLE "job_openings" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "title" TEXT NOT NULL,
    "department" TEXT,
    "location" TEXT,
    "employmentType" TEXT NOT NULL DEFAULT 'FULL_TIME',
    "description" TEXT NOT NULL,
    "requirements" JSONB NOT NULL DEFAULT '[]',
    "niceToHave" JSONB NOT NULL DEFAULT '[]',
    "minExperienceYears" REAL NOT NULL DEFAULT 0,
    "vacancies" INTEGER NOT NULL DEFAULT 1,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "published" BOOLEAN NOT NULL DEFAULT false,
    "closesOn" TEXT,
    "createdById" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "job_applicants" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "openingId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "email" TEXT,
    "phone" TEXT,
    "phoneNormalized" TEXT,
    "experienceYears" REAL,
    "currentRole" TEXT,
    "skills" TEXT,
    "cvText" TEXT,
    "coverNote" TEXT,
    "cvFile" TEXT,
    "cvFileName" TEXT,
    "source" TEXT NOT NULL DEFAULT 'CAREERS',
    "consentAt" DATETIME,
    "stage" TEXT NOT NULL DEFAULT 'APPLIED',
    "stageChangedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "screening" JSONB NOT NULL DEFAULT '{}',
    "notes" TEXT,
    "createdById" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "job_applicants_openingId_fkey" FOREIGN KEY ("openingId") REFERENCES "job_openings" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "applicant_stage_changes" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "applicantId" TEXT NOT NULL,
    "fromStage" TEXT,
    "toStage" TEXT NOT NULL,
    "note" TEXT,
    "byId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "applicant_stage_changes_applicantId_fkey" FOREIGN KEY ("applicantId") REFERENCES "job_applicants" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "applicant_interviews" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "applicantId" TEXT NOT NULL,
    "round" INTEGER NOT NULL DEFAULT 1,
    "scheduledAt" DATETIME NOT NULL,
    "durationMin" INTEGER NOT NULL DEFAULT 30,
    "mode" TEXT NOT NULL DEFAULT 'IN_PERSON',
    "location" TEXT,
    "interviewers" JSONB NOT NULL DEFAULT '[]',
    "status" TEXT NOT NULL DEFAULT 'SCHEDULED',
    "feedback" TEXT,
    "rating" INTEGER,
    "recommendation" TEXT,
    "inviteSubject" TEXT,
    "inviteBody" TEXT,
    "inviteSource" TEXT,
    "inviteSentAt" DATETIME,
    "inviteSentById" TEXT,
    "inviteChannel" TEXT,
    "createdById" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "applicant_interviews_applicantId_fkey" FOREIGN KEY ("applicantId") REFERENCES "job_applicants" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateIndex
CREATE INDEX "job_openings_status_published_idx" ON "job_openings"("status", "published");
CREATE INDEX "job_applicants_openingId_stage_idx" ON "job_applicants"("openingId", "stage");
CREATE INDEX "job_applicants_phoneNormalized_idx" ON "job_applicants"("phoneNormalized");
CREATE INDEX "applicant_stage_changes_applicantId_createdAt_idx" ON "applicant_stage_changes"("applicantId", "createdAt");
CREATE INDEX "applicant_interviews_applicantId_idx" ON "applicant_interviews"("applicantId");
CREATE INDEX "applicant_interviews_scheduledAt_idx" ON "applicant_interviews"("scheduledAt");

-- Every stage decision is made by a named person and kept: the history cannot be changed or deleted.
CREATE TRIGGER "applicant_stage_changes_no_update" BEFORE UPDATE ON "applicant_stage_changes"
BEGIN SELECT RAISE(ABORT, 'Applicant stage history cannot be changed'); END;
CREATE TRIGGER "applicant_stage_changes_no_delete" BEFORE DELETE ON "applicant_stage_changes"
BEGIN SELECT RAISE(ABORT, 'Applicant stage history cannot be deleted'); END;
-- Applicants are closed (rejected or withdrawn), never deleted, so decisions stay traceable.
CREATE TRIGGER "job_applicants_no_delete" BEFORE DELETE ON "job_applicants"
BEGIN SELECT RAISE(ABORT, 'Applicants are closed, not deleted'); END;
-- A hired applicant is final.
CREATE TRIGGER "job_applicants_hired_final" BEFORE UPDATE OF "stage" ON "job_applicants"
WHEN OLD."stage" = 'HIRED' AND NEW."stage" IS NOT 'HIRED'
BEGIN SELECT RAISE(ABORT, 'A hired applicant cannot be moved back'); END;
-- A sent invite stays as it was sent. (The send time may only be cleared, text unchanged, when the e-mail failed.)
CREATE TRIGGER "applicant_interviews_invite_fixed" BEFORE UPDATE ON "applicant_interviews"
WHEN OLD."inviteSentAt" IS NOT NULL AND (NEW."inviteSubject" IS NOT OLD."inviteSubject" OR NEW."inviteBody" IS NOT OLD."inviteBody" OR (NEW."inviteSentAt" IS NOT NULL AND NEW."inviteSentAt" IS NOT OLD."inviteSentAt"))
BEGIN SELECT RAISE(ABORT, 'A sent invite cannot be changed'); END;
