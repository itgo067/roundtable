import { prisma } from '../db';
import {
  availableCuratedEntries,
  findDirectoryEntry,
  type DirectoryCategory,
  type DirectoryEntry,
} from './directory';
import { registerIconSource } from './icons';
import {
  DEFAULT_REGISTRY_URL,
  impersonatesBrand,
  markFor,
  syncRegistry,
  type RegistryRow,
  type RegistryStore,
  type SyncSummary,
  vendorDomain,
} from './registry-sync';

/**
 * Connectors directory, automatic part: the Prisma store of the MCP Registry
 * sync (registry-sync.ts), the entries it adds to the directory, and the
 * daily job. See docs/connectors.md.
 *
 * Reads never call the registry: the directory serves the last stored
 * snapshot (cached in memory for a few minutes), so an unreachable registry
 * or a failed sync never breaks Ajustes → Conectores.
 */

export interface RegistryConfig {
  /** `MCP_REGISTRY_SYNC=false` turns the job off (the stored snapshot still lists). */
  enabled: boolean;
  baseUrl: string;
  /** Hours between runs. */
  intervalHours: number;
  maxProbes: number;
  concurrency: number;
  /** `MCP_REGISTRY_INCLUDE_OPEN=true` also lists servers that need no sign-in. */
  includeOpen: boolean;
  /** Days an entry stays listed after its last passing probe. */
  graceDays: number;
}

function int(value: string | undefined, fallback: number, min: number, max: number): number {
  const n = Number.parseInt(value ?? '', 10);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
}

export function getRegistryConfig(env: NodeJS.ProcessEnv = process.env): RegistryConfig {
  return {
    enabled: env.MCP_REGISTRY_SYNC?.trim().toLowerCase() !== 'false',
    baseUrl: env.MCP_REGISTRY_URL?.trim() || DEFAULT_REGISTRY_URL,
    intervalHours: int(env.MCP_REGISTRY_SYNC_HOURS, 24, 1, 24 * 14),
    maxProbes: int(env.MCP_REGISTRY_MAX_PROBES, 3_000, 10, 100_000),
    concurrency: int(env.MCP_REGISTRY_CONCURRENCY, 8, 1, 32),
    includeOpen: env.MCP_REGISTRY_INCLUDE_OPEN?.trim().toLowerCase() === 'true',
    graceDays: int(env.MCP_REGISTRY_GRACE_DAYS, 7, 1, 60),
  };
}

/** Prisma-backed store (table McpRegistryServer). */
export const prismaRegistryStore: RegistryStore & { lastCheckedAt(): Promise<Date | null> } = {
  list: () => prisma.mcpRegistryServer.findMany(),
  replaceAll: async (rows) => {
    await prisma.$transaction(
      async (tx) => {
        await tx.mcpRegistryServer.deleteMany({});
        for (let i = 0; i < rows.length; i += 1000) {
          await tx.mcpRegistryServer.createMany({ data: rows.slice(i, i + 1000) });
        }
      },
      { timeout: 120_000 }
    );
  },
  lastCheckedAt: async () => {
    const agg = await prisma.mcpRegistryServer.aggregate({ _max: { checkedAt: true } });
    return agg._max.checkedAt ?? null;
  },
};

// ---------------------------------------------------------------- entries

const CATEGORIES = new Set<DirectoryCategory>([
  'projects',
  'docs',
  'dev',
  'data',
  'payments',
  'design',
  'web',
  'productivity',
  'automation',
  'other',
]);

/** Icon route for a directory id (the web prefixes nothing: same origin). */
export function iconPath(id: string): string {
  return `/api/mcp/directory/${encodeURIComponent(id)}/icon`;
}

/** A stored row as a directory entry (`source: 'registry'`). */
export function registryEntry(row: RegistryRow): DirectoryEntry {
  const category = CATEGORIES.has(row.category as DirectoryCategory)
    ? (row.category as DirectoryCategory)
    : 'other';
  return {
    id: row.id,
    name: row.name,
    mark: markFor(row.name),
    category,
    // Registry text is English; the Spanish UI falls back to it.
    description: { es: '', en: row.description },
    url: row.url,
    scopes: [],
    docs: row.websiteUrl ?? '',
    source: 'registry',
    publisher: vendorDomain(new URL(row.url).hostname),
    auth: row.auth === 'none' ? 'none' : 'oauth',
    ...(row.iconUrl ? { logo: { kind: 'img' as const, url: iconPath(row.id) } } : {}),
  };
}

const CACHE_MS = 5 * 60_000;
let cache: { at: number; entries: DirectoryEntry[]; byId: Map<string, DirectoryEntry> } | null =
  null;

