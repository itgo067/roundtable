import type { BrowserAgentConfig, BrowserProviderId } from './config';
import { createHttpBrowserDriver, type BrowserDriver } from './driver';

/**
 * `BrowserProvider`: who runs the cloud browsers (docs/browser-agent.md,
 * «Providers»). The `browse` tool only talks to a `BrowserDriver`; this picks
 * it from `BROWSER_PROVIDER`.
 *
 * - `self` (default): our browser service (docker/browser), on a separate
 *   worker box in production. Built.
 * - `cloudflare` (Browser Rendering), `steel`, `browserbase`: managed
 *   fallbacks for when the worker box is full or down. The seam and the
 *   configuration exist; the adapters are NOT built yet, so selecting one
 *   leaves the tool unavailable (logged) instead of guessing an API.
 */
export interface BrowserProvider {
  id: BrowserProviderId;
  /** False while the adapter is not built: the tool is not offered. */
  ready: boolean;
  driver: BrowserDriver | null;
}

export function createBrowserProvider(config: BrowserAgentConfig): BrowserProvider {
  switch (config.provider) {
    case 'self':
      return { id: 'self', ready: true, driver: createHttpBrowserDriver(config) };
    default:
      return { id: config.provider, ready: false, driver: null };
  }
}
