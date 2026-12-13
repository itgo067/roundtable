/**
 * Which edition this instance is (docs/editions.md). Roundtable is open
 * source with no payments, no credits and no plans anywhere: every model is
 * the person's own (their keys, subscriptions or local models) and every
 * computer runs on their machine or on the instance's own server.
 *
 *   self_host (default)  a server that runs the code (a public instance for
 *                        people to try is one): the only limits are the
 *                        admin's safety settings and the hardware.
 *   desktop              the desktop app: local, the device is the computer.
 */
export type Edition = 'self_host' | 'desktop';

export function getEdition(env: NodeJS.ProcessEnv = process.env): Edition {
  const raw = (env.EDITION ?? '').trim().toLowerCase().replace('-', '_');
  return raw === 'desktop' ? 'desktop' : 'self_host';
}

/**
 * Which computer runs the agent's work, as users see it (docs/computer.md,
 * Ajustes → Computadora):
 *
 *   local   the desktop app: this device
 *   self    a server that runs the open-source code (per-user isolated
 *           computers only when the admin turns the pool on)
 */
export type ComputerKind = 'local' | 'self';

export function computerKind(edition: Edition = getEdition()): ComputerKind {
  return edition === 'desktop' ? 'local' : 'self';
}