/** Test seam / after a sync. */
export function clearRegistryCache(): void {
  cache = null;
}

function visibleWhere(config: RegistryConfig, now = Date.now()) {
  return {
    ok: true,
    auth: { in: config.includeOpen ? ['oauth', 'none'] : ['oauth'] },
    lastOkAt: { gte: new Date(now - config.graceDays * 24 * 3600_000) },
  };
}

/**
 * The listed registry entries, alphabetical. Never throws: on a database
 * error it serves the last good list (or none).
 */
export async function loadRegistryEntries(
  config: RegistryConfig = getRegistryConfig()
): Promise<DirectoryEntry[]> {
  if (cache && Date.now() - cache.at < CACHE_MS) return cache.entries;
  try {
    const rows = await prisma.mcpRegistryServer.findMany({
      where: visibleWhere(config),
      orderBy: { name: 'asc' },
    });
    // Rows stored before a gate change are filtered here too.
    const entries = rows
      .filter((row) => !impersonatesBrand(row.name, row.url))
      .map(registryEntry)
      .sort((a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }));
    cache = { at: Date.now(), entries, byId: new Map(entries.map((e) => [e.id, e])) };
    return entries;
  } catch {
    return cache?.entries ?? [];
  }
}

/** A registry entry that is currently listed. */
export async function findRegistryEntry(id: string): Promise<DirectoryEntry | undefined> {
  if (!id.startsWith('reg:')) return undefined;
  await loadRegistryEntries();
  return cache?.byId.get(id);
}

/** Curated first, then the listed registry entries (what «Conectar» accepts). */
export async function resolveDirectoryEntry(id: string): Promise<DirectoryEntry | undefined> {
  return findDirectoryEntry(id) ?? (await findRegistryEntry(id));
}

/** Curated + registry, in directory order. */
export async function allDirectoryEntries(): Promise<DirectoryEntry[]> {
  const registry = await loadRegistryEntries();
  return [
    ...availableCuratedEntries().map((e) => ({ ...e, source: 'curated' as const })),
    ...registry,
  ];
}

/**
 * Source icon URL of a registry entry for GET /mcp/directory/:id/icon (the
 * route downloads it SSRF-guarded and serves rasters only). Null when the
 * id is unknown or the server published no icon.
 */
export async function getRegistryIconSource(id: string): Promise<string | null> {
  if (!id.startsWith('reg:')) return null;
  try {
    const row = await prisma.mcpRegistryServer.findUnique({
      where: { id },
      select: { iconUrl: true },
    });
    return row?.iconUrl ?? null;
  } catch {
    return null;
  }
}

registerIconSource(getRegistryIconSource);

// ---------------------------------------------------------------- job

interface JobLogger {
  info(obj: object, msg?: string): void;
  warn(obj: object, msg?: string): void;
  error(obj: object, msg?: string): void;
}

let running: Promise<SyncSummary> | null = null;

/** One sync run (never two at once in this process). */
export function runRegistrySync(
  opts: { dryRun?: boolean; maxProbes?: number; store?: RegistryStore } = {}
): Promise<SyncSummary> {
  if (running) return running;
  const config = getRegistryConfig();
  running = syncRegistry({
    store: opts.store ?? prismaRegistryStore,
    baseUrl: config.baseUrl,
    maxProbes: opts.maxProbes ?? config.maxProbes,
    concurrency: config.concurrency,
    dryRun: opts.dryRun,
  }).finally(() => {
    running = null;
    clearRegistryCache();
  });
  return running;
}

/**
 * API boot: run once shortly after start when the snapshot is older than the
 * interval (or empty), then every interval. Off with MCP_REGISTRY_SYNC=false.
 */
export function startRegistrySync(logger: JobLogger): void {
  const config = getRegistryConfig();
  if (!config.enabled) {
    logger.info({}, 'mcp registry: sync disabled (MCP_REGISTRY_SYNC=false)');
    return;
  }
  const intervalMs = config.intervalHours * 3600_000;
  const run = (reason: string) =>
    runRegistrySync()
      .then((s) => {
        const { rows: _rows, ...summary } = s;
        logger.info({ reason, ...summary }, 'mcp registry: sync done');
      })
      .catch((err) => logger.warn({ err: String(err) }, 'mcp registry: sync failed'));
  setTimeout(() => {
    prismaRegistryStore
      .lastCheckedAt()
      .then((last) => {
        if (!last || Date.now() - last.getTime() > intervalMs) void run('stale');
      })
      .catch((err) => logger.warn({ err: String(err) }, 'mcp registry: staleness check failed'));
  }, 60_000).unref();
  setInterval(() => void run('interval'), intervalMs).unref();
}
