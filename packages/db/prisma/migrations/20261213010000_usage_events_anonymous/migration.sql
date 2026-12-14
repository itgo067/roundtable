-- Usage metrics outlive a deleted account, anonymous (privacy policy §7):
-- the foreign key now sets "userId" to NULL instead of deleting the rows.
-- Rollback: DELETE FROM "UsageEvent" WHERE "userId" IS NULL; then restore
-- NOT NULL and ON DELETE CASCADE.

-- DropForeignKey
ALTER TABLE "UsageEvent" DROP CONSTRAINT "UsageEvent_userId_fkey";

-- AlterTable
ALTER TABLE "UsageEvent" ALTER COLUMN "userId" DROP NOT NULL;

-- AddForeignKey
ALTER TABLE "UsageEvent" ADD CONSTRAINT "UsageEvent_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
