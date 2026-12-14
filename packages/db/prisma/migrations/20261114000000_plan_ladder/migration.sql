-- Plan ladder (hosted edition; docs/billing.md, «Uso incluido»): included usage
-- of the plans' model pools, metered at provider cost, and the Polar product of
-- the active subscription. Create-only: one new table with its index and one
-- nullable column; existing tables and rows are untouched.
-- Rollback (after reverting the code):
--   DROP TABLE "IncludedUsage";
--   ALTER TABLE "BillingAccount" DROP COLUMN "planProductId";

-- AlterTable
ALTER TABLE "BillingAccount" ADD COLUMN "planProductId" TEXT;

-- CreateTable
CREATE TABLE "IncludedUsage" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "pool" TEXT NOT NULL,
    "modelId" TEXT NOT NULL,
    "reservedMicros" BIGINT NOT NULL,
    "costMicros" BIGINT,
    "inputTokens" INTEGER,
    "outputTokens" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "settledAt" TIMESTAMP(3),

    CONSTRAINT "IncludedUsage_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "IncludedUsage_userId_pool_createdAt_idx" ON "IncludedUsage"("userId", "pool", "createdAt");
