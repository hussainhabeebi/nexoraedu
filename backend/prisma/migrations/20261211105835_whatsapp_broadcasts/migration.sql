-- CreateEnum
CREATE TYPE "WaBroadcastStatus" AS ENUM ('DRAFT', 'SCHEDULED', 'SENDING', 'PAUSED', 'COMPLETED', 'CANCELLED');

-- CreateTable
CREATE TABLE "wa_broadcasts" (
    "id" TEXT NOT NULL,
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
    "status" "WaBroadcastStatus" NOT NULL DEFAULT 'DRAFT',
    "scheduledAt" TIMESTAMP(3),
    "startedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "pausedReason" TEXT,
    "ratePerMinute" INTEGER NOT NULL DEFAULT 30,
    "createdById" TEXT NOT NULL,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "wa_broadcasts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "wa_broadcast_recipients" (
    "id" TEXT NOT NULL,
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
    "sentAt" TIMESTAMP(3),
    "deliveredAt" TIMESTAMP(3),
    "readAt" TIMESTAMP(3),
    "repliedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "wa_broadcast_recipients_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "wa_templates" (
    "id" TEXT NOT NULL,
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
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "wa_templates_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "wa_opt_outs" (
    "phone" TEXT NOT NULL,
    "name" TEXT,
    "reason" TEXT,
    "source" TEXT NOT NULL DEFAULT 'MANUAL',
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "wa_opt_outs_pkey" PRIMARY KEY ("phone")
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

-- AddForeignKey
ALTER TABLE "wa_broadcast_recipients" ADD CONSTRAINT "wa_broadcast_recipients_broadcastId_fkey" FOREIGN KEY ("broadcastId") REFERENCES "wa_broadcasts"("id") ON DELETE CASCADE ON UPDATE CASCADE;
