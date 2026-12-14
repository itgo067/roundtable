-- Plan y uso (Polar; docs/billing.md): per-user billing state, the Créditos
-- Roundtable ledger (balance = sum of amountMicros; unique (kind, sourceId)
-- so a Polar order or a usage record counts once) and the processed Polar
-- webhook deliveries (idempotency).
-- Create-only: three new tables; existing rows are untouched. Without the
-- Polar / pricing env nothing writes to them.
-- Rollback (after reverting the code; deletes balances and their history,
-- back them up first if billing was live):
--   DROP TABLE "BillingWebhookEvent";
--   DROP TABLE "CreditLedgerEntry";
--   DROP TABLE "BillingAccount";

-- CreateTable
CREATE TABLE "BillingAccount" (
    "userId" TEXT NOT NULL,
    "polarCustomerId" TEXT,
    "creditsInAuto" BOOLEAN NOT NULL DEFAULT false,
    "computerPlanId" TEXT,
    "computerPlanInterval" TEXT,
    "planSubscriptionId" TEXT,
    "planStatus" TEXT,
    "planCurrentPeriodEnd" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BillingAccount_pkey" PRIMARY KEY ("userId")
);

-- CreateTable
CREATE TABLE "CreditLedgerEntry" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "amountMicros" BIGINT NOT NULL,
    "kind" TEXT NOT NULL,
    "sourceId" TEXT,
    "providerId" TEXT,
    "modelId" TEXT,
    "inputTokens" INTEGER,
    "outputTokens" INTEGER,
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CreditLedgerEntry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BillingWebhookEvent" (
    "id" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BillingWebhookEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "BillingAccount_polarCustomerId_key" ON "BillingAccount"("polarCustomerId");

-- CreateIndex
CREATE INDEX "CreditLedgerEntry_userId_createdAt_idx" ON "CreditLedgerEntry"("userId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "CreditLedgerEntry_kind_sourceId_key" ON "CreditLedgerEntry"("kind", "sourceId");

-- AddForeignKey
ALTER TABLE "BillingAccount" ADD CONSTRAINT "BillingAccount_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CreditLedgerEntry" ADD CONSTRAINT "CreditLedgerEntry_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

