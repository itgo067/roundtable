-- Connectors directory: remote MCP servers connected with OAuth 2.1 + PKCE
-- (MCP authorization spec). The OAuth clients this instance registered
-- (dynamic client registration), the authorizations in progress (popup) and
-- the encrypted tokens of each connected server, plus the directory entry a
-- server came from. See docs/connectors.md.
-- Create-only: three new tables and one nullable column; existing rows are
-- untouched.
-- Rollback (after reverting the code; OAuth-connected servers stop working,
-- delete them first: DELETE FROM "McpServer" WHERE "authType" = 'oauth'):
--   DROP TABLE "McpOAuthGrant";
--   DROP TABLE "McpOAuthFlow";
--   DROP TABLE "McpOAuthClient";
--   ALTER TABLE "McpServer" DROP COLUMN "catalogId";

-- AlterTable
ALTER TABLE "McpServer" ADD COLUMN     "catalogId" TEXT;

-- CreateTable
CREATE TABLE "McpOAuthClient" (
    "id" TEXT NOT NULL,
    "authServerUrl" TEXT NOT NULL,
    "redirectUri" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "clientSecretEnc" TEXT,
    "clientSecretExpiresAt" TIMESTAMP(3),
    "tokenEndpointAuthMethod" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "McpOAuthClient_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "McpOAuthFlow" (
    "id" TEXT NOT NULL,
    "stateHash" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "catalogId" TEXT,
    "name" TEXT NOT NULL,
    "serverUrl" TEXT NOT NULL,
    "serverId" TEXT,
    "clientRowId" TEXT NOT NULL,
    "authServerUrl" TEXT NOT NULL,
    "metadata" JSONB NOT NULL,
    "resource" TEXT,
    "scope" TEXT,
    "codeVerifierEnc" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "McpOAuthFlow_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "McpOAuthGrant" (
    "id" TEXT NOT NULL,
    "serverId" TEXT NOT NULL,
    "clientRowId" TEXT NOT NULL,
    "authServerUrl" TEXT NOT NULL,
    "metadata" JSONB NOT NULL,
    "resource" TEXT,
    "scope" TEXT,
    "accessTokenEnc" TEXT NOT NULL,
    "refreshTokenEnc" TEXT,
    "expiresAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "McpOAuthGrant_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "McpOAuthClient_authServerUrl_redirectUri_key" ON "McpOAuthClient"("authServerUrl", "redirectUri");

-- CreateIndex
CREATE UNIQUE INDEX "McpOAuthFlow_stateHash_key" ON "McpOAuthFlow"("stateHash");

-- CreateIndex
CREATE INDEX "McpOAuthFlow_userId_idx" ON "McpOAuthFlow"("userId");

-- CreateIndex
CREATE INDEX "McpOAuthFlow_expiresAt_idx" ON "McpOAuthFlow"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "McpOAuthGrant_serverId_key" ON "McpOAuthGrant"("serverId");

-- AddForeignKey
ALTER TABLE "McpOAuthFlow" ADD CONSTRAINT "McpOAuthFlow_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "McpOAuthGrant" ADD CONSTRAINT "McpOAuthGrant_serverId_fkey" FOREIGN KEY ("serverId") REFERENCES "McpServer"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "McpOAuthGrant" ADD CONSTRAINT "McpOAuthGrant_clientRowId_fkey" FOREIGN KEY ("clientRowId") REFERENCES "McpOAuthClient"("id") ON DELETE CASCADE ON UPDATE CASCADE;

