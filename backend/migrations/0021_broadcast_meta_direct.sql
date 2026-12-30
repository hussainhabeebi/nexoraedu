-- WhatsApp broadcasts sent directly through the Meta Graph API (WhatsApp Cloud API). ADDITIVE ONLY.
-- Existing broadcasts keep provider CHATWOOT; new launches use META as soon as it is connected in Settings.
ALTER TABLE "wa_broadcasts" ADD COLUMN "provider" TEXT NOT NULL DEFAULT 'CHATWOOT';
ALTER TABLE "wa_broadcasts" ADD COLUMN "headerParam" TEXT;
ALTER TABLE "wa_broadcasts" ADD COLUMN "buttonParams" JSONB;
ALTER TABLE "wa_broadcasts" ADD COLUMN "metaMediaId" TEXT;
ALTER TABLE "wa_broadcasts" ADD COLUMN "metaMediaAt" DATETIME;

ALTER TABLE "wa_broadcast_recipients" ADD COLUMN "wamid" TEXT;
ALTER TABLE "wa_broadcast_recipients" ADD COLUMN "errorCode" INTEGER;
ALTER TABLE "wa_broadcast_recipients" ADD COLUMN "retries" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "wa_broadcast_recipients" ADD COLUMN "nextAttemptAt" DATETIME;
ALTER TABLE "wa_broadcast_recipients" ADD COLUMN "inboxNotedAt" DATETIME;
CREATE INDEX "wa_broadcast_recipients_wamid_idx" ON "wa_broadcast_recipients"("wamid");

ALTER TABLE "wa_templates" ADD COLUMN "metaId" TEXT;
ALTER TABLE "wa_templates" ADD COLUMN "paramNames" JSONB;
ALTER TABLE "wa_templates" ADD COLUMN "quality" TEXT;
ALTER TABLE "wa_templates" ADD COLUMN "rejectedReason" TEXT;
