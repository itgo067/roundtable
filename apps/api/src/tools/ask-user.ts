import { tool, type ToolSet } from 'ai';
import { z } from 'zod';
import type { ToolModule } from './types';

/**
 * `ask_user`: ask, don't assume. When a detail the agent needs is missing
 * (a time, a duration, a format, which option), it asks with a few tappable
 * options. Two shapes:
 *
 * - ONE question: `{ question, options, multi }` (the original contract).
 *   The web renders the options inside the composer; tapping one sends it as
 *   the user's next message.
 * - SEVERAL details at once: `questions` (2-4 short questions, each with its
 *   own options). The web renders ONE compact form in the composer and sends
 *   all the answers as ONE message («Salida: Quito · Regreso: 18 nov»).
 *
 * The result reuses the `needs_clarification` contract the assistant tools
 * already use, so the conversation shows up in the bell's «Te necesita» and
 * in the activity feed without special cases. A form adds `questions` to it
 * (`message` then lists the questions, for the bell); older readers that
 * only know `{ message, options, multi }` keep working.
 */
export const MAX_ASK_OPTIONS = 6;
export const MAX_OPTION_CHARS = 40;
export const MAX_QUESTION_CHARS = 240;
/** A form holds 1-4 short questions. */
export const MAX_FORM_QUESTIONS = 4;
export const MAX_FORM_QUESTION_CHARS = 160;
export const MAX_LABEL_CHARS = 30;
export const MAX_PLACEHOLDER_CHARS = 60;

/** One question of a form (`questions`). */
export interface AskUserItem {
  /** Stable within the call (`q1`, `salida`…). */
  id: string;
  /** Short name that heads its answer («Salida»); defaults to the question. */
  label?: string;
  question: string;
  /** 0-6 short options; none means a free-text answer. */
  options: string[];
  multi: boolean;
  /** Hint for the free-text field («Ciudad o aeropuerto»). */
  placeholder?: string;
}

export interface AskUserResult {
  status: 'needs_clarification';
  /** The question (one), or the form's questions joined (for the bell). */
  message: string;
  options: string[];
  multi: boolean;
  /** Present only for a form of two or more questions. */
  questions?: AskUserItem[];
}

const optionsSchema = z
  .array(z.string().trim().min(1).max(MAX_OPTION_CHARS))
  .max(MAX_ASK_OPTIONS)
  .default([]);

const singleSchema = z.object({
  question: z.string().trim().min(1).max(MAX_QUESTION_CHARS),
  options: optionsSchema,
  multi: z.boolean().default(false),
});

const itemSchema = z.object({
  id: z
    .string()
    .trim()
    .max(40)
    .optional()
    .transform((v) => (v ? v : undefined)),
  label: z
    .string()
    .trim()
    .max(MAX_LABEL_CHARS)
    .optional()
    .transform((v) => (v ? v : undefined)),
  question: z.string().trim().min(1).max(MAX_FORM_QUESTION_CHARS),
  options: optionsSchema,
  multi: z.boolean().default(false),
  placeholder: z
    .string()
    .trim()
    .max(MAX_PLACEHOLDER_CHARS)
    .optional()
    .transform((v) => (v ? v : undefined)),
});

const formSchema = z.object({
  questions: z.array(itemSchema).min(1).max(MAX_FORM_QUESTIONS),
});

/**
 * Normalizes the model's input into the persisted result. A `questions`
 * array wins over `question`; a form of one question collapses into the
 * single-question shape (the composer's options list, exactly as before).
 */
export function normalizeAsk(input: unknown): AskUserResult | { error: string } {
  const raw = (input ?? {}) as { questions?: unknown };
  if (Array.isArray(raw.questions) && raw.questions.length > 0) {
    const parsed = formSchema.safeParse(raw);
    if (!parsed.success) {
      return {
        error: `invalid questions: 1-${MAX_FORM_QUESTIONS} questions of 1-${MAX_FORM_QUESTION_CHARS} chars, each with at most ${MAX_ASK_OPTIONS} options of up to ${MAX_OPTION_CHARS} chars`,
      };
    }
    const seen = new Set<string>();
    const items: AskUserItem[] = parsed.data.questions.map((q, i) => {
      let id = q.id ?? `q${i + 1}`;
      if (seen.has(id)) id = `${id}-${i + 1}`;
      seen.add(id);
      return {
        id,
        ...(q.label ? { label: q.label } : {}),
        question: q.question,
        options: [...new Set(q.options)],
        multi: q.multi,
        ...(q.placeholder ? { placeholder: q.placeholder } : {}),
      };
    });
    if (items.length === 1) {
      const only = items[0]!;
      return {
        status: 'needs_clarification',
        message: only.question,
        options: only.options,
        multi: only.multi,
      };
    }
    return {
      status: 'needs_clarification',
      message: items.map((q) => q.question).join(' · '),
      options: [],
      multi: false,
      questions: items,
    };
  }
  const parsed = singleSchema.safeParse(input);
  if (!parsed.success) {
    return {
      error: `invalid question: 1-${MAX_QUESTION_CHARS} chars and at most ${MAX_ASK_OPTIONS} options of up to ${MAX_OPTION_CHARS} chars`,
    };
  }
  const { question, options, multi } = parsed.data;
  return {
    status: 'needs_clarification',
    message: question,
    options: [...new Set(options)],
    multi,
  };
}

