-- Finance phase (client document §6): education loans with one stage each and the date of every change, fee
-- follow-up notes with promised payment dates, and expenses approved by Admin.
-- ADDITIVE ONLY: five new tables, triggers and one approval workflow.

-- CreateTable
CREATE TABLE "education_loans" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "studentId" TEXT NOT NULL,
    "bank" TEXT NOT NULL,
    "branch" TEXT,
    "applicationRef" TEXT,
    "amountRequested" DECIMAL NOT NULL,
    "amountSanctioned" DECIMAL,
    "stage" TEXT NOT NULL DEFAULT 'DOCUMENTS_PENDING',
    "stageChangedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "followUpAt" DATETIME,
    "documents" JSONB NOT NULL DEFAULT '[]',
    "rejectionReason" TEXT,
    "disbursedPaymentId" TEXT,
    "notes" TEXT,
    "createdById" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "education_loans_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "students" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "loan_stage_changes" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "loanId" TEXT NOT NULL,
    "fromStage" TEXT,
    "toStage" TEXT NOT NULL,
    "note" TEXT,
    "userId" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "loan_stage_changes_loanId_fkey" FOREIGN KEY ("loanId") REFERENCES "education_loans" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "fee_follow_ups" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "studentId" TEXT NOT NULL,
    "outcome" TEXT NOT NULL,
    "note" TEXT,
    "promisedDate" TEXT,
    "promisedAmount" DECIMAL,
    "nextFollowUpAt" DATETIME,
    "userId" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "fee_follow_ups_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "students" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "expenses" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "number" TEXT NOT NULL,
    "spentOn" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "amount" DECIMAL NOT NULL,
    "payee" TEXT NOT NULL,
    "mode" TEXT NOT NULL,
    "reference" TEXT,
    "description" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "flags" JSONB,
    "approvalRequestId" TEXT,
    "approvedById" TEXT,
    "approvedAt" DATETIME,
    "returnedNote" TEXT,
    "createdById" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

CREATE UNIQUE INDEX "expenses_number_key" ON "expenses"("number");
CREATE INDEX "expenses_status_spentOn_idx" ON "expenses"("status", "spentOn");
CREATE INDEX "expenses_category_spentOn_idx" ON "expenses"("category", "spentOn");
CREATE INDEX "education_loans_studentId_idx" ON "education_loans"("studentId");
CREATE INDEX "education_loans_stage_stageChangedAt_idx" ON "education_loans"("stage", "stageChangedAt");
CREATE INDEX "education_loans_bank_idx" ON "education_loans"("bank");
CREATE INDEX "loan_stage_changes_loanId_createdAt_idx" ON "loan_stage_changes"("loanId", "createdAt");
CREATE INDEX "fee_follow_ups_studentId_createdAt_idx" ON "fee_follow_ups"("studentId", "createdAt");
CREATE INDEX "fee_follow_ups_userId_createdAt_idx" ON "fee_follow_ups"("userId", "createdAt");

-- History is kept as written: loan stage changes and fee follow-up notes are never changed or deleted.
CREATE TRIGGER "loan_stage_changes_no_update" BEFORE UPDATE ON "loan_stage_changes" BEGIN SELECT RAISE(ABORT, 'Loan stage history is kept as written'); END;
CREATE TRIGGER "loan_stage_changes_no_delete" BEFORE DELETE ON "loan_stage_changes" BEGIN SELECT RAISE(ABORT, 'Loan stage history is kept as written'); END;
CREATE TRIGGER "education_loans_no_delete" BEFORE DELETE ON "education_loans" BEGIN SELECT RAISE(ABORT, 'Loans are kept on record'); END;
CREATE TRIGGER "fee_follow_ups_no_update" BEFORE UPDATE ON "fee_follow_ups" BEGIN SELECT RAISE(ABORT, 'Fee follow-up notes are kept as written'); END;
CREATE TRIGGER "fee_follow_ups_no_delete" BEFORE DELETE ON "fee_follow_ups" BEGIN SELECT RAISE(ABORT, 'Fee follow-up notes are kept as written'); END;
-- Approved expenses are final; only drafts can be deleted.
CREATE TRIGGER "expenses_approved_final" BEFORE UPDATE ON "expenses" WHEN OLD."status" = 'APPROVED' BEGIN SELECT RAISE(ABORT, 'Approved expenses are final'); END;
CREATE TRIGGER "expenses_no_delete" BEFORE DELETE ON "expenses" WHEN OLD."status" <> 'DRAFT' BEGIN SELECT RAISE(ABORT, 'Only draft expenses can be deleted'); END;

-- Expenses are approved by Admin (client document §6: "Finance prepares; Admin approves").
INSERT INTO "approval_workflows" ("id", "type", "name", "levels", "isActive") VALUES ('wf_expense', 'EXPENSE', 'Expense approval', '[{"level":1,"role":"admin"}]', 1) ON CONFLICT DO NOTHING;
