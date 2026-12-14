import dotenv from 'dotenv';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

// Load .env from the first place it exists: the current dir or the monorepo
// root. Makes `pnpm --filter @chat/api dev` (CWD=apps/api) behave the same as
// running from the repo root. In Docker the vars come from the environment, so
// a missing file is harmless.
for (const candidate of [resolve(process.cwd(), '.env'), resolve(process.cwd(), '../../.env')]) {
  if (existsSync(candidate)) {
    dotenv.config({ path: candidate });
    break;
  }
}

import express, { Router } from 'express';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import { validateEnv, corsOrigins } from './config/env';
import { prisma } from './lib/db';
import { logger, httpLogger } from './lib/logger';
import { notFoundHandler, errorHandler } from './middleware/error-handler';
import authRoutes from './routes/auth';
import authEmailRoutes from './routes/auth-email';
import chatRoutes from './routes/chat';
import multiRoutes from './routes/multi';
import councilRoutes from './routes/council';
import mixinRoutes from './routes/mixin';
import {
  chatRouter as imagineChatRoutes,
  projectRouter as imagineProjectRoutes,
} from './routes/imagine';
import { imagineHostMiddleware, imaginePublicRouter } from './imagine/serve';
import { imagineFactoryRouter, imagineLivePublicRouter } from './imagine/factory/live-preview';
import councilConfigRoutes from './routes/council-config';
import conversationRoutes from './routes/conversations';
import providerRoutes, { capabilityRegistryReady } from './routes/providers';
import providerAgentRoutes from './routes/provider-agents';
import { startCapabilityRegistryRefresh } from './services/model-registry';
import { startRouterStatsRefresh } from './services/router-learning';
import usageRoutes from './routes/usage';
import memoryRoutes from './routes/memory';
import integrationRoutes from './routes/integrations';
import skillRoutes from './routes/skills';
import deliverableRoutes from './routes/deliverables';
import mcpRoutes from './routes/mcp';
import mcpOAuthRoutes from './routes/mcp-oauth';
import mcpIconRoutes from './routes/mcp-icons';
import capabilitiesRoutes from './routes/capabilities';
import computerRoutes from './routes/computer';
import { startComputerReaper } from './lib/computer/service';
import { startDataRetention } from './lib/data-retention';
import { startRegistrySync } from './lib/mcp/registry';
import homeRoutes from './routes/home';
import assistantRoutes from './routes/assistant';
import { isDeliveryEnabled } from './assistant/infrastructure/config';
import { initializePricing } from './lib/model-pricing';
import { startBrowserRunReaper } from './lib/browser/reaper';
import { resolveDefaultExport } from './lib/optional-module';
import { opsStatsMiddleware } from './lib/ops-stats';

export const app = express();
const PORT = process.env.PORT ?? 4000;

// Number of reverse-proxy hops in front of the API, so Express reads the real
// client IP from X-Forwarded-For (critical for express-rate-limit per-client
// buckets, not one global bucket) and the protocol from X-Forwarded-Proto.
// Configurable so the SAME image is portable across topologies:
//   - container nginx exposed directly        → TRUST_PROXY=1 (default)
//   - behind a host nginx too (e.g. shared box) → TRUST_PROXY=2
// The value is the count of trusted hops from the right, so a client cannot
// spoof its IP by injecting its own X-Forwarded-For header.
const trustProxyHops = Number(process.env.TRUST_PROXY ?? 1);
app.set(
  'trust proxy',
  Number.isInteger(trustProxyHops) && trustProxyHops >= 0 ? trustProxyHops : 1
);

// Skip limits under test so the integration suite can fire many requests.
const skipInTest = () => process.env.NODE_ENV === 'test';

// Strict limit on auth: brute-force / credential-stuffing surface.
// Only applied to login, register, and OAuth endpoints — not to
// refresh, sessions, or profile (those are called automatically by
// the frontend and would exhaust the bucket on normal usage).
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  // Paths are MOUNT-RELATIVE: this runs under `app.use('/auth', ...)`, so Express
  // strips the prefix and req.path is "/login", not "/auth/login". Listing the
  // full "/auth/..." paths here matched nothing and silently disabled the limiter.
  skip: (req) =>
    skipInTest() || !['/login', '/register', '/google', '/link/google'].includes(req.path),
  message: { error: 'Too many authentication attempts, try again later' },
});

// Mail-sending and token endpoints (docs/email.md): per IP, on top of the
// per-account throttle in lib/email-tokens.ts (one mail per minute, 5 per hour).
// Mount-relative paths, like authLimiter.
export const EMAIL_LIMITED_PATHS = [
  '/password/forgot',
  '/password/reset',
  '/verify-email',
  '/verify-email/resend',
];
const emailLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  skip: (req) => skipInTest() || req.method !== 'POST' || !EMAIL_LIMITED_PATHS.includes(req.path),
  message: { error: 'Too many requests, try again later', code: 'rate_limited' },
});

// Looser limit on chat: protects providers/cost from request floods. Only
// model calls count: re-attaching to a running stream (GET) costs nothing,
// and counting it (or the Council config reads, mounted here before) let
// ordinary navigation exhaust the bucket and 429 the Council settings.
const chatLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 30,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  skip: (req) => skipInTest() || req.method === 'GET',
  message: { error: 'Too many requests, slow down' },
});

// Imagine's generated apps (preview + published) carry their own sandbox
// headers (CSP sandbox, CORS for the opaque origin), so they are served
// before helmet / CORS. Off unless IMAGINE_ENABLED=true (docs/imagine.md).
app.use(imagineHostMiddleware());
app.use(imaginePublicRouter());
// Factory live preview (own sandbox headers, raw bodies): off unless IMAGINE_FACTORY=true.
app.use(imagineLivePublicRouter());

