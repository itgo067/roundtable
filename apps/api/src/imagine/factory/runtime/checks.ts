import type { TaskContract } from '../types';
import type { AcceptanceCheck, CheckSource } from './contracts';

/**
 * Where the check of an acceptance criterion comes from.
 *
 * 1. The contract (preferred, independent of the builder): the planner writes
 *    the spec inside backticks in the criterion's text:
 *      command    «`npm test` sale con 0»
 *      http       «`GET :3000/api/health` responde 200 con `"ok"`»
 *                 (method optional; `→ 201` / `responde 201` sets the status,
 *                 a second backtick span the text the body must contain)
 *      file       «`src/styles/tokens.css` contiene `--color-primary`»
 *      screenshot «captura de `:5173/` en móvil» (móvil/mobile → 390×844)
 * 2. Otherwise the agent declares it with `declare_checks` before finishing.
 *    The runtime still runs it itself; trivial commands are refused and the
 *    evidence says the check was declared by the agent.
 */

type Criterion = TaskContract['acceptance'][number];

export interface ResolvedCheck {
  check: AcceptanceCheck;
  source: CheckSource;
}

const spans = (text: string) => [...text.matchAll(/`([^`]+)`/g)].map((m) => m[1]!.trim());

const HTTP_SPEC =
  /^(?:(GET|HEAD|POST|PUT|PATCH|DELETE)\s+)?(?:https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0))?:(\d{4,5})(\/\S*)?$/i;

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function checkFromText(c: Criterion): AcceptanceCheck | null {
  const s = spans(c.text);
  switch (c.evidence) {
    case 'command':
      return s[0] ? { kind: 'command', command: s[0] } : null;
    case 'http': {
      const i = s.findIndex((x) => HTTP_SPEC.test(x));
      if (i < 0) return null;
      const m = HTTP_SPEC.exec(s[i]!)!;
      const port = Number(m[2]);
      if (port < 1024 || port > 65535) return null;
      const status = /(?:→|->|responde|devuelve|returns?|status)\s*(?:con\s+)?([1-5]\d\d)\b/i.exec(
        c.text
      );
      const body = s.slice(i + 1).find((x) => x.length > 0);
      return {
        kind: 'http',
        port,
        path: m[3] ?? '/',
        method: (m[1] ?? 'GET').toUpperCase() as 'GET',
        ...(status ? { expectStatus: Number(status[1]) } : {}),
        ...(body ? { expectBodyIncludes: body.replace(/^"|"$/g, '') } : {}),
      };
    }
    case 'file': {
      const path = s.find((x) => /^[\w.@/-]+$/.test(x) && !x.startsWith('/') && !x.includes('..'));
      if (!path) return null;
      const rest = s.filter((x) => x !== path);
      return { kind: 'file', path, ...(rest[0] ? { pattern: escapeRe(rest[0]) } : {}) };
    }
    case 'screenshot': {
      const spec = s.map((x) => /^:(\d{4,5})(\/\S*)?$/.exec(x)).find(Boolean);
      if (!spec) return null;
      return {
        kind: 'screenshot',
        port: Number(spec[1]),
        path: spec[2] ?? '/',
        viewport: /m[oó]vil|mobile|tel[eé]fono|phone/i.test(c.text) ? 'mobile' : 'desktop',
      };
    }
    default:
      return null;
  }
}

/** A command that proves nothing (always exits 0 on its own). */
export function isTrivialCommand(command: string): boolean {
  const c = command.trim().replace(/;+$/, '').trim();
  return (
    /^(?:true|:|exit\s+0|echo\b.*|printf\b.*|sleep\s+\d+|test\s+1|\[\s*1\s*\])$/.test(c) ||
    /\|\|\s*(?:true|:|exit\s+0)\s*$/.test(c) ||
    /;\s*(?:true|:|exit\s+0)\s*$/.test(c)
  );
}

/** The check of each criterion: the contract's spec first, else the agent's. */
export function resolveChecks(
  task: TaskContract,
  declared: ReadonlyMap<string, AcceptanceCheck>
): Map<string, ResolvedCheck> {
  const out = new Map<string, ResolvedCheck>();
  for (const c of task.acceptance) {
    if (c.evidence === 'review') continue;
    const fromText = checkFromText(c);
    if (fromText) {
      out.set(c.id, { check: fromText, source: 'contract' });
      continue;
    }
    const d = declared.get(c.id);
    if (d && d.kind === c.evidence) out.set(c.id, { check: d, source: 'agent' });
  }
  return out;
}
