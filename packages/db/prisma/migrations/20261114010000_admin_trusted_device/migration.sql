-- Cloud admin (private module): «Confiar en este equipo». One trusted browser
-- per row lets an admin open the panel without typing the code for 30 days
-- (never a step-up). Only the sha256 of the cookie token is stored.
-- Create-only: one new table and its indexes; existing tables and rows are
-- untouched. No foreign key to "User" (same as the other admin tables).
-- Rollback (after reverting the code):
--   DROP TABLE "AdminTrustedDevice";

-- CreateTable
CREATE TABLE "AdminTrustedDevice" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "credentialTag" TEXT NOT NULL,
    "userAgent" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastUsedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AdminTrustedDevice_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "AdminTrustedDevice_tokenHash_key" ON "AdminTrustedDevice"("tokenHash");

-- CreateIndex
CREATE INDEX "AdminTrustedDevice_userId_idx" ON "AdminTrustedDevice"("userId");
