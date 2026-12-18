-- Exam results: message to parents / guardians when results are published. Additive only.
INSERT INTO "notification_templates" ("id", "key", "name", "subject", "body", "waTemplateName", "waLanguage", "waCategory", "channels", "version", "isActive", "updatedAt")
VALUES ('cmx0resultguardian0000001', 'result.published_guardian', 'Result published (parent)', 'Result published: {{student}} – {{exam}}', 'Dear {{name}}, the result of {{student}} for "{{exam}}" is published: {{marks}}/{{total}}, grade {{grade}} — {{status}}. For details, please contact the academy or sign in to the parent portal.', NULL, 'en', 'UTILITY', '["IN_APP","EMAIL","WHATSAPP"]', 1, 1, CURRENT_TIMESTAMP)
ON CONFLICT DO NOTHING;
