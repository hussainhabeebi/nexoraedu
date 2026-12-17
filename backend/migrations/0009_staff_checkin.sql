-- Faculty step 1: staff check-in (QR or manual, offline or online classes). Feeds HR staff attendance later.
-- ADDITIVE ONLY: two new tables, triggers that keep history, and one permission added to two existing roles.

CREATE TABLE "checkin_points" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);
CREATE UNIQUE INDEX "checkin_points_code_key" ON "checkin_points"("code");
CREATE TRIGGER "checkin_points_no_delete" BEFORE DELETE ON "checkin_points" BEGIN SELECT RAISE(ABORT, 'Check-in points are never deleted (deactivate instead)'); END;

CREATE TABLE "staff_checkins" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "date" TEXT NOT NULL,
    "method" TEXT NOT NULL,
    "mode" TEXT NOT NULL,
    "pointId" TEXT,
    "checkInAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "checkOutAt" DATETIME,
    "note" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "staff_checkins_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "staff_checkins_pointId_fkey" FOREIGN KEY ("pointId") REFERENCES "checkin_points" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "staff_checkins_userId_date_key" ON "staff_checkins"("userId", "date");
CREATE INDEX "staff_checkins_date_idx" ON "staff_checkins"("date");
-- Attendance history is kept: a check-in is never deleted, and its day, person, method and check-in time never change
-- (only the check-out time can be added).
CREATE TRIGGER "staff_checkins_no_delete" BEFORE DELETE ON "staff_checkins" BEGIN SELECT RAISE(ABORT, 'Check-ins are never deleted (attendance history)'); END;
CREATE TRIGGER "staff_checkins_frozen_columns" BEFORE UPDATE ON "staff_checkins" WHEN NEW."userId" IS NOT OLD."userId" OR NEW."date" IS NOT OLD."date" OR NEW."method" IS NOT OLD."method" OR NEW."mode" IS NOT OLD."mode" OR NEW."pointId" IS NOT OLD."pointId" OR NEW."checkInAt" IS NOT OLD."checkInAt" OR NEW."createdAt" IS NOT OLD."createdAt"
BEGIN SELECT RAISE(ABORT, 'staff_checkins: only the check-out time can change'); END;
CREATE TRIGGER "staff_checkins_checkout_once" BEFORE UPDATE ON "staff_checkins" WHEN OLD."checkOutAt" IS NOT NULL AND NEW."checkOutAt" IS NOT OLD."checkOutAt"
BEGIN SELECT RAISE(ABORT, 'staff_checkins: check-out is already recorded'); END;

-- Administrators and Academic Managers manage check-in points and see everyone's check-ins.
UPDATE "roles" SET "permissions" = json_insert("permissions", '$[#]', 'checkin:manage')
WHERE "key" IN ('admin', 'academic_manager') AND json_valid("permissions") AND NOT EXISTS (SELECT 1 FROM json_each("roles"."permissions") WHERE value = 'checkin:manage');
