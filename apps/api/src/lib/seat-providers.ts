import type { ModelCapability, ProviderPlugin } from '@chat/sdk';
import { prisma } from './db';
import { getProvider } from './provider-registry';
import { resolveProviderCredential, type RuntimeProviderCredential } from './provider-credentials';
import type { UsageSource } from './usage-events';
import type { ReceiptUsage } from './run-receipt';

/**
 * Who answers for each model of a multi-model mesa (Consejo, Mezcla): the
 * user's own connected provider (their key, subscription or local model).
 */

export interface SeatRunner {
  provider: ProviderPlugin;
  apiKey: string;
  /** The stored credential (memory extraction, titles). */
  credential: RuntimeProviderCredential;
}

export type SeatRunners = Map<string, SeatRunner>;

export const runnerKey = (m: { provider: string; modelId: string }) => `${m.provider}:${m.modelId}`;

/** Credentials of the user's connected AND enabled providers (a failing one is skipped). */
export async function loadOwnCredentials(
  userId: string,
  onError?: (providerId: string, err: unknown) => void
): Promise<Map<string, RuntimeProviderCredential>> {
  const configs = await prisma.providerConfig.findMany({
    where: { userId, isActive: true, enabled: true },
  });
  const out = new Map<string, RuntimeProviderCredential>();
  await Promise.all(
    configs.map(async (config) => {
      try {
        out.set(config.providerId, await resolveProviderCredential(config, prisma));
      } catch (err) {
        onError?.(config.providerId, err);
      }
    })
  );
  return out;
}

/** True when an own-key model's adapter resolves with the stored credential. */
export function ownRunnable(
  credentials: Map<string, RuntimeProviderCredential>,
  model: { provider: string }
): boolean {
  const credential = credentials.get(model.provider);
  return Boolean(credential && getProvider(model.provider, credential.options));
}

/**
 * Resolves one runner per distinct model (two seats of one model share it:
 * the provider is stateless).
 */
export async function resolveSeatRunners(
  _userId: string,
  models: ReadonlyArray<Pick<ModelCapability, 'provider' | 'modelId'> & Partial<ModelCapability>>,
  credentials: Map<string, RuntimeProviderCredential>
): Promise<SeatRunners> {
  const out: SeatRunners = new Map();
  for (const m of models) {
    const key = runnerKey(m);
    if (out.has(key)) continue;
    const credential = credentials.get(m.provider);
    const provider = credential ? getProvider(m.provider, credential.options) : undefined;
    if (credential && provider) out.set(key, { provider, apiKey: credential.apiKey, credential });
  }
  return out;
}

/** The usage row of one seat's call. */
export function seatUsage(response: {
  provider: string;
  model: string;
  inputTokens?: number;
  outputTokens?: number;
  latencyMs?: number;
}): UsageSource {
  return {
    provider: response.provider,
    model: response.model,
    inputTokens: response.inputTokens,
    outputTokens: response.outputTokens,
    latencyMs: response.latencyMs,
  };
}

/** The receipt line of one seat's call (per seat: two seats of a model are two rows). */
export function seatReceiptUsage(
  source: UsageSource,
  seat: { seatId?: string; angle?: string }
): ReceiptUsage {
  return {
    provider: source.provider,
    modelId: source.model,
    inputTokens: source.inputTokens,
    outputTokens: source.outputTokens,
    ...(seat.seatId ? { seatId: seat.seatId } : {}),
    ...(seat.angle ? { angle: seat.angle } : {}),
  };
}
