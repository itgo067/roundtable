/** A failing check in plain words: no «[contrato]» prefixes, one short line. */
export function plainDetail(detail: string, max = 140): string {
  const line = detail
    .replace(/^\[[^\]]+\]\s*/, '')
    .split('\n')
    .map((l) => l.trim())
    .find(Boolean);
  if (!line) return '';
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

/**
 * A verifier's findings («- [major] api/db.ts:25: La semilla repuebla… →
 * Registrar…») as the problems alone, most serious first.
 */
export function findingsOf(detail: string): string[] {
  const rank: Record<string, number> = { blocker: 0, major: 1, minor: 2 };
  return detail
    .split('\n')
    .flatMap((l) => {
      const m =
        /^\s*-\s*\[(blocker|major|minor)\]\s*(?:[^:]*:\d*[^:]*:\s*|[^:\s]+:\s*)?(.+?)(?:\s*→.*)?$/.exec(
          l
        );
      return m ? [{ r: rank[m[1]!]!, text: m[2]!.trim() }] : [];
    })
    .sort((a, b) => a.r - b.r)
    .map((f) => f.text.replace(/[.;]\s*reproducci[oó]n confirmada.*$/i, '').trim());
}

/** A task title without the orchestrator's correction prefix («Corregir: …»). */
export function plainTitle(title: string): string {
  return title.replace(
    /^(?:Corregir|Fix|Volver a (?:probar|revisar)|Re-?(?:test|review))\s*:\s*/i,
    ''
  );
}

/** Roles that check others' work (their failures are findings, not fixes). */
export const VERIFIER_ROLES: ReadonlySet<string> = new Set([
  'qa',
  'reviewer',
  'security',
  'auditor',
  'performance',
]);
