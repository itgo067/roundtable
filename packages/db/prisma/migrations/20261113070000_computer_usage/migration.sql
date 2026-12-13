-- Cloud computer hours (docs/computer.md, «Hours»): awake periods per user
-- ("ComputerSession") and extra hours bought for a month ("ComputerExtraHours",
-- hosted edition). Create-only: two new tables and their indexes; existing
-- tables and rows are untouched. No foreign key to "User" on purpose (usage
-- records outlive a deleted account).
-- Rollback (after reverting the code):
--   DROP TABLE "ComputerExtraHours"; DROP TABLE "ComputerSession";

-- CreateTable
CREATE TABLE "ComputerSession" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "planId" TEXT,
    "provider" TEXT NOT NULL,
    "persistent" BOOLEAN NOT NULL DEFAULT true,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "endedAt" TIMESTAMP(3),
    "endReason" TEXT,

    CONSTRAINT "ComputerSession_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ComputerExtraHours" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "period" TEXT NOT NULL,
    "hours" INTEGER NOT NULL,
    "priceMicros" BIGINT NOT NULL,
    "ledgerSourceId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ComputerExtraHours_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ComputerSession_userId_startedAt_idx" ON "ComputerSession"("userId", "startedAt");

-- CreateIndex
CREATE INDEX "ComputerSession_endedAt_idx" ON "ComputerSession"("endedAt");

-- CreateIndex
CREATE UNIQUE INDEX "ComputerExtraHours_ledgerSourceId_key" ON "ComputerExtraHours"("ledgerSourceId");

-- CreateIndex
CREATE INDEX "ComputerExtraHours_userId_period_idx" ON "ComputerExtraHours"("userId", "period");
