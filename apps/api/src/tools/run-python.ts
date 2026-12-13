import { tool, type ToolSet } from 'ai';
import { z } from 'zod';
import { runPython, MAX_CODE_LENGTH, type SandboxResult } from '../lib/python-sandbox';
import type { ToolModule } from './types';

/**
 * `run_python`: executes Python 3 in the WASI sandbox (stdlib only, no network,
 * no filesystem). Feature-flagged by injection: only offered when a sandbox
 * runner is available, so the model never calls a capability that cannot run.
 */
export const runPythonModule: ToolModule = {
  id: 'run_python',
  toolNames: ['run_python'],
  isAvailable: (ctx) => Boolean(ctx.services.sandboxRunner),
  guidance: {
    capability:
      '- `run_python`: ejecuta Python 3 REAL en un sandbox (stdlib, sin red ni archivos) y te devuelve su stdout. Úsalo para cálculos, estadística, fechas, conversiones o transformación de datos.',
    rules: [
      '- Para ejecutar código NO muestres un bloque de código como si lo hubieras corrido ni inventes/simules su salida: llama a `run_python` y usa su stdout real.',
    ],
  },
  create(ctx): ToolSet {
    const runner = ctx.services.sandboxRunner;
    if (!runner) return {};
    return {
      run_python: tool({
        description: `Execute a Python 3 script in a secure sandbox and return its stdout. Standard library only — no network, no filesystem, no third-party packages. Keep scripts under ${MAX_CODE_LENGTH} characters.`,
        inputSchema: z.object({
          // No hard `.max()` here on purpose: a schema violation is rejected by
          // the SDK *before* execute runs, surfacing an ugly validation error.
          // `runPython` enforces the length and soft-fails with a clean,
          // recoverable message the model can act on.
          code: z
            .string()
            .min(1, 'Code must not be empty')
            .describe(
              `The Python 3 source to execute. Print results to stdout. Keep it under ${MAX_CODE_LENGTH} characters.`
            ),
        }),
        execute: async ({ code }): Promise<SandboxResult> => {
          const start = Date.now();
          const result = await runPython(code, runner);
          ctx.logger.info(
            {
              tool: 'run_python',
              took_ms: Date.now() - start,
              bytes: code.length,
              truncated: result.truncated,
              timedOut: result.timedOut,
              error: result.error,
            },
            'run_python: tool execution complete'
          );
          return result;
        },
      }),
    };
  },
};
