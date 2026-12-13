-- Browser agent: one row per cloud-browser run (the `browse` tool), so its
-- time counts toward the same monthly cloud minutes as Imagine
-- (apps/api/src/lib/cloud-time.ts). Create-only: one new table; existing rows
-- are untouched. See docs/browser-agent.md.
-- Rollback (after reverting the code; forgets past browser runs' time):
--   DROP TABLE "BrowserRun";

-- CreateTable
CREATE TABLE "BrowserRun" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "conversationId" TEXT,
    "status" TEXT NOT NULL,
    "steps" INTEGER NOT NULL DEFAULT 0,
    "durationMs" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "endedAt" TIMESTAMP(3),

    CONSTRAINT "BrowserRun_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "BrowserRun_userId_createdAt_idx" ON "BrowserRun"("userId", "createdAt");
