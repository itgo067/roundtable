-- Imagine: projects a team of agents builds in a mesa, their versions (the
-- files of each build pass, as JSON) and their runs (cloud time used), plus
-- the run state on its assistant reply (Message.imagine).
-- Create-only: three new tables and one nullable column; existing rows are
-- untouched. See docs/imagine.md.
-- Rollback (after reverting the code; deletes every Imagine project):
--   DROP TABLE "ImagineRun";
--   DROP TABLE "ImagineVersion";
--   DROP TABLE "ImagineProject";
--   ALTER TABLE "Message" DROP COLUMN "imagine";

-- AlterTable
ALTER TABLE "Message" ADD COLUMN     "imagine" JSONB;

-- CreateTable
CREATE TABLE "ImagineProject" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "conversationId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "slug" TEXT,
    "publishedVersion" INTEGER,
    "publishedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ImagineProject_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ImagineVersion" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "n" INTEGER NOT NULL,
    "files" JSONB NOT NULL,
    "size" INTEGER NOT NULL,
    "change" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ImagineVersion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ImagineRun" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "durationMs" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ImagineRun_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ImagineProject_conversationId_key" ON "ImagineProject"("conversationId");

-- CreateIndex
CREATE UNIQUE INDEX "ImagineProject_slug_key" ON "ImagineProject"("slug");

-- CreateIndex
CREATE INDEX "ImagineProject_userId_createdAt_idx" ON "ImagineProject"("userId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "ImagineVersion_projectId_n_key" ON "ImagineVersion"("projectId", "n");

-- CreateIndex
CREATE INDEX "ImagineRun_userId_createdAt_idx" ON "ImagineRun"("userId", "createdAt");

-- AddForeignKey
ALTER TABLE "ImagineProject" ADD CONSTRAINT "ImagineProject_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ImagineProject" ADD CONSTRAINT "ImagineProject_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "Conversation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ImagineVersion" ADD CONSTRAINT "ImagineVersion_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "ImagineProject"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ImagineRun" ADD CONSTRAINT "ImagineRun_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "ImagineProject"("id") ON DELETE CASCADE ON UPDATE CASCADE;

