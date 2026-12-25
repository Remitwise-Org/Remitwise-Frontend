-- CreateTable
CREATE TABLE "EmergencyTransferEvent" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "recipientAddress" TEXT NOT NULL,
    "amountStroops" BIGINT NOT NULL,
    "assetCode" TEXT NOT NULL,
    "assetIssuer" TEXT,
    "transactionId" TEXT,
    "memo" TEXT,
    "fee" TEXT NOT NULL,
    "emergencyFeeApplied" BOOLEAN NOT NULL DEFAULT false,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "metadata" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateIndex
CREATE INDEX "EmergencyTransferEvent_userId_createdAt_idx" ON "EmergencyTransferEvent"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "EmergencyTransferEvent_transactionId_idx" ON "EmergencyTransferEvent"("transactionId");
