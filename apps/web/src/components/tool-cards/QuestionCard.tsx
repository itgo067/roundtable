import type { ToolCallRecord } from '../../types/chat';

/** One question of a form (`ask_user` with `questions`). */
export interface AgentQuestionItem {
  id: string;
  /** Short name that heads its answer («Salida»); absent → the question. */
  label?: string;
  question: string;
  /** None: a free-text question. */
  options: string[];
  multi: boolean;
  placeholder?: string;
}

/** A question the agent asked (ask_user, or a tool that needs a detail). */
export interface AgentQuestion {
  question: string;
  options: string[];
  multi: boolean;
  /**
   * Several details at once: the composer shows ONE form and sends all the
   * answers as one message. Absent for a single question (and in every
   * message saved before forms existed).
   */
  questions?: AgentQuestionItem[];
}

const strings = (v: unknown): string[] =>
  Array.isArray(v)
    ? v.filter((o): o is string => typeof o === 'string' && o.trim().length > 0)
    : [];

const text = (v: unknown): string | undefined =>
  typeof v === 'string' && v.trim() ? v.trim() : undefined;

function itemsOf(v: unknown): AgentQuestionItem[] {
  if (!Array.isArray(v)) return [];
  const out: AgentQuestionItem[] = [];
  v.forEach((raw, i) => {
    const r = (raw ?? {}) as Record<string, unknown>;
    const question = text(r.question);
    if (!question) return;
    const label = text(r.label);
    const placeholder = text(r.placeholder);
    out.push({
      id: text(r.id) ?? `q${i + 1}`,
      ...(label ? { label } : {}),
      question,
      options: strings(r.options),
      multi: r.multi === true,
      ...(placeholder ? { placeholder } : {}),
    });
  });
  return out;
}

/** Reads a `needs_clarification` result (ask_user and the assistant tools). */
export function questionOf(call: ToolCallRecord): AgentQuestion | null {
  const r = call.result as
    | {
        status?: unknown;
        message?: unknown;
        options?: unknown;
        multi?: unknown;
        questions?: unknown;
      }
    | undefined;
  if (!r || r.status !== 'needs_clarification') return null;
  const question = typeof r.message === 'string' ? r.message : '';
  const options = strings(r.options);
  const items = itemsOf(r.questions);
  return {
    question,
    options,
    multi: r.multi === true,
    // A form needs two questions; one is the plain options list.
    ...(items.length > 1 ? { questions: items } : {}),
  };
}
