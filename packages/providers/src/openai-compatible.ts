import { defaultOutputTokens } from './models-dev';
import type {
  ProviderPlugin,
  ModelCapability,
  ChatRequest,
  ChatResponse,
  ChatChunk,
  ToolSet,
  StructuredResponse,
  Modality,
  LanguageModelHandle,
} from '@chat/sdk';
import type { ZodType } from 'zod';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { getModel } from '@chat/router';
import {
  runChat,
  runStream,
  runStructured,
  type RunOptions,
  toLanguageModelHandle,
} from './runtime';
import { buildProviderOptions } from './effort';

/**
 * The @ai-sdk/openai-compatible transport cannot carry `file` content parts: it
 * throws `UnsupportedFunctionalityError("File content parts in user messages")`.
 * The limit is the transport, not the model — so even if a model supports PDF
 * upstream, here we strip `pdf`/`file` from the target modalities. That forces
 * `convertMessages` to inline the PDF's extracted text instead of emitting a
 * file part. Images (`image_url`) are supported, so they stay.
 *
 * Regression: uploading a PDF to a Kimi/Minimax-style model crashed the turn.
 */
export function transportModalities(modalities: Modality[]): Modality[] {
  return modalities.filter((m) => m !== 'pdf' && m !== 'file');
}

export interface OpenAICompatibleConfig {
  id: string;
  name: string;
  baseURL: string;
  apiEndpoint?: string; // Custom endpoint path (e.g., "/text/chatcompletion_v2")
  headers?: Record<string, string>;
  capabilities: ModelCapability[];
}

export class OpenAICompatibleProvider implements ProviderPlugin {
  id: string;
  name: string;
  private baseURL: string;
  private apiEndpoint?: string;
  private headers?: Record<string, string>;
  private capabilities: ModelCapability[];

  constructor(config: OpenAICompatibleConfig) {
    this.id = config.id;
    this.name = config.name;
    this.baseURL = config.baseURL;
    this.apiEndpoint = config.apiEndpoint;
    this.headers = config.headers;
    this.capabilities = config.capabilities;
  }

  getCapabilities(): ModelCapability[] {
    return this.capabilities;
  }

  private getClient(apiKey: string) {
    const customFetch =
      this.apiEndpoint || this.headers
        ? async (input: string | URL | Request, init?: RequestInit) => {
            const url = input.toString();
            let modifiedUrl = url;
            let modifiedInit = init;

            // Replace standard endpoint with custom endpoint
            if (this.apiEndpoint) {
              modifiedUrl = url.replace('/chat/completions', this.apiEndpoint);
            }

            // Merge custom headers
            if (this.headers) {
              modifiedInit = {
                ...init,
                headers: {
                  ...(init?.headers ?? {}),
                  ...this.headers,
                },
              };
            }

            return fetch(modifiedUrl, modifiedInit);
          }
        : undefined;

    return createOpenAICompatible({
      name: this.id,
      baseURL: this.baseURL,
      apiKey,
      ...(customFetch ? { fetch: customFetch } : {}),
    });
  }

  private runOptions(
    request: ChatRequest,
    apiKey: string,
    signal?: AbortSignal,
    tools?: ToolSet
  ): RunOptions {
    const client = this.getClient(apiKey);
    const providerOptions = buildProviderOptions(this.id, 'openai-compatible', request);
    return {
      providerId: this.id,
      model: client(request.model),
      request,
      // Resolve the target model's modalities so convertMessages can route
      // PDFs natively when supported, or inline extracted text otherwise.
      targetModalities: transportModalities(
        getModel(this.id, request.model)?.modalities ?? ['text']
      ),
      ...(providerOptions ? { providerOptions } : {}),
      defaults: {
        temperature: 0.7,
        maxOutputTokens: defaultOutputTokens(this.id, request.model),
      },
      signal,
      tools,
    };
  }

  languageModel(modelId: string, apiKey: string): LanguageModelHandle {
    return toLanguageModelHandle(this.runOptions({ messages: [], model: modelId }, apiKey));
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
