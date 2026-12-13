import type {
  ProviderPlugin,
  ModelCapability,
  ChatRequest,
  ChatResponse,
  ChatChunk,
  ToolSet,
  StructuredResponse,
  LanguageModelHandle,
} from '@chat/sdk';
import type { ZodType } from 'zod';
import { createOpenAI } from '@ai-sdk/openai';
import { getModel } from '@chat/router';
import {
  runChat,
  runStream,
  runStructured,
  type RunOptions,
  toLanguageModelHandle,
} from './runtime';
import { buildProviderOptions } from './effort';

export interface OpenAIConfig {
  id?: string;
  name?: string;
  baseURL?: string;
  headers?: Record<string, string>;
  fetch?: typeof fetch;
  useResponsesApi?: boolean;
  /**
   * Forwarded to `createOpenAI` as-is. Pass `null` to explicitly omit the
   * `OpenAI-Organization` header (the AI SDK's default sends the literal
   * string "undefined" if not provided, which ChatGPT rejects).
   */
  organization?: string | null;
  /** Same as `organization`, for the `OpenAI-Project` header. */
  project?: string | null;
}

export class OpenAIProvider implements ProviderPlugin {
  id: string;
  name: string;
  private baseURL?: string;
  private headers?: Record<string, string>;
  private fetchFn?: typeof fetch;
  private useResponsesApi: boolean;
  private organization?: string | null;
  private project?: string | null;

  constructor(config?: OpenAIConfig) {
    this.id = config?.id ?? 'openai';
    this.name = config?.name ?? 'OpenAI';
    this.baseURL = config?.baseURL;
    this.headers = config?.headers;
    this.fetchFn = config?.fetch;
    this.useResponsesApi = config?.useResponsesApi ?? false;
    this.organization = config?.organization;
    this.project = config?.project;
  }

  getCapabilities(): ModelCapability[] {
    return [
      {
        modelId: 'gpt-5.4',
        provider: this.id,
        modalities: ['text', 'image', 'audio', 'file'],
        features: ['tool-use', 'vision', 'structured-output', 'pdf-input'],
        contextWindow: 128000,
      },
      {
        modelId: 'gpt-4o',
        provider: this.id,
        modalities: ['text', 'image'],
        features: ['tool-use', 'vision', 'structured-output'],
        contextWindow: 128000,
      },
      {
        modelId: 'gpt-4o-mini',
        provider: this.id,
        modalities: ['text', 'image'],
        features: ['tool-use', 'vision'],
        contextWindow: 128000,
      },
      {
        modelId: 'o3-mini',
        provider: this.id,
        modalities: ['text'],
        features: ['reasoning', 'tool-use'],
        contextWindow: 200000,
      },
    ];
  }

  private getClient(apiKey: string) {
    return createOpenAI({
      apiKey,
      ...(this.baseURL ? { baseURL: this.baseURL } : {}),
      ...(this.headers ? { headers: this.headers } : {}),
      ...(this.fetchFn ? { fetch: this.fetchFn } : {}),
      // Only forward organization/project when the caller set a real string.
      // null and undefined both mean "omit the header" — the AI SDK would
      // otherwise serialize `undefined` as the literal string "undefined".
      ...(typeof this.organization === 'string' ? { organization: this.organization } : {}),
      ...(typeof this.project === 'string' ? { project: this.project } : {}),
    });
  }

  /**
   * Effort/variant options plus, on the Responses API (Codex / ChatGPT OAuth),
   * `store: false`: the ChatGPT backend rejects stored responses, and telling
   * the SDK up front keeps it from referencing server-stored items (which do
   * not exist) between tool-loop steps.
   */
  private providerOptions(request: ChatRequest) {
    const base = buildProviderOptions(this.id, 'openai', request);
    if (!this.useResponsesApi) return base;
    return { ...base, openai: { ...(base?.openai ?? {}), store: false } };
  }

  private runOptions(
    request: ChatRequest,
    apiKey: string,
    signal?: AbortSignal,
    tools?: ToolSet,
    opts: { agentLoop?: boolean } = {}
  ): RunOptions {
    const client = this.getClient(apiKey);
    const providerOptions = this.providerOptions(request);
    // /chat/completions rejects function tools together with reasoning on
    // current reasoning models («use /v1/responses»): calls with tools and
    // agent loops (Imagine's factory) use the Responses API; plain answers
    // keep /chat/completions, as before.
    const responses =
      this.useResponsesApi || opts.agentLoop === true || Object.keys(tools ?? {}).length > 0;
    return {
      providerId: this.id,
      model: responses ? client.responses(request.model) : client.chat(request.model),
      request,
      // Resolve the target model's modalities so convertMessages can route
      // PDFs natively when supported, or inline extracted text otherwise.
      targetModalities: getModel(this.id, request.model)?.modalities ?? ['text'],
      ...(providerOptions ? { providerOptions } : {}),
      // The ChatGPT/Codex backend rejects non-streamed calls with 400
      // «Stream must be set to true» (seen in Council proposals).
      ...(this.useResponsesApi ? { streamOnly: true } : {}),
      signal,
      tools,
    };
  }

  languageModel(modelId: string, apiKey: string): LanguageModelHandle {
    return toLanguageModelHandle(
      this.runOptions({ messages: [], model: modelId }, apiKey, undefined, undefined, {
        agentLoop: true,
      })
    );
  }

  async chat(
    request: ChatRequest,
    apiKey: string,
    signal?: AbortSignal,
    tools?: ToolSet
  ): Promise<ChatResponse> {
    return await runChat(this.runOptions(request, apiKey, signal, tools));
  }

  async chatStructured<T>(
    request: ChatRequest,
    schema: ZodType<T>,
    apiKey: string,
    signal?: AbortSignal
  ): Promise<StructuredResponse<T>> {
    return await runStructured(this.runOptions(request, apiKey, signal), schema);
  }

  // Kept an async generator: nothing (not even client construction) runs until
  // the caller starts iterating, which the route's retry loop relies on.
  async *streamChat(
    request: ChatRequest,
    apiKey: string,
    signal?: AbortSignal,
    tools?: ToolSet
  ): AsyncIterable<ChatChunk> {
    yield* runStream(this.runOptions(request, apiKey, signal, tools));
  }
}
