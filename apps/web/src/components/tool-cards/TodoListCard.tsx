import { useTranslation } from 'react-i18next';
import type { ToolCallRecord } from '../../types/chat';
import type { ToolCardProps } from './types';
import { CheckIcon } from './icons';
import { Anillo, type AnilloState } from '../brand/Anillo';
import { useTurnFailed, useTurnRunning } from '../../lib/turn-running';

/* ── Live plan / checklist ── surfaced from the assistant's todo_write tool. */

/** «stopped»: the run ended before this step happened (Imagine: «detenido»). */
export type TodoStatus = 'pending' | 'in_progress' | 'done' | 'stopped';

export interface TodoView {
  id: string;
  content: string;
  status: TodoStatus;
}

function asTodos(value: unknown): TodoView[] | null {
  if (!Array.isArray(value)) return null;
  const out: TodoView[] = [];
  for (const raw of value) {
    const item = raw as { id?: unknown; content?: unknown; status?: unknown } | null;
    if (!item || typeof item.content !== 'string') continue;
    const status: TodoStatus =
      item.status === 'done' || item.status === 'completed'
        ? 'done'
        : item.status === 'in_progress'
          ? 'in_progress'
          : item.status === 'stopped'
            ? 'stopped'
            : 'pending';
    out.push({ id: String(item.id ?? out.length + 1), content: item.content, status });
  }
  return out;
}

/**
 * The current list is the latest write: the last call's validated result
 * (`result.todos`) or, while it is still running, its arguments. A call whose
 * result is an error (rejected list) does not replace the previous list.
 * Exported for tests.
 */
export function latestTodos(calls: ToolCallRecord[]): { todos: TodoView[]; updating: boolean } {
  for (let i = calls.length - 1; i >= 0; i--) {
    const call = calls[i]!;
    const result = call.result as { todos?: unknown; error?: unknown } | undefined;
    if (result === undefined) {
      const pending = asTodos((call.args as { todos?: unknown } | undefined)?.todos);
      if (pending) return { todos: pending, updating: true };
      continue;
    }
    const done = asTodos(result.todos);
    if (done) return { todos: done, updating: false };
  }
  return { todos: [], updating: false };
}

/**
 * The live plan (design system TarjetaPlan): the brand ring at 28px (Anillo)
 * filled by the real steps — done in ink, the current one in cobalt,
 * spinning only while the turn runs, closing with a POP on «Listo» and
 * breaking in danger when the turn did not complete — then «Plan · N de M»
 * and one row per step. Pending is an empty ring, running is the cobalt
 * spinner ring on an accent wash, done is a filled ink circle whose check
 * pops in (each status change remounts the mark and replays it).
 */
export function planRingState(
  todos: readonly TodoView[],
  running: boolean,
  failed: boolean
): AnilloState {
  if (todos.length > 0 && todos.every((x) => x.status === 'done')) return 'done';
  if (failed) return 'failed';
  return running ? 'running' : 'paused';
}

export function TodoListCard({ calls }: ToolCardProps) {
  const { t } = useTranslation();
  const { todos, updating } = latestTodos(calls);
  const running = useTurnRunning();
  const failed = useTurnFailed();
  if (todos.length === 0 && !updating) return null;
  const done = todos.filter((item) => item.status === 'done').length;
  const label = t('chat.message.todo.label', { done, total: todos.length });

  return (
    <section className="plan" aria-label={label} aria-busy={updating || undefined}>
      <p className="tag plan__tag">
        {todos.length > 0 && (
          <Anillo
            steps={todos.length}
            done={done}
            state={planRingState(todos, running, failed)}
            size={28}
            label={null}
            className="plan__ring"
          />
        )}
        <span>{t('app.turn.plan')}</span>
        <span className="plan__count tnum" aria-hidden>
          {t('app.turn.planProgress', { done, total: todos.length })}
        </span>
        {updating && running && (
          <span className="plan__updating">{t('chat.message.todo.updating')}</span>
        )}
      </p>
      {todos.length > 0 && (
        <ol
          className="plan__steps"
          aria-label={t('chat.message.todo.listLabel')}
          aria-live="polite"
        >
          {todos.map((item) => {
            // A step «in progress» only spins while its turn runs; a turn that
            // ended (or paused for the user) shows it still, «en pausa».
            const paused = item.status === 'in_progress' && !running;
            const stopped = item.status === 'stopped';
            return (
              <li
                key={item.id}
                className="step"
                data-s={
                  item.status === 'done'
                    ? 'done'
                    : stopped
                      ? 'stopped'
                      : paused
                        ? 'paused'
                        : item.status === 'in_progress'
                          ? 'run'
                          : 'wait'
                }
              >
                <span className="step__mark" aria-hidden>
                  {item.status === 'done' ? (
                    <span key="done" className="step__done">
                      <CheckIcon className="w-2.5 h-2.5" />
                    </span>
                  ) : paused ? (
                    <span key="paused" className="step__paused" />
                  ) : item.status === 'in_progress' ? (
                    <span key="run" className="step__run" />
                  ) : null}
                </span>
                <span className="step__text">
                  {item.content}
                  {paused && (
                    <span className="step__note"> · {t('chat.message.todo.status.paused')}</span>
                  )}
                  {stopped && (
                    <span className="step__note"> · {t('chat.message.todo.status.stopped')}</span>
                  )}
                </span>
                {!paused && !stopped && (
                  <span className="sr-only">({t(`chat.message.todo.status.${item.status}`)})</span>
                )}
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
