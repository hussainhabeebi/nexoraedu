-- ID cards for students and staff. Additive only: one new table. A card is never deleted; reissuing revokes the
-- old card (its QR code then shows "not valid") and creates a new one.
CREATE TABLE "id_cards" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "kind" TEXT NOT NULL,
  "subjectId" TEXT NOT NULL,
  "cardNumber" TEXT NOT NULL,
  "token" TEXT NOT NULL,
  "validUntil" TEXT,
  "issuedById" TEXT,
  "issuedByName" TEXT,
  "issuedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "revokedAt" DATETIME,
  "revokedReason" TEXT
);
CREATE UNIQUE INDEX "id_cards_cardNumber_key" ON "id_cards"("cardNumber");
CREATE UNIQUE INDEX "id_cards_token_key" ON "id_cards"("token");
CREATE INDEX "id_cards_kind_subjectId_idx" ON "id_cards"("kind", "subjectId");
CREATE TRIGGER "id_cards_no_delete" BEFORE DELETE ON "id_cards" BEGIN SELECT RAISE(ABORT, 'ID cards are kept: revoke instead'); END;
CREATE TRIGGER "id_cards_fixed" BEFORE UPDATE ON "id_cards"
WHEN NEW."kind" IS NOT OLD."kind" OR NEW."subjectId" IS NOT OLD."subjectId" OR NEW."cardNumber" IS NOT OLD."cardNumber" OR NEW."token" IS NOT OLD."token" OR NEW."issuedAt" IS NOT OLD."issuedAt" OR (OLD."revokedAt" IS NOT NULL AND NEW."revokedAt" IS NOT OLD."revokedAt")
BEGIN SELECT RAISE(ABORT, 'An issued ID card cannot be changed, only revoked'); END;
