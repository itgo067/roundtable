import { Router, type Response } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { authMiddleware, type AuthenticatedRequest } from '../middleware/auth';
import { validateBody } from '../middleware/validate';
import { ComputerServiceError } from '../lib/computer/client';
import { computerClient } from '../lib/computer/provider';
import {
  computerResourcesFor,
  ComputerHoursExhaustedError,
  computerView,
  ComputerUnavailableError,
  deleteComputer,
  sleepComputer,
  wakeComputer,
} from '../lib/computer/service';
import type { ComputerHours } from '../lib/computer/usage';

/**
 * The user's computer (docs/computer.md). Used by Ajustes → Computadora.
 *
 *   GET    /computer                       state, plan resources, live use (CPU, RAM, disk),
 *                                          this month's awake hours
 *   POST   /computer/wake                  «Despertar» (creates it the first time;
 *                                          403 HOURS_EXHAUSTED past the month's hours)
 *   POST   /computer/sleep                 «Dormir» (files stay)
 *   DELETE /computer   { confirm: true }   deletes it AND its files
 *   GET    /computer/preview/:port/*       a web server running in it (sandboxed)
 *
 * Without COMPUTER_SERVICE_URL every route answers 501 PENDING_INFRA (GET
 * says `available: false`). Resources come from the plan (cloud) or the
 * admin's pool (self-host), never from the request.
 */
const router = Router();

const lifecycleLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 20,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  skip: () => process.env.NODE_ENV === 'test',
  message: { error: 'Demasiadas solicitudes. Espera un momento.' },
});

const SERVICE_ERRORS: Record<string, { status: number; code: string; error: string }> = {
  capacity: {
    status: 503,
    code: 'CAPACITY',
    error: 'No hay capacidad para encender tu computadora ahora. Inténtalo en unos minutos.',
  },
  plan_exceeds_limits: {
    status: 400,
    code: 'PLAN_EXCEEDS_LIMITS',
    error: 'Tu plan pide más recursos de los que admite el servidor de computadoras.',
  },
  asleep: {
    status: 409,
    code: 'ASLEEP',
    error: 'Tu computadora está dormida. Despiértala primero.',
  },
  absent: { status: 404, code: 'ABSENT', error: 'Todavía no tienes una computadora.' },
};

/** Why a cloud computer is not created yet for an unverified account. */
export const EMAIL_UNVERIFIED_MESSAGE =
  'Tu computadora necesita un correo verificado. Abre el enlace que te enviamos o pide otro con «Reenviar verificación»; también puedes vincular Google o GitHub en Ajustes → Perfil.';

const RESET_DATE = new Intl.DateTimeFormat('es', {
  day: 'numeric',
  month: 'long',
  timeZone: 'UTC',
});

/** Why a wake was refused at the monthly cap, with the reset date. */
export function hoursExhaustedMessage(hours: ComputerHours): string {
  const limit = Math.round((hours.limitSeconds ?? 0) / 3600);
  return `Usaste las ${limit} horas de tu computadora de este mes. Se renuevan el ${RESET_DATE.format(new Date(hours.resetsAt))}.`;
}

/** Maps lifecycle errors to the HTTP answer. */
export function sendComputerError(req: AuthenticatedRequest, res: Response, err: unknown): void {
  if (err instanceof ComputerHoursExhaustedError) {
    res.status(403).json({
      error: hoursExhaustedMessage(err.hours),
      code: 'HOURS_EXHAUSTED',
      hours: err.hours,
    });
    return;
  }
  if (err instanceof ComputerUnavailableError) {
    if (err.reason === 'not_configured') {
      res.status(501).json({
        error: 'La computadora en la nube está pendiente de infraestructura.',
        code: 'PENDING_INFRA',
      });
    } else if (err.reason === 'email_unverified') {
      res.status(403).json({
        error: EMAIL_UNVERIFIED_MESSAGE,
        code: 'EMAIL_UNVERIFIED',
      });
    } else {
      res
        .status(403)
        .json({ error: 'Tu cuenta no tiene una computadora en la nube.', code: 'NO_PLAN' });
    }
    return;
  }
  if (err instanceof ComputerServiceError && SERVICE_ERRORS[err.code]) {
    const e = SERVICE_ERRORS[err.code]!;
    res.status(e.status).json({ error: e.error, code: e.code });
    return;
  }
  req.log?.error?.(
    { err: err instanceof Error ? err.message : String(err) },
    'computer: service call failed'
  );
  res.status(502).json({
    error: 'No se pudo contactar a tu computadora. Inténtalo de nuevo.',
    code: 'UNREACHABLE',
  });
}

