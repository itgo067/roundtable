import { tool, type ToolSet } from 'ai';
import { z } from 'zod';
import { normalizeTodos, planProgress, savePlan, type TodoItem } from '../lib/conversation-plan';
import type { ToolModule } from './types';

/**
 * `todo_write`: the live plan / checklist of a multi-step task. The model
 * sends the WHOLE list every time (last write wins); the server validates it,
 * persists it per conversation (`ConversationPlan`, not in incognito) and
 * returns it. The web app renders the call as a checklist card
 * (`apps/web/src/components/tool-cards/TodoListCard.tsx`) live from the
 * tool.call / tool.result events and, on reload, from `Message.toolCalls`.
 *
 * Single mode only: Council/Mixin members answer in parallel, and a shared
 * checklist written by several models at once would be noise.
 *
 * Idea credit: the `todo_write` tool of DeepSeek's deepseek-harness (MIT),
 * independently re-implemented.
 */
export const todoWriteModule: ToolModule = {
  id: 'todo_write',
  toolNames: ['todo_write'],
  modes: ['single'],
  timeoutMs: 10_000,
  guidance: {
    capability:
      '- `todo_write`: mantiene un checklist visible para el usuario con los pasos de una tarea de varios pasos.',
    rules: [
      '- El plan se ve EN VIVO: antes de empezar un paso márcalo «in_progress»; apenas lo termines, llama a `todo_write` con ese paso «done» y el siguiente «in_progress». Nunca marques varios pasos de golpe al final.',
      '- Si te detienes a preguntar algo al usuario, deja el plan como está (no marques pasos que no hiciste).',
    ],
  },
  create(ctx): ToolSet {
    return {
      todo_write: tool({
        description:
          'Create or update the visible checklist for a multi-step task. Always send the FULL list (it replaces the previous one). Each item: a short stable id, the step text, and its status (pending, in_progress or done). Keep at most one item in_progress.',
        inputSchema: z.object({
          todos: z
            .array(
              z.object({
                id: z.string().describe('Short stable id, e.g. "1", "2"…'),
                content: z.string().describe('The step, imperative and concise.'),
                status: z.enum(['pending', 'in_progress', 'done']),
              })
            )
            .describe('The whole checklist, in order.'),
        }),
        execute: async ({ todos }) => {
          const normalized = normalizeTodos(todos);
          if (!normalized.ok) {
            return { error: normalized.error, note: 'Fix the list and call todo_write again.' };
          }
          const items: TodoItem[] = normalized.items;
          let persisted = false;
          if (ctx.conversationId) {
            try {
              persisted = await savePlan(ctx.prisma, ctx.userId, ctx.conversationId, items);
            } catch (err) {
              ctx.logger.warn(
                { tool: 'todo_write', err: String(err) },
                'todo_write: persist failed'
              );
            }
          }
          return { todos: items, progress: planProgress(items), persisted };
        },
      }),
    };
  },
};
