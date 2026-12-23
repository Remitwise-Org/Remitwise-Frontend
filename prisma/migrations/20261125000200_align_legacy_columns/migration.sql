-- Bring two older tables in line with schema.prisma so the migration history
-- and the schema no longer drift:
--
-- RecurringRemittance: 20260624000001_recurring_remittance_stroops added a
-- nullable "amountStroops" and left the legacy REAL "amount" column in place
-- (older SQLite could not drop it). The schema has only a required
-- amountStroops. Any row still missing amountStroops is backfilled from the
-- legacy column before it is dropped.
--
-- AnchorFlow: the schema has no database defaults for "status" or
-- "updatedAt" (Prisma always writes both). Rows are copied unchanged and the
-- userAddress index is kept.

PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;

CREATE TABLE "new_RecurringRemittance" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userAddress" TEXT NOT NULL,
    "recipientAddress" TEXT NOT NULL,
    "amountStroops" BIGINT NOT NULL,
    "currency" TEXT NOT NULL,
    "frequency" TEXT NOT NULL,
    "nextRunAt" DATETIME NOT NULL,
    "lastRunAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

INSERT INTO "new_RecurringRemittance" ("id", "userAddress", "recipientAddress", "amountStroops", "currency", "frequency", "nextRunAt", "lastRunAt", "createdAt", "updatedAt")
SELECT "id", "userAddress", "recipientAddress", COALESCE("amountStroops", CAST(ROUND("amount" * 10000000) AS INTEGER)), "currency", "frequency", "nextRunAt", "lastRunAt", "createdAt", "updatedAt"
FROM "RecurringRemittance";

DROP TABLE "RecurringRemittance";
ALTER TABLE "new_RecurringRemittance" RENAME TO "RecurringRemittance";
CREATE INDEX "RecurringRemittance_userAddress_idx" ON "RecurringRemittance"("userAddress");

CREATE TABLE "new_AnchorFlow" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "type" TEXT NOT NULL,
    "userAddress" TEXT NOT NULL,
    "amount" TEXT NOT NULL,
    "currency" TEXT NOT NULL,
    "destination" TEXT,
    "anchorTransactionId" TEXT,
    "anchorUrl" TEXT,
    "status" TEXT NOT NULL,
    "reconcileAttempts" INTEGER NOT NULL DEFAULT 0,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

INSERT INTO "new_AnchorFlow" ("id", "type", "userAddress", "amount", "currency", "destination", "anchorTransactionId", "anchorUrl", "status", "reconcileAttempts", "createdAt", "updatedAt")
SELECT "id", "type", "userAddress", "amount", "currency", "destination", "anchorTransactionId", "anchorUrl", "status", "reconcileAttempts", "createdAt", "updatedAt"
FROM "AnchorFlow";

DROP TABLE "AnchorFlow";
ALTER TABLE "new_AnchorFlow" RENAME TO "AnchorFlow";
CREATE UNIQUE INDEX "AnchorFlow_anchorTransactionId_key" ON "AnchorFlow"("anchorTransactionId");
CREATE INDEX "AnchorFlow_userAddress_index" ON "AnchorFlow"("userAddress");

PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;
