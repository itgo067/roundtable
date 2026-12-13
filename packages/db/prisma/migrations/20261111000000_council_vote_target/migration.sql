-- Council: the proposal each model voted for (its author's modelId), so La
-- Ronda draws every vote as an arc after a reload. Nullable, create-only:
-- existing rows keep NULL and draw only the votes for the winner.
-- Rollback:
--   ALTER TABLE "CouncilVoice" DROP COLUMN "targetModelId";

-- AlterTable
ALTER TABLE "CouncilVoice" ADD COLUMN "targetModelId" TEXT;
