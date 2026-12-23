-- Replace RecurringRun.amount (REAL) with amountStroops (BIGINT), matching
-- RecurringRemittance.amountStroops. Stellar amounts have 7 decimal places
-- (1 unit = 10,000,000 stroops); existing rows are converted by rounding to
-- the nearest stroop. SQLite cannot alter a column type, so the table is
-- rebuilt and its rows copied.

PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;

CREATE TABLE "new_RecurringRun" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "scheduleId" TEXT NOT NULL,
    "dueAt" DATETIME NOT NULL,
    "recipientAddress" TEXT NOT NULL,
    "amountStroops" BIGINT NOT NULL,
    "currency" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "RecurringRun_scheduleId_fkey" FOREIGN KEY ("scheduleId") REFERENCES "RecurringRemittance" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

INSERT INTO "new_RecurringRun" ("id", "scheduleId", "dueAt", "recipientAddress", "amountStroops", "currency", "status", "createdAt")
SELECT "id", "scheduleId", "dueAt", "recipientAddress", CAST(ROUND("amount" * 10000000) AS INTEGER), "currency", "status", "createdAt"
FROM "RecurringRun";

DROP TABLE "RecurringRun";
ALTER TABLE "new_RecurringRun" RENAME TO "RecurringRun";

CREATE UNIQUE INDEX "RecurringRun_scheduleId_dueAt_key" ON "RecurringRun"("scheduleId", "dueAt");
CREATE INDEX "RecurringRun_status_dueAt_idx" ON "RecurringRun"("status", "dueAt");

PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;
