-- HR phase (client document §5, plus the payroll part of §6): one staff record per staff member, salary history,
-- leave requests decided through the approval queue, and the monthly payroll run (HR inputs → Finance salary sheet →
-- Admin approval).
-- ADDITIVE ONLY: five new tables, triggers, one new role, new permissions on existing roles and two approval workflows.

-- CreateTable
CREATE TABLE "staff_records" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "employeeCode" TEXT,
    "employmentType" TEXT NOT NULL DEFAULT 'FULL_TIME',
    "contractStart" TEXT,
    "contractEnd" TEXT,
    "probationEnd" TEXT,
    "exitDate" TEXT,
    "dateOfBirth" TEXT,
    "address" TEXT,
    "emergencyName" TEXT,
    "emergencyPhone" TEXT,
    "documents" JSONB NOT NULL DEFAULT '[]',
    "checkInRequired" BOOLEAN NOT NULL DEFAULT true,
    "shiftStart" TEXT,
    "notes" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "staff_records_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "staff_salaries" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "monthlyAmount" DECIMAL NOT NULL,
    "effectiveFrom" TEXT NOT NULL,
    "note" TEXT,
    "createdById" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "staff_salaries_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "leave_requests" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "fromDate" TEXT NOT NULL,
    "toDate" TEXT NOT NULL,
    "halfDay" BOOLEAN NOT NULL DEFAULT false,
    "days" REAL NOT NULL,
    "reason" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "approvalRequestId" TEXT,
    "decidedById" TEXT,
    "decidedAt" DATETIME,
    "decisionNote" TEXT,
    "flags" JSONB NOT NULL DEFAULT '[]',
    "cover" JSONB NOT NULL DEFAULT '[]',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "leave_requests_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "payroll_runs" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "month" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "workingDays" REAL NOT NULL,
    "preparedById" TEXT NOT NULL,
    "inputsSentById" TEXT,
    "inputsSentAt" DATETIME,
    "approvalRequestId" TEXT,
    "approvedById" TEXT,
    "approvedAt" DATETIME,
    "returnedNote" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "payroll_lines" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "runId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "workingDays" REAL NOT NULL,
    "presentDays" REAL NOT NULL,
    "paidLeaveDays" REAL NOT NULL,
    "unpaidLeaveDays" REAL NOT NULL,
    "absentDays" REAL NOT NULL,
    "lateCount" INTEGER NOT NULL DEFAULT 0,
    "lopDays" REAL NOT NULL,
    "adjustNote" TEXT,
    "monthlySalary" DECIMAL,
    "baseAmount" DECIMAL,
    "lopDeduction" DECIMAL,
    "allowances" DECIMAL NOT NULL DEFAULT 0,
    "deductions" DECIMAL NOT NULL DEFAULT 0,
    "net" DECIMAL,
    "financeNote" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "payroll_lines_runId_fkey" FOREIGN KEY ("runId") REFERENCES "payroll_runs" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "payroll_lines_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateIndex
CREATE UNIQUE INDEX "staff_records_userId_key" ON "staff_records"("userId");
CREATE UNIQUE INDEX "staff_records_employeeCode_key" ON "staff_records"("employeeCode");
CREATE INDEX "staff_salaries_userId_effectiveFrom_idx" ON "staff_salaries"("userId", "effectiveFrom");
CREATE INDEX "leave_requests_userId_fromDate_idx" ON "leave_requests"("userId", "fromDate");
CREATE INDEX "leave_requests_status_fromDate_idx" ON "leave_requests"("status", "fromDate");
CREATE UNIQUE INDEX "payroll_runs_month_key" ON "payroll_runs"("month");
CREATE UNIQUE INDEX "payroll_lines_runId_userId_key" ON "payroll_lines"("runId", "userId");

-- Salary history is append-only: a change is a new row with its own effective month.
CREATE TRIGGER "staff_salaries_no_update" BEFORE UPDATE ON "staff_salaries"
BEGIN SELECT RAISE(ABORT, 'Salary history cannot be changed; add a new salary with its effective month'); END;
CREATE TRIGGER "staff_salaries_no_delete" BEFORE DELETE ON "staff_salaries"
BEGIN SELECT RAISE(ABORT, 'Salary history cannot be deleted'); END;

