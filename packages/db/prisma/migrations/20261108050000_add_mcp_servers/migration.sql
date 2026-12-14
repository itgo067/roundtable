-- Remote MCP servers connected by a user (Settings > MCP). Per-user, never shared.
-- Rollback: DROP TABLE "McpServer";

-- CreateTable
CREATE TABLE "McpServer" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "transport" TEXT NOT NULL DEFAULT 'auto',
    "authType" TEXT NOT NULL DEFAULT 'none',
    "authHeaderName" TEXT,
    "encryptedSecret" TEXT,
    "maskedSecret" TEXT,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "toolsCache" JSONB,
    "toolsFetchedAt" TIMESTAMP(3),
    "disabledTools" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "autoApprovedTools" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "McpServer_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "McpServer_userId_idx" ON "McpServer"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "McpServer_userId_slug_key" ON "McpServer"("userId", "slug");

-- AddForeignKey
ALTER TABLE "McpServer" ADD CONSTRAINT "McpServer_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
