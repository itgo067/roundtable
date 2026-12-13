-- Connectors directory, automatic part: remote MCP servers found in the
-- official MCP Registry (registry.modelcontextprotocol.io) and probed by the
-- daily sync (apps/api/src/lib/mcp/registry.ts). Instance-wide, no user data.
-- See docs/connectors.md.
-- Create-only: one new table and its indexes; existing tables and rows are
-- untouched. Connected servers keep their own McpServer rows (catalogId
-- `reg:<slug>`), so dropping this table never disconnects anyone.
-- Rollback (after reverting the code, or set MCP_REGISTRY_SYNC=false to keep
-- the code and stop the sync):
--   DROP TABLE "McpRegistryServer";

-- CreateTable
CREATE TABLE "McpRegistryServer" (
    "id" TEXT NOT NULL,
    "registryName" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "transport" TEXT NOT NULL,
    "auth" TEXT,
    "websiteUrl" TEXT,
    "iconUrl" TEXT,
    "version" TEXT,
    "ok" BOOLEAN NOT NULL DEFAULT false,
    "lastError" TEXT,
    "checkedAt" TIMESTAMP(3),
    "lastOkAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "McpRegistryServer_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "McpRegistryServer_registryName_key" ON "McpRegistryServer"("registryName");

-- CreateIndex
CREATE UNIQUE INDEX "McpRegistryServer_url_key" ON "McpRegistryServer"("url");

-- CreateIndex
CREATE INDEX "McpRegistryServer_lastOkAt_idx" ON "McpRegistryServer"("lastOkAt");
