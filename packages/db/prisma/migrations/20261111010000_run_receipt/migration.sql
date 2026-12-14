-- The run's receipt (Recibo) on each assistant reply: the models that took
-- part with their tokens and estimated cost, and the run's duration.
-- Nullable, create-only: existing rows keep NULL and show the receipt built
-- from their own tokens and latency, without a cost.
-- Rollback:
--   ALTER TABLE "Message" DROP COLUMN "receipt";

-- AlterTable
ALTER TABLE "Message" ADD COLUMN "receipt" JSONB;
