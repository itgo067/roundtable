-- Open source, no payments (2026-12-13): the billing module, Créditos
-- Roundtable, included plan usage and bought computer hours are gone.
-- Their tables only held data of the hosted edition, which never shipped.
-- Rollback: restore the tables from the migrations that created them
-- (git tag pre-oss) and a backup taken before deploying this one.

-- DropForeignKey
ALTER TABLE "BillingAccount" DROP CONSTRAINT IF EXISTS "BillingAccount_userId_fkey";
ALTER TABLE "CreditLedgerEntry" DROP CONSTRAINT IF EXISTS "CreditLedgerEntry_userId_fkey";

-- DropTable
DROP TABLE IF EXISTS "BillingAccount";
DROP TABLE IF EXISTS "BillingWebhookEvent";
DROP TABLE IF EXISTS "ComputerExtraHours";
DROP TABLE IF EXISTS "CreditLedgerEntry";
DROP TABLE IF EXISTS "IncludedUsage";
