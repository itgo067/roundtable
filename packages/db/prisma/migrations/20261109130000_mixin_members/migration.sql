-- Mixing: each model's own answer on the synthesized reply, so the Mixing
-- frame shows its rows after a reload. Nullable, create-only: existing rows
-- keep NULL and render as before.
-- Rollback:
--   ALTER TABLE "Message" DROP COLUMN "mixinMembers";

-- AlterTable
ALTER TABLE "Message" ADD COLUMN "mixinMembers" JSONB;
