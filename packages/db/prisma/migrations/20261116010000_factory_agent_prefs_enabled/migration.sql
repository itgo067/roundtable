-- «Usa tu agente»: agents are switched on in Providers and the orchestrator
-- decides who builds and who reviews (the per-role choice is gone). The table
-- is new in this release, so nothing in production holds data yet.
ALTER TABLE "FactoryAgentPrefs" ADD COLUMN "enabled" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "FactoryAgentPrefs" DROP COLUMN "build";
ALTER TABLE "FactoryAgentPrefs" DROP COLUMN "review";
