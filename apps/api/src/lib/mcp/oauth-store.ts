import type { Prisma } from '@chat/db';
import { prisma } from '../db';
import type { McpOAuthStore, OAuthGrantData } from './oauth';

/** Prisma-backed `McpOAuthStore` (tables McpOAuthClient / McpOAuthFlow / McpOAuthGrant). */
export const prismaOAuthStore: McpOAuthStore = {
  findClient: (authServerUrl, redirectUri) =>
    prisma.mcpOAuthClient.findUnique({
      where: { authServerUrl_redirectUri: { authServerUrl, redirectUri } },
    }),
  getClient: (id) => prisma.mcpOAuthClient.findUnique({ where: { id } }),
  saveClient: (row) =>
    prisma.mcpOAuthClient.upsert({
      where: {
        authServerUrl_redirectUri: {
          authServerUrl: row.authServerUrl,
          redirectUri: row.redirectUri,
        },
      },
      create: row,
      update: row,
    }),
  deleteClient: async (id) => {
    await prisma.mcpOAuthClient.deleteMany({ where: { id } });
  },
  createFlow: async (row) => {
    // Housekeeping: expired flows of anyone are dropped on each new start.
    await prisma.mcpOAuthFlow.deleteMany({ where: { expiresAt: { lt: new Date() } } });
    await prisma.mcpOAuthFlow.create({
      data: { ...row, metadata: row.metadata as Prisma.InputJsonValue },
    });
  },
  takeFlow: async (stateHash) => {
    const flow = await prisma.mcpOAuthFlow.findUnique({ where: { stateHash } });
    if (!flow) return null;
    // Single use: only the request that actually deletes the row proceeds.
    const { count } = await prisma.mcpOAuthFlow.deleteMany({ where: { id: flow.id } });
    return count === 1 ? flow : null;
  },
  getGrant: (serverId) => prisma.mcpOAuthGrant.findUnique({ where: { serverId } }),
  saveGrant: async (serverId, data: OAuthGrantData) => {
    const row = { ...data, metadata: data.metadata as Prisma.InputJsonValue };
    await prisma.mcpOAuthGrant.upsert({
      where: { serverId },
      create: { serverId, ...row },
      update: row,
    });
  },
};
