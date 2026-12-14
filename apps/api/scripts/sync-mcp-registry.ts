/**
 * Runs the MCP Registry sync of the connectors directory once (the API also
 * runs it on boot when stale and then daily; docs/connectors.md).
 *
 *   pnpm --filter @chat/api exec tsx scripts/sync-mcp-registry.ts [options]
 *
 *   --dry-run          probe and report, keep the stored snapshot
 *   --no-db            no database at all (implies --dry-run): every candidate
 *                      counts as never probed
 *   --max-probes <n>   probe budget of this run (default MCP_REGISTRY_MAX_PROBES)
 *   --list             print the servers that passed
 *
 * Uses DATABASE_URL and the MCP_REGISTRY_* variables from the environment.
 */
import dotenv from 'dotenv';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

for (const candidate of [resolve(process.cwd(), '.env'), resolve(process.cwd(), '../../.env')]) {
  if (existsSync(candidate)) {
    dotenv.config({ path: candidate });
    break;
  }
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const noDb = args.includes('--no-db');
  const dryRun = noDb || args.includes('--dry-run');
  const i = args.indexOf('--max-probes');
  const maxProbes = i >= 0 ? Number.parseInt(args[i + 1] ?? '', 10) : undefined;
  if (maxProbes !== undefined && !(maxProbes > 0)) throw new Error('--max-probes needs a number');

  const { runRegistrySync } = await import('../src/lib/mcp/registry');
  const started = Date.now();
  const summary = await runRegistrySync({
    dryRun,
    maxProbes,
    ...(noDb ? { store: { list: async () => [], replaceAll: async () => undefined } } : {}),
  });
  const { rows, ...counts } = summary;
  process.stdout.write(
    `${JSON.stringify({ ...counts, dryRun, seconds: (Date.now() - started) / 1000 }, null, 2)}\n`
  );
  if (args.includes('--list')) {
    for (const r of rows.filter((x) => x.ok)) {
      const icon = r.iconUrl ? 'icon' : '';
      process.stdout.write(`${r.auth}\t${r.category}\t${r.name}\t${r.url}\t${icon}\n`);
    }
  }
  if (!noDb) {
    const { prisma } = await import('../src/lib/db');
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
