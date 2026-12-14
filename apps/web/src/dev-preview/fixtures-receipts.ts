/*
 * Receipts (Recibo) for the preview's saved conversations: every assistant
 * reply without one gets a plausible run receipt (its models, tokens from the
 * length of what it said, a price per model from a small table, a duration
 * from its work), and every tool call a measured `ms`, deterministically, so
 * the strip, the exchange receipt and «Cómo se hizo» can be reviewed. Single-model
 * replies are marked as picked by Auto (`routedTask`), the app's default. A
 * model missing from the table has no price («—»), as in production.
 */

interface Msg {
  role: string;
  content?: string;
  providerId?: string;
  modelId?: string;
  toolCalls?: Array<Record<string, unknown>>;
  councilTurn?: { voices: Array<{ modelId: string; provider: string; proposalText?: string }> };
  mixinMembers?: Array<{ modelId: string; provider: string; answer?: string; failed?: boolean }>;
  receipt?: unknown;
  routedTask?: string | null;
}

/** USD per 1M tokens (input, output) for the preview's models. */
const PRICE: Record<string, [number, number]> = {
  'claude-sonnet-4-5': [3, 15],
  'claude-haiku-5-5': [1, 5],
  'gpt-5': [1.25, 10],
  'gpt-5.6-luna': [1.25, 10],
  'gemini-2.5-pro': [1.25, 10],
  'gemini-3-flash': [0.3, 2.5],
  'deepseek-flash': [0.27, 1.1],
  'deepseek-v4.1-flash': [0.27, 1.1],
  'deepseek-reasoner': [0.55, 2.19],
};

const hash = (s: string) => {
  let h = 7;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return h;
};

function row(provider: string, modelId: string, text: string, work: number) {
  const out = Math.max(60, Math.round(text.length / 3.6));
  const input = 900 + work * 1400 + (hash(modelId + text) % 700);
  const price = PRICE[modelId];
  return {
    provider,
    modelId,
    inputTokens: input,
    outputTokens: out,
    costUsd: price ? (input * price[0] + out * price[1]) / 1_000_000 : null,
  };
}

export function withReceipts<T>(conversation: T): T {
  const c = conversation as unknown as { messages?: Msg[] };
  if (!c || !Array.isArray(c.messages)) return conversation;
  const messages = c.messages.map((m) => {
    if (m.role !== 'assistant' || m.receipt) return m;
    // The preview's single-model replies were picked by Auto (the default).
    if (m.routedTask === undefined && m.providerId !== 'council' && m.providerId !== 'mixin')
      m = { ...m, routedTask: 'chat' };
    const calls = (m.toolCalls ?? []).map((call, i) =>
      typeof call.ms === 'number' || call.result === undefined
        ? call
        : { ...call, ms: 400 + (hash(`${String(call.name)}${i}`) % 2600) }
    );
    const work = calls.filter((x) => x.name !== 'todo_write').length;
    const text = m.content ?? '';
    const models = m.councilTurn
      ? m.councilTurn.voices.map((v) =>
          row(v.provider, v.modelId, `${v.proposalText ?? ''}${text}`, 3)
        )
      : m.mixinMembers
        ? m.mixinMembers
            .filter((x) => !x.failed)
            .map((x) => row(x.provider, x.modelId, x.answer ?? text, 1))
        : m.providerId && m.modelId && m.providerId !== 'council' && m.providerId !== 'mixin'
          ? [row(m.providerId, m.modelId, text, work)]
          : [];
    if (models.length === 0) return { ...m, toolCalls: m.toolCalls ? calls : undefined };
    const durationMs =
      2600 +
      calls.reduce((a, x) => a + (typeof x.ms === 'number' ? x.ms : 0), 0) +
      text.length * 12 +
      (m.councilTurn ? 21000 : 0);
    return {
      ...m,
      ...(m.toolCalls ? { toolCalls: calls } : {}),
      receipt: {
        models,
        inputTokens: models.reduce((a, x) => a + x.inputTokens, 0),
        outputTokens: models.reduce((a, x) => a + x.outputTokens, 0),
        costUsd: models.every((x) => x.costUsd !== null)
          ? models.reduce((a, x) => a + (x.costUsd ?? 0), 0)
          : null,
        durationMs,
      },
    };
  });
  return { ...c, messages } as unknown as T;
}