export const askUserModule: ToolModule = {
  id: 'ask_user',
  toolNames: ['ask_user'],
  modes: ['single'],
  timeoutMs: 5_000,
  isAvailable: (ctx) => ctx.interactive === true,
  guidance: {
    capability:
      '- `ask_user`: le pregunta al usuario lo que falta con opciones para tocar; si faltan varios datos, los pide juntos en un formulario breve.',
    rules: [
      '- Si falta un dato imprescindible (hora, duración, formato, a quién, cuál de varias opciones), llama a `ask_user` en lugar de suponerlo.',
      '- NUNCA hagas preguntas en texto plano: toda pregunta al usuario va por `ask_user`. Una pregunta escrita en tu respuesta no le aparece como pregunta y no puede contestarla con un toque.',
      '- Si faltan varios datos, pídelos en UNA sola llamada a `ask_user` con `questions`: de 2 a 4 preguntas cortas y separadas, una por dato (por ejemplo «¿Desde qué ciudad sales?», «¿Cuándo regresas?»), cada una con un `label` breve («Salida», «Regreso»). Nunca varias llamadas seguidas, ni una sola pregunta abierta que enumere todo, ni una lista de preguntas en el texto.',
      '- Da de 2 a 6 opciones cortas y concretas siempre que haya respuestas plausibles: fechas cercanas a lo pedido, duraciones típicas («30 min», «1 h»), formatos, y también «Sin preferencia» o «Decídelo tú» cuando aplique. Deja una pregunta sin opciones solo si no hay opciones sensatas (un nombre, una dirección); entonces da un `placeholder` breve. Usa `multi: true` solo si tiene sentido elegir varias.',
      '- No digas dónde aparecen las preguntas («arriba», «abajo», «above», «below»): el usuario ya las ve.',
      '- Después de `ask_user` termina el turno con UNA frase breve (por ejemplo «Con eso lo preparo.»): espera la respuesta. No repitas las preguntas ni las opciones en el texto.',
    ],
  },
  create(ctx): ToolSet {
    const option = z.string();
    return {
      ask_user: tool({
        description:
          "The ONLY way to ask the user anything: never ask in plain text. Use it when a detail you need is missing. One detail: pass `question` with 2-6 short `options` they can tap. Several details: call this ONCE with `questions` (2-4 short, separate questions, one per detail, each with a short `label` and its own options); the user answers them all in one form. Give options whenever plausible answers exist (nearby dates, typical durations, 'No preference', 'You decide'); leave a question without options only when nothing sensible fits (a name, an address) and give it a `placeholder`. Never say where the questions appear (above/below). Then end your turn with one short sentence and wait. Write everything in the user's language.",
        inputSchema: z.object({
          question: z
            .string()
            .optional()
            .describe("One question, in the user's language. Omit when you pass `questions`."),
          options: z
            .array(option)
            .optional()
            .describe(
              `Options for \`question\`: up to ${MAX_ASK_OPTIONS} short ones (max ${MAX_OPTION_CHARS} chars each).`
            ),
          multi: z
            .boolean()
            .optional()
            .describe('True when several options of `question` can be picked.'),
          questions: z
            .array(
              z.object({
                id: z.string().optional().describe('Short stable id, e.g. "return".'),
                label: z
                  .string()
                  .optional()
                  .describe(
                    `1-3 words that head the answer, e.g. "Regreso" (max ${MAX_LABEL_CHARS} chars).`
                  ),
                question: z
                  .string()
                  .describe(`A short question (max ${MAX_FORM_QUESTION_CHARS} chars).`),
                options: z
                  .array(option)
                  .optional()
                  .describe(
                    `0-${MAX_ASK_OPTIONS} short options (max ${MAX_OPTION_CHARS} chars each).`
                  ),
                multi: z.boolean().optional().describe('True when several options can be picked.'),
                placeholder: z
                  .string()
                  .optional()
                  .describe('Hint for the free-text answer, e.g. "City or airport".'),
              })
            )
            .optional()
            .describe(
              `Several details at once: ${MAX_FORM_QUESTIONS} questions at most, answered together in one form.`
            ),
        }),
        execute: async (input) => {
          const out = normalizeAsk(input);
          if ('error' in out) return out;
          ctx.emit({
            name: 'question.asked',
            data: {
              question: out.message,
              options: out.options,
              multi: out.multi,
              ...(out.questions ? { questions: out.questions } : {}),
            },
          });
          return out;
        },
      }),
    };
  },
};
