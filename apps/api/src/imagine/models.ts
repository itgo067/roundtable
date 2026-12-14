import { getModel, route } from '@chat/router';
import type { TaskType } from '@chat/sdk';
import {
  loadRoutingScope,
  selectAllConfiguredProviders,
  type SelectedProvider,
} from '../lib/select-provider';
import { resolveProviderCredential } from '../lib/provider-credentials';
import { getProvider } from '../lib/provider-registry';
import { prisma } from '../lib/db';
import {
  isChatModel,
  isInUserScope,
  loadUserModelScope,
  type UserModelScope,
} from '../lib/model-availability';
import { ROLES, type Role } from './engine';

/**
 * Who sits in each seat of the team. With Auto (the default), each role is
 * routed by its own task type over the user's own models; with seated
 * models («provider:modelId»), the roles take them in turn (one model can
 * hold several seats). Returns up to 3 candidates per role: the engine's
 * caller falls back to the next when one fails (quota, outage).
 */
export const ROLE_TASK: Readonly<Record<Role, TaskType>> = {
  plan: 'reasoning',
  design: 'writing',
  build: 'coding',
  review: 'reasoning',
  publish: 'writing',
};

export type TeamCandidates = Record<Role, SelectedProvider[]>;

async function resolveSeat(
  userId: string,
  key: string,
  scope: UserModelScope
): Promise<SelectedProvider | null> {
  const at = key.indexOf(':');
  if (at <= 0) return null;
  const model = getModel(key.slice(0, at), key.slice(at + 1));
  if (!model) return null;
  // Same rule as every picker: enabled provider, active model, chat-capable.
  if (!isInUserScope(scope, model.provider, model.modelId)) return null;
  if (!isChatModel(model.provider, model.modelId)) return null;
  const config = await prisma.providerConfig.findUnique({
    where: { userId_providerId: { userId, providerId: model.provider } },
  });
  if (!config || !config.isActive || config.enabled === false) return null;
  const credential = await resolveProviderCredential(config, prisma);
  const provider = getProvider(model.provider, credential.options);
  return provider ? { model, provider, credential } : null;
}

export async function pickTeam(
  userId: string,
  request: string,
  seated: string[] | null
): Promise<TeamCandidates> {
  const out = {} as TeamCandidates;
  if (seated && seated.length > 0) {
    const scope = await loadUserModelScope(userId);
    const resolved = (await Promise.all(seated.map((k) => resolveSeat(userId, k, scope)))).filter(
      (s): s is SelectedProvider => s !== null
    );
    if (resolved.length > 0) {
      ROLES.forEach((role, i) => {
        const first = resolved[i % resolved.length]!;
        out[role] = [first, ...resolved.filter((s) => s !== first)].slice(0, 3);
      });
      return out;
    }
  }
  const isAvailable = await loadRoutingScope(userId);
  const byTask = new Map<TaskType, SelectedProvider[]>();
  for (const role of ROLES) {
    const task = ROLE_TASK[role];
    if (!byTask.has(task)) {
      const decision = route(
        { messages: [{ role: 'user', content: request }], model: '' },
        {},
        { task, ...(isAvailable ? { isAvailable } : {}) }
      );
      byTask.set(task, (await selectAllConfiguredProviders(decision, userId)).slice(0, 3));
    }
    out[role] = byTask.get(task)!;
  }
  return out;
}
