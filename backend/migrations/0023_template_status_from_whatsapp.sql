-- Only WhatsApp decides whether a template is approved. Earlier versions let staff pick the status in a form, so a
-- template that was never read from or submitted to WhatsApp goes back to draft (its text is kept).
UPDATE "wa_templates" SET "status" = 'DRAFT' WHERE "source" <> 'SYNCED' AND "metaId" IS NULL AND "status" <> 'DRAFT' AND "status" <> 'DELETED';
