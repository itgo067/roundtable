-- Imagine factory, orchestrator checkpoints (docs/imagine.md, «Fábrica:
-- orquestador»): one JSON state row per ImagineRun (plan, task DAG, statuses,
-- evidence, approvals, budget) so a factory run survives an API restart.
-- Create-only: a new table; nothing existing changes and nothing writes to it
-- until the factory is wired behind IMAGINE_FACTORY.
-- Rollback (after reverting the code; deletes the factory runs' state):
--   DROP TABLE "ImagineFactoryState";

-- CreateTable
CREATE TABLE "ImagineFactoryState" (
    "runId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 0,
    "state" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ImagineFactoryState_pkey" PRIMARY KEY ("runId")
);

-- CreateIndex
CREATE INDEX "ImagineFactoryState_userId_updatedAt_idx" ON "ImagineFactoryState"("userId", "updatedAt");

-- AddForeignKey
ALTER TABLE "ImagineFactoryState" ADD CONSTRAINT "ImagineFactoryState_runId_fkey" FOREIGN KEY ("runId") REFERENCES "ImagineRun"("id") ON DELETE CASCADE ON UPDATE CASCADE;
