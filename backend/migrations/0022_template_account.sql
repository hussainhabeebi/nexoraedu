-- Templates belong to one connected WhatsApp account (Meta account, or Chatwoot inbox). Existing rows keep '' (an
-- earlier or unknown number): they stay visible for copying but are not offered for sending until synced or copied.
ALTER TABLE "wa_templates" ADD COLUMN "account" TEXT NOT NULL DEFAULT '';
DROP INDEX "wa_templates_name_language_key";
CREATE UNIQUE INDEX "wa_templates_account_name_language_key" ON "wa_templates"("account", "name", "language");
