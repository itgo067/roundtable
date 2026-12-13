import { isImagineEnabled } from '../config';

/**
 * The software factory (openspec/changes/imagine-factory) stays behind its
 * flag until the switch (design §7): `IMAGINE_FACTORY=true` AND Imagine on.
 * Off: the old engine runs as before and the factory's routes answer 404.
 */
export function isImagineFactoryEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return isImagineEnabled(env) && env.IMAGINE_FACTORY === 'true';
}
