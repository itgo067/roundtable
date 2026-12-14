import { defaultOutputTokens } from './models-dev';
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
import { createAnthropic } from '@ai-sdk/anthropic';
import { getModel } from '@chat/router';
import {
  runChat,
  runStream,
  runStructured,
  type RunOptions,
  toLanguageModelHandle,
} from './runtime';
import { buildProviderOptions } from './effort';

export interface AnthropicConfig {
  id?: string;
  name?: string;
  baseURL?: string;
}

export class AnthropicProvider implements ProviderPlugin {
  id: string;
  name: string;
  private baseURL?: string;

  constructor(config?: AnthropicConfig) {
    this.id = config?.id ?? 'anthropic';
    this.name = config?.name ?? 'Anthropic';
    this.baseURL = config?.baseURL;
  }

  getCapabilities(): ModelCapability[] {
    return [
      {
        modelId: 'claude-3-5-sonnet-20241022',
        provider: this.id,
        modalities: ['text', 'image'],
        features: ['tool-use', 'vision', 'structured-output'],
        contextWindow: 200000,
      },
      {
        modelId: 'claude-3-opus-20240229',
        provider: this.id,
        modalities: ['text', 'image'],
        features: ['tool-use', 'vision', 'structured-output'],
        contextWindow: 200000,
      },
      {
        modelId: 'claude-3-haiku-20240307',
        provider: this.id,
        modalities: ['text', 'image'],
        features: ['tool-use', 'vision'],
        contextWindow: 200000,
      },
    ];
  }

  private getClient(apiKey: string) {
    return createAnthropic({
      apiKey,
      ...(this.baseURL ? { baseURL: this.baseURL } : {}),
    });
  }

  private runOptions(
    request: ChatRequest,
    apiKey: string,
    signal?: AbortSignal,
    tools?: ToolSet
  ): RunOptions {
    const client = this.getClient(apiKey);
    const providerOptions = buildProviderOptions(this.id, 'anthropic', request);
    return {
      providerId: this.id,
      model: client(request.model),
      request,
      // Resolve the target model's modalities so convertMessages can route
      // PDFs natively when supported, or inline extracted text otherwise.
      targetModalities: getModel(this.id, request.model)?.modalities ?? ['text'],
      ...(providerOptions ? { providerOptions } : {}),
      defaults: {
        temperature: 0.7,
        // Anthropic requires max_tokens; 4096 only when the model is unknown.
        maxOutputTokens: defaultOutputTokens(this.id, request.model, 4096),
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
