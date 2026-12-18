-- Sales workspace (client document §3): email and text templates, every message sent stored against the lead,
-- opt-out list for email and text, and Admin may reassign leads in bulk.
-- ADDITIVE ONLY: three new tables and one role permission.

-- CreateTable
CREATE TABLE "sales_templates" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT NOT NULL,
    "channel" TEXT NOT NULL,
    "subject" TEXT,
    "body" TEXT NOT NULL,
    "dltTemplateId" TEXT,
    "aiDrafted" BOOLEAN NOT NULL DEFAULT false,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdById" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "sales_messages" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "leadId" TEXT NOT NULL,
    "channel" TEXT NOT NULL,
    "templateId" TEXT,
    "toAddress" TEXT,
    "subject" TEXT,
    "body" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'QUEUED',
    "error" TEXT,
    "providerRef" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "aiDrafted" BOOLEAN NOT NULL DEFAULT false,
    "batchId" TEXT,
    "sentById" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sentAt" DATETIME,
    CONSTRAINT "sales_messages_leadId_fkey" FOREIGN KEY ("leadId") REFERENCES "leads" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "sales_opt_outs" (
    "channel" TEXT NOT NULL,
    "address" TEXT NOT NULL,
    "reason" TEXT,
    "source" TEXT NOT NULL DEFAULT 'MANUAL',
    "createdById" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY ("channel", "address")
);

CREATE INDEX "sales_templates_channel_isActive_idx" ON "sales_templates"("channel", "isActive");
CREATE INDEX "sales_messages_leadId_createdAt_idx" ON "sales_messages"("leadId", "createdAt");
CREATE INDEX "sales_messages_status_createdAt_idx" ON "sales_messages"("status", "createdAt");
CREATE INDEX "sales_messages_sentById_createdAt_idx" ON "sales_messages"("sentById", "createdAt");
CREATE INDEX "sales_messages_batchId_idx" ON "sales_messages"("batchId");

-- Every message is kept: its recipient, text and sender never change, and it is never deleted.
CREATE TRIGGER "sales_messages_no_delete" BEFORE DELETE ON "sales_messages" BEGIN SELECT RAISE(ABORT, 'Sent messages are kept on record'); END;
CREATE TRIGGER "sales_messages_fixed" BEFORE UPDATE ON "sales_messages"
WHEN NEW."leadId" IS NOT OLD."leadId" OR NEW."channel" IS NOT OLD."channel" OR NEW."toAddress" IS NOT OLD."toAddress" OR NEW."subject" IS NOT OLD."subject" OR NEW."body" IS NOT OLD."body" OR NEW."sentById" IS NOT OLD."sentById" OR NEW."createdAt" IS NOT OLD."createdAt"
BEGIN SELECT RAISE(ABORT, 'A message''s recipient, text and sender cannot be changed'); END;

-- Admin can reassign leads in bulk (client document §3: "Admin can reassign in bulk").
UPDATE "roles" SET "permissions" = json_insert("permissions", '$[#]', 'leads:assign')
WHERE "key" = 'admin' AND json_valid("permissions") AND NOT EXISTS (SELECT 1 FROM json_each("roles"."permissions") WHERE value = 'leads:assign');
