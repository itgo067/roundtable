import { createComputerClient, type ComputerClient } from './client';
import { getComputerConfig, type ComputerConfig, type ComputerProviderId } from './config';

/**
 * `ComputerProvider`: who runs the per-user cloud computers (docs/computer.md,
 * «Providers»). Everything above it (routes, the Imagine tools) only talks
 * to a `ComputerClient`.
 *
 * Only `self`: our computer service (docker/computer), on the instance's
 * own server or the person's machine. No rented computers.
 */
export interface ComputerProvider {
  id: ComputerProviderId;
  /** False while the adapter is not built: the computer is unavailable. */
  ready: boolean;
  client: ComputerClient | null;
}

export function createComputerProvider(config: ComputerConfig): ComputerProvider {
  return { id: config.provider, ready: true, client: createComputerClient(config) };
}

let override: ComputerClient | null | undefined;

/** Test seam: force a client (null = none); undefined restores the env. */
export function setComputerClientForTests(client: ComputerClient | null | undefined): void {
  override = client;
}

let cached: { key: string; client: ComputerClient | null } | null = null;

/** The client of the configured provider, or null when computers are off here. */
export function computerClient(env: NodeJS.ProcessEnv = process.env): ComputerClient | null {
  if (override !== undefined) return override;
  const config = getComputerConfig(env);
  if (!config) return null;
  // One client per configuration, reused across requests.
  const key = JSON.stringify(config);
  if (cached?.key === key) return cached.client;
  const provider = createComputerProvider(config);
  cached = { key, client: provider.ready ? provider.client : null };
  return cached.client;
}
