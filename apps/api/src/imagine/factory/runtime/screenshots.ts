import type { ComputerClient } from '../../../lib/computer/client';
import { FACTORY_ROOT, isValidSlug } from './paths';
import { SHOTS_DIR } from './project-ops';

/**
 * Reading the captures back (the orchestrator's evaluator hands them to the
 * independent visual verifier). Only PNGs the runtime wrote, i.e.
 * `/home/dev/imagine/<slug>/.factory/shots/<name>.png`; anything else is
 * refused before it reaches the computer.
 */

/** Largest capture read back (a 1280×800 PNG is far below this). */
export const SCREENSHOT_MAX_BYTES = 8 * 1024 * 1024;

const SHOT = new RegExp(
  `^${FACTORY_ROOT.replace(/\//g, '\\/')}\\/([a-z0-9][a-z0-9-]{0,62})\\/${SHOTS_DIR.replace(/[./]/g, (c) => `\\${c}`)}\\/[A-Za-z0-9_-]{1,120}\\.png$`
);

export function isScreenshotPath(path: string): boolean {
  const m = SHOT.exec(path);
  return !!m && isValidSlug(m[1]!);
}

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** The bytes of a capture (throws on a path that is not one, or a non-PNG). */
export async function loadScreenshot(
  computer: ComputerClient,
  userId: string,
  path: string
): Promise<Buffer> {
  if (!isScreenshotPath(path)) throw new Error(`not a factory screenshot: ${path}`);
  const data = await computer.readFile(userId, path);
  if (data.length > SCREENSHOT_MAX_BYTES) throw new Error('screenshot too large');
  if (!data.subarray(0, 8).equals(PNG_MAGIC)) throw new Error('not a PNG');
  return data;
}

/**
 * The evaluator's `loadImage` hook (orchestrator/evaluator.ts, `EvaluateDeps`):
 * `{ mimeType, base64 }`, or null when the capture cannot be read.
 */
export function screenshotLoader(computer: ComputerClient, userId: string) {
  return async (path: string): Promise<{ mimeType: string; base64: string } | null> => {
    try {
      const data = await loadScreenshot(computer, userId, path);
      return { mimeType: 'image/png', base64: data.toString('base64') };
    } catch {
      return null;
    }
  };
}