-- Leave requests stay on record; a decided request keeps its dates and type.
CREATE TRIGGER "leave_requests_no_delete" BEFORE DELETE ON "leave_requests"
BEGIN SELECT RAISE(ABORT, 'Leave requests cannot be deleted; cancel them instead'); END;
CREATE TRIGGER "leave_requests_closed_final" BEFORE UPDATE ON "leave_requests"
WHEN OLD."status" IN ('REJECTED', 'CANCELLED')
BEGIN SELECT RAISE(ABORT, 'A rejected or cancelled leave request cannot be changed'); END;
CREATE TRIGGER "leave_requests_decided_fixed" BEFORE UPDATE ON "leave_requests"
WHEN OLD."status" = 'APPROVED' AND (NEW."userId" IS NOT OLD."userId" OR NEW."type" IS NOT OLD."type" OR NEW."fromDate" IS NOT OLD."fromDate" OR NEW."toDate" IS NOT OLD."toDate" OR NEW."days" IS NOT OLD."days" OR NEW."halfDay" IS NOT OLD."halfDay" OR NEW."status" NOT IN ('APPROVED', 'CANCELLED'))
BEGIN SELECT RAISE(ABORT, 'An approved leave keeps its dates and type; it can only be cancelled'); END;

-- An approved payroll run and its lines are final; only a draft run can be deleted.
CREATE TRIGGER "payroll_runs_approved_final" BEFORE UPDATE ON "payroll_runs"
WHEN OLD."status" = 'APPROVED'
BEGIN SELECT RAISE(ABORT, 'An approved payroll cannot be changed'); END;
CREATE TRIGGER "payroll_runs_no_delete" BEFORE DELETE ON "payroll_runs"
WHEN OLD."status" <> 'DRAFT'
BEGIN SELECT RAISE(ABORT, 'Only a draft payroll can be deleted'); END;
CREATE TRIGGER "payroll_lines_approved_final" BEFORE UPDATE ON "payroll_lines"
WHEN (SELECT "status" FROM "payroll_runs" WHERE "id" = OLD."runId") = 'APPROVED'
BEGIN SELECT RAISE(ABORT, 'An approved payroll cannot be changed'); END;
CREATE TRIGGER "payroll_lines_no_delete" BEFORE DELETE ON "payroll_lines"
WHEN (SELECT "status" FROM "payroll_runs" WHERE "id" = OLD."runId") <> 'DRAFT'
BEGIN SELECT RAISE(ABORT, 'Payroll lines can only be removed from a draft payroll'); END;

-- New role: HR Manager (staff records, attendance, leave, payroll inputs; no salary amounts).
INSERT INTO "roles" ("id", "key", "name", "description", "permissions", "isSystem", "createdAt")
VALUES ('cmw7hr00hrmanager0role0001', 'hr_manager', 'HR Manager', NULL, '["hr:read","hr:manage","users:read","reports:read","approvals:act"]', 1, '2026-12-18T00:00:00.000+00:00')
ON CONFLICT DO NOTHING;

-- Admin sees all staff records and decides leave; Admin approves payroll, so it can read the salary sheet.
UPDATE "roles" SET "permissions" = json_insert("permissions", '$[#]', 'hr:read')
WHERE "key" = 'admin' AND json_valid("permissions") AND NOT EXISTS (SELECT 1 FROM json_each("roles"."permissions") WHERE value = 'hr:read');
UPDATE "roles" SET "permissions" = json_insert("permissions", '$[#]', 'hr:manage')
WHERE "key" = 'admin' AND json_valid("permissions") AND NOT EXISTS (SELECT 1 FROM json_each("roles"."permissions") WHERE value = 'hr:manage');
UPDATE "roles" SET "permissions" = json_insert("permissions", '$[#]', 'payroll:read')
WHERE "key" = 'admin' AND json_valid("permissions") AND NOT EXISTS (SELECT 1 FROM json_each("roles"."permissions") WHERE value = 'payroll:read');
-- Finance prepares the salary sheet.
UPDATE "roles" SET "permissions" = json_insert("permissions", '$[#]', 'payroll:manage')
WHERE "key" = 'finance_manager' AND json_valid("permissions") AND NOT EXISTS (SELECT 1 FROM json_each("roles"."permissions") WHERE value = 'payroll:manage');

-- Leave and payroll reach Admin through the one approval queue (client document §7).
INSERT INTO "approval_workflows" ("id", "type", "name", "levels", "isActive") VALUES ('wf_leave', 'LEAVE', 'Leave request', '[{"level":1,"role":"admin"}]', 1) ON CONFLICT DO NOTHING;
INSERT INTO "approval_workflows" ("id", "type", "name", "levels", "isActive") VALUES ('wf_payroll', 'PAYROLL', 'Monthly payroll', '[{"level":1,"role":"admin"}]', 1) ON CONFLICT DO NOTHING;

INSERT INTO "departments" ("id", "name", "headId", "isActive", "createdAt") VALUES ('cmw7hr00department0hr00001', 'Human Resources', NULL, 1, '2026-12-18T00:00:00.000+00:00') ON CONFLICT DO NOTHING;
