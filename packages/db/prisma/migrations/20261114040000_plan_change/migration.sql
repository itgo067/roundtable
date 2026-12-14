-- In-app plan changes (hosted edition; docs/billing.md, «Cambiar de plan»):
-- whether the subscription ends at the period end and the product of a
-- downgrade scheduled for the next period. Additive only: two columns, one
-- with a default and one nullable; existing rows are untouched.
-- Rollback (after reverting the code):
--   ALTER TABLE "BillingAccount" DROP COLUMN "planCancelAtPeriodEnd";
--   ALTER TABLE "BillingAccount" DROP COLUMN "planPendingProductId";

-- AlterTable
ALTER TABLE "BillingAccount" ADD COLUMN "planCancelAtPeriodEnd" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "planPendingProductId" TEXT;
