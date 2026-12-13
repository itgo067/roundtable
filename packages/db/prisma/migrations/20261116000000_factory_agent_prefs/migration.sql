-- «Usa tu agente»: the agent CLI each person chose for the factory (create-only).
CREATE TABLE "FactoryAgentPrefs" (
    "userId" TEXT NOT NULL,
    "build" TEXT,
    "review" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FactoryAgentPrefs_pkey" PRIMARY KEY ("userId")
);
