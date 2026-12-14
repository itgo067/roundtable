-- Auto router learning layer: instance-wide aggregates per (provider, model,
-- task type) + per-message feedback and routed task. Aggregates carry no user
-- id and no content.
-- Rollback:
--   DROP TABLE "RouterStat";
--   ALTER TABLE "Message" DROP COLUMN "feedback", DROP COLUMN "routedTask";

-- AlterTable
ALTER TABLE "Message" ADD COLUMN "feedback" TEXT,
ADD COLUMN "routedTask" TEXT;

-- CreateTable
CREATE TABLE "RouterStat" (
    "id" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "modelId" TEXT NOT NULL,
    "taskType" TEXT NOT NULL,
    "n" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "successes" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "failures" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "stopped" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "thumbsUp" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "thumbsDown" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "regenerations" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "toolErrors" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "sumLatencyMs" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "sumCost" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RouterStat_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "RouterStat_provider_modelId_taskType_key" ON "RouterStat"("provider", "modelId", "taskType");
