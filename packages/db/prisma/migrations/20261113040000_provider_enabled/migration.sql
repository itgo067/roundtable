-- Per-user switch to deactivate a provider without disconnecting it.
-- Create-only: one defaulted column, every existing row stays enabled.
-- Rollback: ALTER TABLE "ProviderConfig" DROP COLUMN "enabled";
ALTER TABLE "ProviderConfig" ADD COLUMN "enabled" BOOLEAN NOT NULL DEFAULT true;
