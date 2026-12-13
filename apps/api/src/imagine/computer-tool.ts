import { tool, type ToolSet } from 'ai';
import { z } from 'zod';
import type { ComputerClient } from '../lib/computer/client';
import { computerClient } from '../lib/computer/provider';
import { wakeComputer } from '../lib/computer/service';
import type { ToolLogger } from '../tools/types';

/**
 * Imagine v2, ready but OFF (docs/imagine.md «v2», docs/computer.md «Imagine»).
 *
 * `computer_run` runs one shell command in the USER's cloud computer (never
 * on the API host): `bash -lc` as the non-root user, inside /home/dev, with
 * a wall-clock limit and an output cap enforced by the computer service.
 * It exists for v2 (server-side stacks: `npm install`, a build, a dev server)
 * and is offered only when `IMAGINE_COMPUTER_TOOL=true` AND a computer
 * service is configured. Imagine v1 does not call tools at all, so nothing
 * in v1 changes: no engine role receives this tool until v2 wires it in
 * (with its command approval policy).
 */

export const IMAGINE_COMPUTER_TOOL = 'computer_run';

/** What the model sees of one command (the service caps output at 64 KB). */
const MAX_OUTPUT_CHARS = 8_000;
const MAX_OUTPUT_BYTES = 64 * 1024;

export function isImagineComputerToolEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.IMAGINE_COMPUTER_TOOL === 'true';
}

const tail = (text: string) =>
  text.length > MAX_OUTPUT_CHARS ? `…${text.slice(text.length - MAX_OUTPUT_CHARS)}` : text;

export function createImagineComputerTool({
  userId,
  logger,
  client = computerClient(),
  wake = wakeComputer,
  env = process.env,
}: {
  userId: string;
  logger: ToolLogger;
  client?: ComputerClient | null;
  wake?: (userId: string) => Promise<unknown>;
  env?: NodeJS.ProcessEnv;
}): ToolSet {
  if (!isImagineComputerToolEnabled(env) || !client) return {};
  return {
    [IMAGINE_COMPUTER_TOOL]: tool({
      description:
        "Run one shell command (bash) in the user's cloud computer, a small isolated Linux machine with Node, Python and git. Working directory /home/dev; files there persist while it is awake (and across sleeps only on plans with a persistent disk). Outbound network only to public websites (HTTP/HTTPS). Returns exit code and the end of stdout / stderr.",
      inputSchema: z.object({
        command: z.string().min(1).max(4000).describe('The bash command to run.'),
        cwd: z
          .string()
          .max(512)
          .optional()
          .describe('Directory inside /home/dev (relative or absolute).'),
        timeoutSeconds: z.number().int().min(1).max(600).optional(),
      }),
      execute: async ({ command, cwd, timeoutSeconds }) => {
        const state = await client.state(userId);
        if (state.state !== 'running') await wake(userId);
        const started = Date.now();
        const result = await client.exec(userId, {
          command,
          cwd,
          timeoutMs: (timeoutSeconds ?? 120) * 1000,
          maxOutputBytes: MAX_OUTPUT_BYTES,
        });
        logger.info(
          {
            tool: IMAGINE_COMPUTER_TOOL,
            took_ms: Date.now() - started,
            exitCode: result.exitCode,
            timedOut: result.timedOut,
            truncated: result.truncated,
          },
          'imagine: computer command finished'
        );
        return {
          exitCode: result.exitCode,
          timedOut: result.timedOut,
          truncated: result.truncated,
          stdout: tail(result.stdout),
          stderr: tail(result.stderr),
        };
      },
    }),
  };
}