router.get('/', authMiddleware, async (req: AuthenticatedRequest, res) => {
  try {
    res.json(await computerView(req.userId!));
  } catch (err) {
    sendComputerError(req, res, err);
  }
});

router.post('/wake', authMiddleware, lifecycleLimiter, async (req: AuthenticatedRequest, res) => {
  try {
    res.json(await wakeComputer(req.userId!));
  } catch (err) {
    sendComputerError(req, res, err);
  }
});

router.post('/sleep', authMiddleware, lifecycleLimiter, async (req: AuthenticatedRequest, res) => {
  try {
    res.json(await sleepComputer(req.userId!));
  } catch (err) {
    sendComputerError(req, res, err);
  }
});

const DeleteSchema = z.object({ confirm: z.literal(true) }).strict();

router.delete(
  '/',
  authMiddleware,
  lifecycleLimiter,
  validateBody(DeleteSchema),
  async (req: AuthenticatedRequest, res) => {
    try {
      await deleteComputer(req.userId!);
      res.json({ deleted: true });
    } catch (err) {
      sendComputerError(req, res, err);
    }
  }
);

/**
 * Response headers a preview passes through (allowlist). Anything else from
 * the computer's server (Clear-Site-Data, Set-Cookie, CORS, Refresh, Link, its
 * own CSP…) would act on the app's origin, so it is dropped.
 */
const PASS = new Set([
  'content-type',
  'content-language',
  'etag',
  'last-modified',
  'location',
  'vary',
]);

/** Largest preview answer the API relays (it is buffered in memory). */
export const PREVIEW_MAX_BYTES = 20 * 1024 * 1024;

/**
 * A path segment the URL parser would treat as «.» / «..» (also «%2e», and
 * «\» as a separator): it would climb out of `/preview/<port>` into the
 * computer service's other routes.
 */
export function previewPathEscapes(path: string): boolean {
  return path.split(/[/\\]/).some((seg) => /^(?:\.|%2e){1,2}$/i.test(seg));
}

/** The upstream body, or null when it is larger than `max` bytes. */
export async function readCapped(
  upstream: globalThis.Response,
  max: number
): Promise<Buffer | null> {
  const declared = Number(upstream.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > max) {
    await upstream.body?.cancel().catch(() => undefined);
    return null;
  }
  if (!upstream.body) return Buffer.alloc(0);
  const reader = upstream.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

/**
 * GET-only preview of a web server in the computer (e.g. a dev server on
 * 5173). The page is served from the API origin, so it is SANDBOXED (CSP
 * `sandbox` without `allow-same-origin`: an opaque origin with no access to
 * the app's cookies or storage) and never sets cookies.
 */
router.get(
  /^\/preview\/(\d{4,5})(\/.*)?$/,
  authMiddleware,
  async (req: AuthenticatedRequest, res: Response) => {
    const client = computerClient();
    if (!client || !(await computerResourcesFor(req.userId!))) {
      res
        .status(501)
        .json({ error: 'La computadora en la nube no está disponible.', code: 'PENDING_INFRA' });
      return;
    }
    const params = req.params as unknown as Record<string, string | undefined>;
    const port = Number(params[0]);
    const rest = params[1] ?? '/';
    if (previewPathEscapes(rest)) {
      res.status(400).json({ error: 'Ruta no válida.' });
      return;
    }
    const query = req.originalUrl.includes('?')
      ? req.originalUrl.slice(req.originalUrl.indexOf('?'))
      : '';
    try {
      const upstream = await client.preview(req.userId!, port, `${rest}${query}`, {
        method: 'GET',
        headers: { accept: String(req.headers.accept ?? '*/*') },
      });
      const body = await readCapped(upstream, PREVIEW_MAX_BYTES);
      if (!body) {
        res.status(502).json({ error: 'La respuesta de la vista previa es demasiado grande.' });
        return;
      }
      res.status(upstream.status);
      upstream.headers.forEach((value, key) => {
        if (PASS.has(key.toLowerCase())) res.setHeader(key, value);
      });
      res.setHeader(
        'Content-Security-Policy',
        'sandbox allow-scripts allow-forms allow-popups allow-modals'
      );
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'no-store');
      res.end(body);
    } catch (err) {
      sendComputerError(req, res, err);
    }
  }
);

export default router;
