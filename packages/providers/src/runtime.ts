import type {
  LanguageModelHandle,
  ChatChunk,
  ChatRequest,
  ChatResponse,
  Modality,
  StructuredResponse,
  ToolSet,
} from '@chat/sdk';
import type { ZodType } from 'zod';
import {
  generateText,
  isStepCount,
  Output,
  streamText,
  type JSONValue,
  type LanguageModel,
} from 'ai';
import { convertMessages, splitInstructions, throwIfErrorPart } from './utils';
import { MAX_TOOL_STEPS } from './constants';
import { normalizeUsage, type NormalizedUsage } from './usage';

/**
 * Shared AI SDK call path for every provider adapter.
 *
 * Before the AI SDK 7 migration each adapter (OpenAI, Anthropic, Google,
 * OpenAI-compatible) carried its own copy of the `generateText` /
 * `streamText` / `generateObject` calls and of the stream-part translation
 * loop. They only differed in the client factory and in a couple of defaults,
 * so the SDK-facing logic now lives here, once. Adapters build the
 * `LanguageModel` and pass their defaults; everything else (prompt shape, tool
 * loop stop condition, stream translation, usage normalization) is uniform.
 */
export interface RunOptions {
  providerId: string;
  model: LanguageModel;
  request: ChatRequest;
  /** Modalities the transport/model can take; drives PDF/image routing. */
  targetModalities: Modality[];
  providerOptions?: Record<string, Record<string, JSONValue>>;
  /** Fallbacks used when the request does not set them (Anthropic needs a max). */
  defaults?: { temperature?: number; maxOutputTokens?: number };
  signal?: AbortSignal;
  tools?: ToolSet;
  /**
   * The endpoint only accepts streamed responses (ChatGPT/Codex backend:
   * «Stream must be set to true»). Non-streaming calls (Council, Mixing,
   * structured output) then run through `streamText` and are collected.
   */
  streamOnly?: boolean;
}

/** The model and call options of a provider, for callers with their own loop. */
export function toLanguageModelHandle(opts: RunOptions): LanguageModelHandle {
  return {
    model: opts.model,
    ...(opts.providerOptions ? { providerOptions: opts.providerOptions } : {}),
    ...(opts.defaults ? { defaults: opts.defaults } : {}),
    ...(opts.streamOnly ? { streamOnly: true } : {}),
  };
}

function callSettings(opts: RunOptions) {
  const { request, defaults, signal, providerOptions } = opts;
  const { instructions, messages } = splitInstructions(
    convertMessages(request.messages, { targetModalities: opts.targetModalities })
  );
  const temperature = request.temperature ?? defaults?.temperature;
  const maxOutputTokens = request.maxTokens ?? defaults?.maxOutputTokens;
  return {
    model: opts.model,
    // AI SDK 7 rejects `system` messages inside `messages` by default; all of
    // ours are server-built context (persona, date, tool guidance, memory), so
    // they are hoisted to the top-level `instructions` option in order.
    ...(instructions ? { instructions } : {}),
    messages,
    ...(temperature !== undefined ? { temperature } : {}),
    ...(maxOutputTokens !== undefined ? { maxOutputTokens } : {}),
    ...(signal ? { abortSignal: signal } : {}),
    ...(providerOptions ? { providerOptions } : {}),
  };
}

/**
 * Multi-step tool loop. In AI SDK 4 this was `maxSteps`; since AI SDK 5 the
 * loop is controlled by `stopWhen`, and the default (`isStepCount(1)`) stops
 * right after the first tool call — the "se queda Pensando… y nunca responde"
 * bug. See `MAX_TOOL_STEPS` for why the bound must stay explicit.
 */
export function resolveMaxSteps(request: Pick<ChatRequest, 'maxToolSteps'>): number {
  const n = request.maxToolSteps;
  return typeof n === 'number' && Number.isInteger(n) && n >= 1 ? n : MAX_TOOL_STEPS;
}

function toolSettings(tools: ToolSet | undefined, maxSteps: number) {
  return tools ? { tools, stopWhen: isStepCount(maxSteps) } : {};
}

function usageFields(usage: NormalizedUsage) {
  return {
    tokensUsed: usage.totalTokens,
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
  };
}

export async function runChat(opts: RunOptions): Promise<ChatResponse> {
  if (opts.streamOnly) return runChatViaStream(opts);
  const start = Date.now();
  const result = await generateText({
    ...callSettings(opts),
    ...toolSettings(opts.tools, resolveMaxSteps(opts.request)),
  });
  // `usage` aggregates every step of the tool loop (AI SDK 7 semantics).
  const usage = normalizeUsage(result.usage);
  const reasoning = result.finalStep?.reasoningText;
  return {
    content: result.text,
    model: opts.request.model,
    provider: opts.providerId,
    ...usageFields(usage),
    latencyMs: Date.now() - start,
    ...(reasoning ? { reasoning } : {}),
  };
}