app.use(helmet());
app.use(cors({ origin: corsOrigins(), credentials: true }));
app.use(express.json({ limit: '10mb' }));
app.use(cookieParser());

// Per-request structured logging + correlation id (x-request-id). Adds req.log.
app.use(httpLogger);
// Server-error counters by route template (no user data); read by the operator panel.
app.use(opsStatsMiddleware);

// Liveness — process is up. Cheap, no dependencies.
app.get('/health', (_req, res) => {
  res.json({ status: 'ok' });
});

// Readiness — can we actually serve traffic (DB reachable)?
app.get('/ready', async (_req, res) => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    res.json({ status: 'ready' });
  } catch {
    res.status(503).json({ status: 'not ready', db: 'down' });
  }
});

app.use('/auth', authLimiter, authRoutes);
app.use('/auth', emailLimiter, authEmailRoutes);
app.use('/chat', chatLimiter, chatRoutes);
app.use('/chat', chatLimiter, multiRoutes);
app.use('/chat', chatLimiter, councilRoutes);
app.use('/chat', chatLimiter, mixinRoutes);
app.use('/chat', chatLimiter, imagineChatRoutes);
app.use('/imagine/factory', imagineFactoryRouter());
app.use('/imagine', imagineProjectRoutes);
app.use('/council/config', councilConfigRoutes);
app.use('/conversations', conversationRoutes);
app.use('/providers/agents', providerAgentRoutes);
app.use('/providers', providerRoutes);
app.use('/usage', usageRoutes);
app.use('/memory', memoryRoutes);
app.use('/capabilities', capabilitiesRoutes);
// Cloud computer (docs/computer.md): 501 until COMPUTER_SERVICE_URL is set.
app.use('/computer', computerRoutes);
// Admin is a PRIVATE, optional module (src/admin/, excluded from the public
// mirror). It is loaded through a specifier TypeScript does not resolve, so the
// public build compiles without the folder; when absent, /admin/* is a 404.
// It may also bring a public router (first-party analytics beacon, mounted at
// /e) and a start hook; both are optional.
const adminSlot = Router();
const adminPublicSlot = Router();
app.use('/admin', adminSlot);
app.use('/e', adminPublicSlot);
interface AdminModule {
  router: Router;
  publicRouter?: Router;
  start?: () => void;
}
let adminStart: (() => void) | undefined;
export const adminReady: Promise<boolean> = (async () => {
  const specifier = './admin/index.js';
  try {
    // CommonJS build vs ESM (vitest) wrap the default export differently.
    const mod = resolveDefaultExport(
      await import(specifier),
      (v): v is Router | AdminModule =>
        typeof v === 'function' || (typeof v === 'object' && v !== null && 'router' in v)
    );
    if (!mod) throw new TypeError('Admin module has no default router');
    const admin: AdminModule = typeof mod === 'function' ? { router: mod } : mod;
    adminSlot.use(admin.router);
    if (admin.publicRouter) adminPublicSlot.use(admin.publicRouter);
    adminStart = admin.start;
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (
      code !== 'ERR_MODULE_NOT_FOUND' &&
      code !== 'MODULE_NOT_FOUND' &&
      !/Cannot find module|Failed to load url|Failed to resolve import/.test(String(err))
    ) {
      logger.error({ err }, 'Admin module failed to load');
    }
    return false;
  }
})();
app.use('/integrations', integrationRoutes);
app.use('/skills', skillRoutes);
app.use('/deliverables', deliverableRoutes);
app.use('/mcp', mcpIconRoutes);
app.use('/mcp', mcpOAuthRoutes);
app.use('/mcp', mcpRoutes);
app.use('/assistant', assistantRoutes);
app.use('/home', homeRoutes);

// Terminal handlers — must come after all routes.
app.use(notFoundHandler);
app.use(errorHandler);

if (process.env.NODE_ENV !== 'test') {
  validateEnv();

  Promise.all([capabilityRegistryReady, adminReady]).then(() => {
    startCapabilityRegistryRefresh();
    // Auto's learning layer: load instance-wide usage aggregates, refresh every 5 min.
    startRouterStatsRefresh(prisma);
    // Browser agent: daily sweep of run rows orphaned by a crash (docs/browser-agent.md).
    startBrowserRunReaper(prisma, logger);
    // Cloud computer: daily removal of computers whose account is gone (docs/computer.md).
    startComputerReaper(prisma, logger);
    // Privacy policy: deleted mesas erased after 30 days, old computer sessions after ~13 months.
    startDataRetention(prisma, logger);
    // Connectors directory: MCP Registry sync, on boot when stale + daily (docs/connectors.md).
    startRegistrySync(logger);
    // Optional operator module: GeoIP database, analytics retention.
    adminStart?.();
    const server = app.listen(PORT, () => {
      logger.info({ port: PORT }, `API server running on http://localhost:${PORT}`);
      if (!isDeliveryEnabled()) {
        logger.warn(
          'REDIS_URL not set: reminders and daily briefings are saved but not delivered (see docs/worker.md)'
        );
      }
    });

    // Initialize pricing cache asynchronously (non-blocking)
    initializePricing()
      .then(() => {
        logger.info('Pricing cache initialized');
      })
      .catch((err) => {
        logger.warn({ err }, 'Failed to initialize pricing cache — using static fallback');
      });

    const shutdown = (signal: string) => {
      logger.info({ signal }, `${signal} received — shutting down gracefully`);
      server.close(() => {
        void prisma.$disconnect().finally(() => process.exit(0));
      });
      setTimeout(() => process.exit(1), 10_000).unref();
    };

    process.on('SIGTERM', () => shutdown('SIGTERM'));
    process.on('SIGINT', () => shutdown('SIGINT'));
  });
}
