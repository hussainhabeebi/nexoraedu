-- WhatsApp broadcasts (campaigns through the existing Chatwoot inbox), template registry and opt-outs.
-- ADDITIVE ONLY: five new tables (wa_media: broadcast media that WhatsApp may download) and one new permission added to four roles. No existing table is changed.

-- CreateTable
CREATE TABLE "wa_broadcasts" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "audience" JSONB NOT NULL,
    "messageType" TEXT NOT NULL DEFAULT 'TEMPLATE',
    "content" TEXT NOT NULL,
    "templateName" TEXT,
    "templateLanguage" TEXT,
    "templateCategory" TEXT,
    "templateParams" JSONB,
    "mediaType" TEXT,
    "mediaUrl" TEXT,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "scheduledAt" DATETIME,
    "startedAt" DATETIME,
    "completedAt" DATETIME,
    "pausedReason" TEXT,
    "ratePerMinute" INTEGER NOT NULL DEFAULT 30,
    "createdById" TEXT NOT NULL,
    "createdByName" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "wa_broadcast_recipients" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "broadcastId" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "leadId" TEXT,
    "studentId" TEXT,
    "vars" JSONB NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'QUEUED',
    "error" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "conversationId" INTEGER,
    "messageId" INTEGER,
    "sentAt" DATETIME,
    "deliveredAt" DATETIME,
    "readAt" DATETIME,
    "repliedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "wa_broadcast_recipients_broadcastId_fkey" FOREIGN KEY ("broadcastId") REFERENCES "wa_broadcasts" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "wa_templates" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT NOT NULL,
    "language" TEXT NOT NULL DEFAULT 'en',
    "category" TEXT NOT NULL DEFAULT 'MARKETING',
    "body" TEXT NOT NULL,
    "headerType" TEXT NOT NULL DEFAULT 'NONE',
    "header" TEXT,
    "headerMediaUrl" TEXT,
    "footer" TEXT,
    "buttons" JSONB,
    "libraryKey" TEXT,
    "paramCount" INTEGER NOT NULL DEFAULT 0,
    "status" TEXT NOT NULL DEFAULT 'APPROVED',
    "source" TEXT NOT NULL DEFAULT 'MANUAL',
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "wa_opt_outs" (
    "phone" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT,
    "reason" TEXT,
    "source" TEXT NOT NULL DEFAULT 'MANUAL',
    "createdById" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "wa_media" (
    "name" TEXT NOT NULL PRIMARY KEY,
    "contentType" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "createdById" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateIndex
CREATE UNIQUE INDEX "wa_broadcasts_code_key" ON "wa_broadcasts"("code");

-- CreateIndex
CREATE INDEX "wa_broadcasts_status_scheduledAt_idx" ON "wa_broadcasts"("status", "scheduledAt");

-- CreateIndex
CREATE INDEX "wa_broadcast_recipients_broadcastId_status_idx" ON "wa_broadcast_recipients"("broadcastId", "status");

-- CreateIndex
CREATE INDEX "wa_broadcast_recipients_messageId_idx" ON "wa_broadcast_recipients"("messageId");

-- CreateIndex
CREATE INDEX "wa_broadcast_recipients_phone_sentAt_idx" ON "wa_broadcast_recipients"("phone", "sentAt");

-- CreateIndex
CREATE UNIQUE INDEX "wa_broadcast_recipients_broadcastId_phone_key" ON "wa_broadcast_recipients"("broadcastId", "phone");

-- CreateIndex
CREATE UNIQUE INDEX "wa_templates_name_language_key" ON "wa_templates"("name", "language");


-- Who may create and send broadcasts (Super Administrators have every permission already).
UPDATE "roles" SET "permissions" = json_insert("permissions", '$[#]', 'whatsapp:broadcast')
WHERE "key" IN ('admin', 'sales_manager', 'finance_manager', 'academic_manager') AND json_valid("permissions")
  AND NOT EXISTS (SELECT 1 FROM json_each("roles"."permissions") WHERE value = 'whatsapp:broadcast');
