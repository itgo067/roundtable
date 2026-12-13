import type { Message, ProviderPlugin } from '@chat/sdk';
import type { ZodType } from 'zod';

/**
 * The orchestrator's own model calls (planner, verifiers) behind one seam, so
 * the core stays pure and tests mock them. Production calls go through the
 * provider adapter's `chatStructured`, which already honours the ChatGPT /
 * Codex backend quirk (`streamOnly`: structured output collected from a
 * stream; packages/providers/src/runtime.ts). Like Council's vote, a model
 * that cannot do native structured output falls back to plain text parsed
 * as JSON against the same schema.
 */

export interface ModelRef {
  provider: string;
  modelId: string;
  /** Effort level of this ladder step (the model's effort catalogue). */
  effort?: string;
  /** An agent CLI's model alias for this step (`sonnet`, `opus`). */
  variant?: string;
}

export interface CallUsage extends ModelRef {
  inputTokens: number;
  outputTokens: number;
}

export interface StructuredCallInput<T> {
  messages: Message[];
  schema: ZodType<T>;
  signal: AbortSignal;
  maxTokens?: number;
}

export type StructuredCall = <T>(
  input: StructuredCallInput<T>
) => Promise<{ object: T; usage: CallUsage }>;

/** Thrown when neither structured output nor the text fallback gave a valid object. */
export class StructuredOutputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StructuredOutputError';
  }
}

/** First JSON object in a text (fenced or bare). */
export function extractJson(text: string): unknown {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
  const body = fenced?.[1] ?? text;
  const start = body.indexOf('{');
  const end = body.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(body.slice(start, end + 1));
  } catch {
    return null;
  }
}

/** A `StructuredCall` over one provider + model + key. */
export function structuredCallFor(
  provider: ProviderPlugin,
  ref: ModelRef,
  apiKey: string
): StructuredCall {
  const { modelId } = ref;
  return async <T>({ messages, schema, signal, maxTokens }: StructuredCallInput<T>) => {
    const request = { messages, model: modelId, ...(maxTokens ? { maxTokens } : {}) };
    const usageOf = (r: { inputTokens?: number; outputTokens?: number }): CallUsage => ({
      provider: ref.provider,
      modelId,
      inputTokens: r.inputTokens ?? 0,
      outputTokens: r.outputTokens ?? 0,
    });
    try {
      const res = await provider.chatStructured(request, schema, apiKey, signal);
      return { object: res.object, usage: usageOf(res) };
    } catch (err) {
      if (signal.aborted) throw err;
      const res = await provider.chat(
        {
          ...request,
          messages: [
            ...messages,
            { role: 'user', content: 'Responde solo con el objeto JSON, sin texto alrededor.' },
          ],
        },
        apiKey,
        signal
      );
      const parsed = schema.safeParse(extractJson(res.content));
      if (!parsed.success) {
        throw new StructuredOutputError(
          `El modelo no devolvió un objeto válido (${err instanceof Error ? err.message : 'error'}).`
        );
      }
      return { object: parsed.data, usage: usageOf(res) };
    }
  };
}