/** `runChat` for stream-only endpoints: same result, collected from a stream. */
async function runChatViaStream(opts: RunOptions): Promise<ChatResponse> {
  const start = Date.now();
  const result = streamText({
    ...callSettings(opts),
    ...toolSettings(opts.tools, resolveMaxSteps(opts.request)),
  });
  const [text, usageRaw, reasoningText] = await Promise.all([
    result.text,
    result.totalUsage,
    result.reasoningText,
  ]);
  const usage = normalizeUsage(usageRaw);
  return {
    content: text,
    model: opts.request.model,
    provider: opts.providerId,
    ...usageFields(usage),
    latencyMs: Date.now() - start,
    ...(reasoningText ? { reasoning: reasoningText } : {}),
  };
}

export async function runStructured<T>(
  opts: Omit<RunOptions, 'tools'>,
  schema: ZodType<T>
): Promise<StructuredResponse<T>> {
  const start = Date.now();
  if (opts.streamOnly) {
    const streamed = streamText({
      ...callSettings(opts),
      output: Output.object({ schema }),
    });
    const [object, usageRaw] = await Promise.all([streamed.output, streamed.totalUsage]);
    const usage = normalizeUsage(usageRaw);
    return {
      object: object as T,
      model: opts.request.model,
      provider: opts.providerId,
      ...usageFields(usage),
      latencyMs: Date.now() - start,
    };
  }
  // `generateObject` is deprecated since AI SDK 6: structured output is a
  // `generateText` call with an `output` specification.
  const result = await generateText({
    ...callSettings(opts),
    output: Output.object({ schema }),
  });
  const usage = normalizeUsage(result.usage);
  return {
    object: result.output as T,
    model: opts.request.model,
    provider: opts.providerId,
    ...usageFields(usage),
    latencyMs: Date.now() - start,
  };
}

type LoosePart = { type: string; [k: string]: unknown };

/**
 * Translates one AI SDK stream part into our provider-neutral `ChatChunk`.
 * Returns `null` for parts the chat protocol does not surface (step
 * boundaries, tool-input deltas, sources, …). Exported for unit tests.
 */
export function partToChunk(
  part: LoosePart,
  base: Pick<ChatChunk, 'model' | 'provider'>
): ChatChunk | null {
  throwIfErrorPart(part);
  switch (part.type) {
    case 'text-delta': {
      const text = part['text'];
      return typeof text === 'string' && text.length > 0
        ? { ...base, token: text, isFinished: false }
        : null;
    }
    case 'reasoning-delta': {
      const text = part['text'];
      return typeof text === 'string' && text.length > 0
        ? { ...base, token: '', reasoning: text, isFinished: false }
        : null;
    }
    case 'tool-call':
      return {
        ...base,
        token: '',
        toolCall: {
          name: part['toolName'] as string,
          args: part['input'],
          ...(typeof part['toolCallId'] === 'string' ? { id: part['toolCallId'] } : {}),
        },
        isFinished: false,
      };
    case 'tool-result':
      return {
        ...base,
        token: '',
        toolResult: { name: part['toolName'] as string, result: part['output'] },
        isFinished: false,
      };
    case 'tool-error': {
      // Since AI SDK 5 a throwing tool no longer aborts the turn: the error is
      // fed back to the model and the loop continues. Surface it as a result
      // so the UI can close the pending tool card instead of spinning.
      const err = part['error'];
      const message =
        err instanceof Error ? err.message : typeof err === 'string' ? err : 'Tool failed';
      return {
        ...base,
        token: '',
        toolResult: { name: part['toolName'] as string, result: { error: message } },
        isFinished: false,
      };
    }
    default:
      return null;
  }
}

/**
 * Joins the answer text across the agentic loop's steps. Each step's text
 * arrives as its own run of deltas with nothing between them, so «…en
 * Ajustes.» + «Dime el nombre…» would read «…Ajustes.Dime…». When a step's
 * first text follows earlier text that does not end in whitespace (and does
 * not itself start with whitespace), a paragraph break is prepended. The
 * break travels in the token stream, so the live view, the persisted message
 * and every resumed client see the same text.
 */
export function createStepTextJoiner() {
  let last = '';
  let newStep = false;
  return {
    /** A new step of the loop started. */
    step() {
      newStep = true;
    },
    /** The token to emit for this text delta. */
    text(token: string): string {
      if (!token) return token;
      let out = token;
      if (newStep && last && !/\s$/.test(last) && !/^\s/.test(token)) out = `\n\n${token}`;
      newStep = false;
      last = out;
      return out;
    },
  };
}

type Preparing = NonNullable<ChatChunk['toolPreparing']>;

/** How much of a call's partial arguments is kept for field sniffing. */
const PREPARING_SCAN_CHARS = 4_096;

