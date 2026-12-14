import type { Evidence, TaskContract } from '../types';
import type { ResolvedCheck } from './checks';
import { oneE2eAtATime } from './paths';
import { classifyCommand } from './policy';
import type { ProjectOps } from './project-ops';
import { tail } from './project-ops';

/**
 * Evidence, not words (design §1): after the agent's loop the runtime itself
 * runs each acceptance criterion's check in the computer and records what
 * happened. `review` criteria belong to an independent role (the
 * orchestrator's evaluator); a `screenshot` is captured here and judged
 * there, so its evidence is «captured» with the artifact path (absolute,
 * in the computer; `loadScreenshot` reads it).
 *
 * The check comes from the contract's text or, failing that, from the agent
 * (checks.ts); the detail says which, so a verifier can weigh it.
 */

type Criterion = TaskContract['acceptance'][number];

const DETAIL_MAX = 2_000;

export async function checkCriterion(
  ops: ProjectOps,
  criterion: Criterion,
  resolved: ResolvedCheck | undefined,
  now: () => number = Date.now
): Promise<Evidence | null> {
  const base = { criterionId: criterion.id, kind: criterion.evidence };
  if (criterion.evidence === 'review') return null;
  if (!resolved || resolved.check.kind !== criterion.evidence) {
    return {
      ...base,
      ok: false,
      detail: `Sin verificación ejecutable: el criterio no trae una especificación entre comillas invertidas y el agente no declaró una (declare_checks).`,
      at: now(),
    };
  }
  const check = resolved.check;
  const origin = resolved.source === 'contract' ? '[contrato] ' : '[declarada por el agente] ';
  try {
    const e = await runCheck();
    return e ? { ...e, detail: `${origin}${e.detail}` } : e;
  } catch (err) {
    const message =
      err instanceof Error ? err.message : typeof err === 'string' ? err : 'check failed';
    return { ...base, ok: false, detail: `${origin}${tail(message, DETAIL_MAX)}`, at: now() };
  }

  async function runCheck(): Promise<Evidence | null> {
    switch (check.kind) {
      case 'command': {
        // A check never deploys, deletes outside the project or reads secrets:
        // those need a person, and a check runs unattended.
        const sensitive = classifyCommand(check.command, ops.projectDir);
        if (sensitive) {
          return {
            ...base,
            ok: false,
            detail: `refused: the check needs approval (${sensitive.kind}): ${check.command}`,
            at: now(),
          };
        }
        const r = await ops.exec(oneE2eAtATime(check.command, ops.projectDir), {
          timeoutSec: check.timeoutSec ?? 300,
        });
        const out = tail(`${r.stdout}${r.stderr ? `\n${r.stderr}` : ''}`.trim(), DETAIL_MAX);
        return {
          ...base,
          ok: r.exitCode === 0 && !r.timedOut,
          detail: `$ ${check.command}\nexit ${r.exitCode ?? 'none'}${r.timedOut ? ' (timed out)' : ''}\n${out}`,
          at: now(),
        };
      }
      case 'http': {
        const r = await ops.fetch({
          port: check.port,
          path: check.path ?? '/',
          method: check.method ?? 'GET',
          ...(check.body !== undefined ? { body: check.body } : {}),
          ...(check.contentType ? { contentType: check.contentType } : {}),
        });
        const statusOk =
          check.expectStatus !== undefined
            ? r.status === check.expectStatus
            : r.status >= 200 && r.status < 300;
        const bodyOk =
          check.expectBodyIncludes === undefined || r.body.includes(check.expectBodyIncludes);
        return {
          ...base,
          ok: statusOk && bodyOk,
          detail:
            `${check.method ?? 'GET'} :${check.port}${check.path ?? '/'} → ${r.status}` +
            (bodyOk ? '' : ` (body lacks «${check.expectBodyIncludes}»)`) +
            `\n${r.body.slice(0, 500)}`,
          at: now(),
        };
      }
      case 'file': {
        const text = await ops.readText(check.path);
        let ok = true;
        let detail = `${check.path}: exists (${Buffer.byteLength(text)} bytes)`;
        if (check.pattern) {
          let re: RegExp;
          try {
            re = new RegExp(check.pattern, 'm');
          } catch {
            return { ...base, ok: false, detail: `bad pattern: ${check.pattern}`, at: now() };
          }
          ok = re.test(text);
          detail += ok ? `, matches /${check.pattern}/` : `, does NOT match /${check.pattern}/`;
        }
        return { ...base, ok, detail, artifact: check.path, at: now() };
      }
      case 'screenshot': {
        const shot = await ops.screenshot({
          port: check.port,
          path: check.path ?? '/',
          viewport: check.viewport ?? 'desktop',
          name: `accept-${criterion.id}`,
        });
        return {
          ...base,
          ok: true,
          detail: `captured ${shot.viewport} (${shot.bytes} bytes); pending visual review`,
          artifact: shot.artifact,
          at: now(),
        };
      }
    }
    return null;
  }
}

/** Runs every non-review criterion, in order (they may depend on each other). */
export async function collectEvidence(
  ops: ProjectOps,
  task: TaskContract,
  checks: ReadonlyMap<string, ResolvedCheck>,
  onEvidence?: (e: Evidence) => void,
  now: () => number = Date.now
): Promise<Evidence[]> {
  const out: Evidence[] = [];
  for (const criterion of task.acceptance) {
    const e = await checkCriterion(ops, criterion, checks.get(criterion.id), now);
    if (!e) continue;
    out.push(e);
    onEvidence?.(e);
  }
  return out;
}
