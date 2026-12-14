-- Imagine v1.1: typed checks and the file digest per version (kept check,
-- stall guard), the not-working streak, «Decídelo tú» and «Solo preguntar»
-- per project. See docs/imagine.md.
-- Create-only: new nullable / defaulted columns and one index; existing rows
-- are untouched (they read as «no checks», streak 0, decide off, no asks).
-- Rollback (after reverting the code):
--   DROP INDEX "ImagineVersion_projectId_digest_idx";
--   ALTER TABLE "ImagineVersion" DROP COLUMN "checks", DROP COLUMN "digest";
--   ALTER TABLE "ImagineProject" DROP COLUMN "notWorkingStreak",
--     DROP COLUMN "decideForMe", DROP COLUMN "asks";

-- AlterTable
ALTER TABLE "ImagineProject" ADD COLUMN     "asks" JSONB,
ADD COLUMN     "decideForMe" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "notWorkingStreak" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "ImagineVersion" ADD COLUMN     "checks" JSONB,
ADD COLUMN     "digest" TEXT;

-- CreateIndex
CREATE INDEX "ImagineVersion_projectId_digest_idx" ON "ImagineVersion"("projectId", "digest");