function jsonStringField(text: string, key: string): string | undefined {
  // A complete JSON string value (closing quote seen): «"filename": "x.pdf"».
  const m = new RegExp(`"${key}"\\s*:\\s*"((?:[^"\\\\]|\\\\.){1,200})"`).exec(text);
  if (!m) return undefined;
  try {
    return JSON.parse(`"${m[1]}"`) as string;
  } catch {
    return undefined;
  }
}

/**
 * Follows tool calls while the model is still writing their arguments
 * (`tool-input-start` / `tool-input-delta`) and reports them as lightweight
 * `toolPreparing` notes: once when the call starts and once more when its
 * `filename` / `format` become readable in the partial JSON. Only the first
 * few KB of each call are kept (those fields come first in `create_file`);
 * the payload itself is never forwarded. Exported for unit tests.
 */
export function createToolInputTracker() {
  const calls = new Map<string, Preparing & { text: string; done: boolean }>();
  const snapshot = ({ id, name, filename, format }: Preparing): Preparing => ({
    id,
    name,
    ...(filename ? { filename } : {}),
    ...(format ? { format } : {}),
  });
  return {
    /** The note to emit for this part, or null. */
    part(part: LoosePart): Preparing | null {
      const id = part['id'];
      if (typeof id !== 'string') return null;
      if (part.type === 'tool-input-start') {
        const name = part['toolName'];
        if (typeof name !== 'string' || !name) return null;
        const call = { id, name, text: '', done: false };
        calls.set(id, call);
        return snapshot(call);
      }
      if (part.type === 'tool-input-delta') {
        const call = calls.get(id);
        const delta = part['delta'];
        if (!call || call.done || typeof delta !== 'string') return null;
        call.text = (call.text + delta).slice(0, PREPARING_SCAN_CHARS);
        const filename = call.filename ?? jsonStringField(call.text, 'filename');
        const format = call.format ?? jsonStringField(call.text, 'format');
        const changed = filename !== call.filename || format !== call.format;
        call.filename = filename;
        call.format = format;
        // Stop scanning once both are known or the scan window is full.
        if ((filename && format) || call.text.length >= PREPARING_SCAN_CHARS) {
          call.done = true;
          call.text = '';
        }
        return changed ? snapshot(call) : null;
      }
      if (part.type === 'tool-input-end' || part.type === 'tool-call') {
        calls.delete(typeof part['toolCallId'] === 'string' ? part['toolCallId'] : id);
      }
      return null;
    },
  };
}

/** How long the end of a stream waits for the provider's usage report. */
export const USAGE_TIMEOUT_MS = 5_000;

export async function* runStream(opts: RunOptions): AsyncIterable<ChatChunk> {
  const base = { model: opts.request.model, provider: opts.providerId };
  const result = streamText({
    ...callSettings(opts),
    ...toolSettings(opts.tools, resolveMaxSteps(opts.request)),
    // Errors are surfaced through the `error` stream part (re-thrown by
    // `partToChunk`); silence the SDK's default console logging of them.
    onError: () => {},
  });

  const maxSteps = resolveMaxSteps(opts.request);
  let stepIndex = 0;
  const joiner = createStepTextJoiner();
  const inputs = createToolInputTracker();
  for await (const part of result.stream) {
    const loose = part as unknown as LoosePart;
    if (
      loose.type === 'tool-input-start' ||
      loose.type === 'tool-input-delta' ||
      loose.type === 'tool-input-end'
    ) {
      const preparing = inputs.part(loose);
      if (preparing) yield { ...base, token: '', toolPreparing: preparing, isFinished: false };
      continue;
    }
    if (loose.type === 'start-step') {
      stepIndex++;
      joiner.step();
      // Step 1 is the plain answer; only surface the agentic loop's later steps.
      if (stepIndex > 1 && opts.tools) {
        yield { ...base, token: '', step: { index: stepIndex, max: maxSteps }, isFinished: false };
      }
      continue;
    }
    const chunk = partToChunk(loose, base);
    if (!chunk) continue;
    if (chunk.token) chunk.token = joiner.text(chunk.token);
    yield chunk;
  }

  // An aborted stream ends with an `abort` part; the caller already handles
  // the stop, so do not wait on (or fail with) the usage promise.
  if (opts.signal?.aborted) return;

  // Usage is informative: never let a provider that does not settle it hold
  // the turn open (the client would keep spinning).
  const usage = normalizeUsage(
    await Promise.race([
      Promise.resolve(result.usage).catch(() => undefined),
      new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), USAGE_TIMEOUT_MS)),
    ])
  );
  yield {
    ...base,
    token: '',
    isFinished: true,
    usage:
      usage.totalTokens !== undefined ||
      usage.inputTokens !== undefined ||
      usage.outputTokens !== undefined
        ? {
            inputTokens: usage.inputTokens,
            outputTokens: usage.outputTokens,
            totalTokens: usage.totalTokens,
          }
        : undefined,
  };
}
