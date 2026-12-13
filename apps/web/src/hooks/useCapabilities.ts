import { useEffect, useState } from 'react';
import { apiGet } from '../lib/api-client';

export type Edition = 'self_host' | 'desktop';

/**
 * Which computer runs the agent's work (docs/computer.md): local (desktop:
 * this device) or self (the server running the open-source code).
 */
export type ComputerKind = 'local' | 'self';

/** GET /capabilities: what this instance offers (docs/editions.md). */
export interface Capabilities {
  edition: Edition;
  /** A computer service is configured on the instance. */
  computer: boolean;
  computerKind: ComputerKind;
  /** Self-host: the admin turned on per-user isolated computers. */
  computerPool: boolean;
}

/** The kind an edition implies (older API builds do not report `computerKind`). */
export function kindForEdition(edition: Edition): ComputerKind {
  return edition === 'desktop' ? 'local' : 'self';
}

const FALLBACK: Capabilities = {
  edition: 'self_host',
  computer: false,
  computerKind: 'self',
  computerPool: false,
};
let cached: Promise<Capabilities> | null = null;

export function loadCapabilities(): Promise<Capabilities> {
  if (cached) return cached;
  const pending: Promise<Capabilities> = apiGet<Partial<Capabilities>>('/capabilities')
    .then((c): Capabilities => {
      const edition: Edition = c?.edition === 'desktop' ? 'desktop' : 'self_host';
      const kind = c?.computerKind;
      return {
        edition,
        computer: c?.computer === true,
        computerKind: kind === 'local' || kind === 'self' ? kind : kindForEdition(edition),
        computerPool: c?.computerPool === true,
      };
    })
    .catch(() => {
      cached = null;
      return FALLBACK;
    });
  cached = pending;
  return pending;
}

/** Test helper. */
export function resetCapabilities(): void {
  cached = null;
}

/**
 * Runtime capabilities; self-host until the API answers.
 * `loaded` tells a section that must not flash the wrong edition to wait.
 */
export function useCapabilities(): Capabilities & { loaded: boolean } {
  const [caps, setCaps] = useState<Capabilities & { loaded: boolean }>({
    ...FALLBACK,
    loaded: false,
  });
  useEffect(() => {
    let alive = true;
    void loadCapabilities().then((c) => {
      if (alive) setCaps({ ...c, loaded: true });
    });
    return () => {
      alive = false;
    };
  }, []);
  return caps;
}
