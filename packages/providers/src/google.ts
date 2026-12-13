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
import { createGoogleGenerativeAI } from '@ai-sdk/google';
import { getModel } from '@chat/router';
import {
  runChat,
  runStream,
  runStructured,
  type RunOptions,
  toLanguageModelHandle,
} from './runtime';
import { buildProviderOptions } from './effort';

export interface GoogleConfig {
  id?: string;
  name?: string;
  baseURL?: string;
}

export class GoogleProvider implements ProviderPlugin {
  id: string;
  name: string;
  private baseURL?: string;

  constructor(config?: GoogleConfig) {
    this.id = config?.id ?? 'google';
    this.name = config?.name ?? 'Google';
    this.baseURL = config?.baseURL;
  }

  getCapabilities(): ModelCapability[] {
    return [
      {
        modelId: 'gemini-1.5-pro',
        provider: this.id,
        modalities: ['text', 'image', 'audio', 'file'],
        features: ['tool-use', 'vision', 'structured-output'],
        contextWindow: 2000000,
      },
      {
        modelId: 'gemini-1.5-flash',
        provider: this.id,
        modalities: ['text', 'image', 'audio'],
        features: ['tool-use', 'vision'],
        contextWindow: 1000000,
      },
      {
        modelId: 'gemini-2.0-flash-exp',
        provider: this.id,
        modalities: ['text', 'image', 'audio'],
        features: ['tool-use', 'vision', 'reasoning'],
        contextWindow: 1000000,
      },
    ];
  }

  private getClient(apiKey: string) {
    return createGoogleGenerativeAI({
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
    const providerOptions = buildProviderOptions(this.id, 'google', request);
    return {
      providerId: this.id,
      model: client(request.model),
      request,
      // Resolve the target model's modalities so convertMessages can route
      // PDFs natively when supported, or inline extracted text otherwise.
      targetModalities: getModel(this.id, request.model)?.modalities ?? ['text'],
      ...(providerOptions ? { providerOptions } : {}),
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
