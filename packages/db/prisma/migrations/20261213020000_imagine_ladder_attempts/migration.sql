-- Imagine factory model ladder: one row per task attempt (create only).
-- Rollback: DROP TABLE "ImagineLadderAttempt";
CREATE TABLE "ImagineLadderAttempt" (
    "id" TEXT NOT NULL,
    "userId" TEXT,
    "runId" TEXT NOT NULL,
    "taskId" TEXT NOT NULL,
    "rootTaskId" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "task" TEXT NOT NULL,
    "step" INTEGER,
    "steps" INTEGER,
    "provider" TEXT NOT NULL,
    "modelId" TEXT NOT NULL,
    "effort" TEXT,
    "climbed" TEXT,
    "outcome" TEXT NOT NULL,
    "inputTokens" INTEGER NOT NULL DEFAULT 0,
    "outputTokens" INTEGER NOT NULL DEFAULT 0,
    "costUsd" DOUBLE PRECISION,
    "durationMs" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ImagineLadderAttempt_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "ImagineLadderAttempt_userId_role_createdAt_idx" ON "ImagineLadderAttempt"("userId", "role", "createdAt");

ALTER TABLE "ImagineLadderAttempt" ADD CONSTRAINT "ImagineLadderAttempt_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
