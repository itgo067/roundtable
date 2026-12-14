-- Cloud computer: one row per user with a computer, a cache of what the
-- computer service reports (state, plan, container, volume, last activity)
-- for «Plan y uso» and the daily reaper. Create-only: one new table; existing
-- rows are untouched. No foreign key to "User" on purpose (the row outlives a
-- deleted account until the reaper removes its computer). See docs/computer.md.
-- Rollback (after reverting the code; the computers themselves live on the
-- computer box, delete them there first if needed):
--   DROP TABLE "UserComputer";

-- CreateTable
CREATE TABLE "UserComputer" (
    "userId" TEXT NOT NULL,
    "planId" TEXT,
    "state" TEXT NOT NULL,
    "containerId" TEXT,
    "volume" TEXT,
    "lastActiveAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "UserComputer_pkey" PRIMARY KEY ("userId")
);
