import { z } from 'zod';
import type { Message, ProviderPlugin } from '@chat/sdk';
import { isUseCaseEligible } from '@chat/router';
import { storeMemory, type MemoryRepository } from './memory';

type InterfaceLanguage = 'zh' | 'en' | 'es';

/**
 * Schema for the memory extractor's structured output. Keeping it narrow makes
 * parsing reliable and avoids bloating the context window with long memories.
 */
export const ExtractedMemoriesSchema = z.object({
  memories: z
    .array(z.string().trim().min(1).max(500))
    .max(5)
    .describe(
      'Short list of atomic user facts: preferences, projects, personal/professional context, constraints, or recurring tools. Empty when nothing is worth remembering. Use the requested output language.'
    ),
});

export type ExtractedMemories = z.infer<typeof ExtractedMemoriesSchema>;

export interface ExtractMemoriesInput {
  provider: ProviderPlugin;
  modelId: string;
  apiKey: string;
  userId: string;
  conversationId?: string;
  messages: readonly Message[];
  interfaceLanguage?: unknown;
  signal?: AbortSignal;
}

export interface MemoryExtractorLogger {
  warn(bindings: { err: unknown; modelId?: string }, message: string): void;
  info(bindings: { userId: string; count: number }, message: string): void;
}

const MAX_CONTENT_LENGTH = 1_200;

/**
 * Extracts atomic memory facts from the last user/assistant exchange.
 *
 * Best-effort: any failure returns an empty array and the caller continues.
 * The call is meant to be fire-and-forget after the assistant response has
 * already been sent/persisted, so it never blocks the chat path.
 */
export async function extractMemoriesFromExchange(
  input: ExtractMemoriesInput
): Promise<ExtractedMemories> {
  // The chat turn's model is reused for extraction; if the capability matrix
  // says it can't do memory-extraction (e.g. an embedding model), skip the
  // doomed call entirely instead of burning a request that will fail.
  if (!isUseCaseEligible(input.provider.id, input.modelId, 'memory-extraction')) {
    return { memories: [] };
  }

  const interfaceLanguage = resolveInterfaceLanguage(input.interfaceLanguage);
  const exchange = buildExchangeSnapshot(input.messages, interfaceLanguage);
  if (!exchange) return { memories: [] };

  const prompt = buildExtractionPrompt(exchange, interfaceLanguage);

  try {
    const structured = await input.provider.chatStructured(
      {
        messages: [{ role: 'user', content: prompt }],
        model: input.modelId,
        temperature: 0.2,
        maxTokens: 800,
      },
      ExtractedMemoriesSchema,
      input.apiKey,
      input.signal
    );

    return sanitizeExtractedMemories(structured.object);
  } catch {
    // Fallback to plain text + JSON parse for providers/models without native
    // structured output.
    try {
      const response = await input.provider.chat(
        {
          messages: [{ role: 'user', content: prompt }],
          model: input.modelId,
          temperature: 0.2,
          maxTokens: 800,
        },
        input.apiKey,
        input.signal
      );

      const parsed = parseMemoryJson(response.content);
      return sanitizeExtractedMemories(parsed);
    } catch {
      // Both attempts failed; degrade silently. Extraction must never break chat.
      return { memories: [] };
    }
  }
}

export interface PersistMemoriesInput {
  repository: MemoryRepository;
  userId: string;
  conversationId?: string;
  memories: readonly string[];
  logger: MemoryExtractorLogger;
}

/**
 * Persists extracted memories, swallowing duplicates and failures.
 */
export async function persistExtractedMemories(input: PersistMemoriesInput): Promise<void> {
  if (input.memories.length === 0) return;

  let stored = 0;
  for (const content of input.memories) {
    try {
      await storeMemory(input.repository, {
        userId: input.userId,
        content,
        source: input.conversationId
          ? { type: 'conversation', conversationId: input.conversationId }
          : { type: 'manual' },
      });
      stored++;
    } catch (err) {
      // Duplicate is expected and harmless; other errors are logged but not thrown.
      if (!(err instanceof Error && err.message.includes('duplicate'))) {
        input.logger.warn({ err }, 'memory extraction: persist failed');
      }
    }
  }

  input.logger.info({ userId: input.userId, count: stored }, 'memories extracted');
}

function resolveInterfaceLanguage(value: unknown): InterfaceLanguage {
  if (typeof value !== 'string') return 'zh';
  const normalized = value.toLowerCase();
  if (normalized === 'zh' || normalized.startsWith('zh-')) return 'zh';
  if (normalized === 'en' || normalized.startsWith('en-')) return 'en';
  if (normalized === 'es' || normalized.startsWith('es-')) return 'es';
  return 'zh';
}

function buildExchangeSnapshot(
  messages: readonly Message[],
  interfaceLanguage: InterfaceLanguage
): string | null {
  const lastUser = findLastMessage(messages, 'user');
  const lastAssistant = findLastMessage(messages, 'assistant');

  if (!lastUser) return null;

  const userLabel =
    interfaceLanguage === 'zh' ? '用户' : interfaceLanguage === 'es' ? 'Usuario' : 'User';
  const assistantLabel =
    interfaceLanguage === 'zh' ? '助手' : interfaceLanguage === 'es' ? 'Asistente' : 'Assistant';
  const parts: string[] = [];
  parts.push(`${userLabel}: ${truncate(lastUser.content, MAX_CONTENT_LENGTH)}`);

  if (lastAssistant) {
    parts.push(`${assistantLabel}: ${truncate(lastAssistant.content, MAX_CONTENT_LENGTH)}`);
  }

  return parts.join('\n\n');
}

function findLastMessage(messages: readonly Message[], role: Message['role']): Message | undefined {
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index];
    if (message?.role === role) return message;
  }
  return undefined;
}

function buildExtractionPrompt(exchange: string, interfaceLanguage: InterfaceLanguage): string {
  if (interfaceLanguage === 'es') {
    return [
      'Eres un extractor de memoria a largo plazo. Analiza este intercambio de chat y extrae hechos concretos sobre el usuario que serían útiles recordar en conversaciones futuras.',
      '',
      'Reglas:',
      '- Extrae solo datos del usuario: preferencias, proyectos, contexto personal/profesional, restricciones, herramientas frecuentes.',
      '- Cada hecho debe ser atómico (una sola idea) y conciso (máximo ~200 caracteres).',
      '- Escribe todos los textos de "memories" en español, salvo nombres propios, código o nombres de productos que deban conservarse.',
      '- NO incluyas información sensible como contraseñas, tokens, números de tarjeta o datos de salud detallados.',
      '- NO repitas hechos obvios ("el usuario está chateando").',
      '- Si no hay nada digno de recordar, devuelve un array vacío.',
      '- Responde SOLO con JSON válido de esta forma: {"memories": ["hecho 1", "hecho 2"]}',
      '',
      exchange,
    ].join('\n');
  }

  if (interfaceLanguage === 'en') {
    return [
      'You are a long-term memory extractor. Analyze this chat exchange and extract concrete facts about the user that would be useful to remember in future conversations.',
      '',
      'Rules:',
      '- Extract only user facts: preferences, projects, personal/professional context, constraints, or recurring tools.',
      '- Each fact must be atomic (one idea) and concise (maximum ~200 characters).',
      '- Write every "memories" string in English, except proper nouns, code, or product names that should stay as-is.',
      '- Do NOT include sensitive information such as passwords, tokens, card numbers, or detailed health data.',
      '- Do NOT repeat obvious facts ("the user is chatting").',
      '- If nothing is worth remembering, return an empty array.',
      '- Respond ONLY with valid JSON in this shape: {"memories": ["fact 1", "fact 2"]}',
      '',
      exchange,
    ].join('\n');
  }

  return [
    '你是长期记忆提取器。分析下面这轮聊天，提取未来对话中值得记住的用户事实。',
    '',
    '规则：',
    '- 只提取用户相关事实：偏好、项目、个人/职业背景、限制条件、常用工具。',
    '- 每条事实必须是原子的（一条只表达一个意思），并且简洁（最多约 200 个字符）。',
    '- 所有 "memories" 字符串必须使用中文；专有名词、代码或产品名可以保留原文。',
    '- 不要包含敏感信息，例如密码、token、银行卡号或详细健康信息。',
    '- 不要记录显而易见的事实（例如“用户正在聊天”）。',
    '- 如果没有值得记住的内容，返回空数组。',
    '- 只返回合法 JSON，格式如下：{"memories": ["事实 1", "事实 2"]}',
    '',
    exchange,
  ].join('\n');
}

function sanitizeExtractedMemories(parsed: unknown): ExtractedMemories {
  const safe = ExtractedMemoriesSchema.safeParse(parsed);
  if (!safe.success) return { memories: [] };
  return safe.data;
}

function parseMemoryJson(raw: string): unknown {
  const cleaned = raw
    .replace(/^```json\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  return JSON.parse(cleaned);
}

function truncate(value: string, maxChars: number): string {
  if (value.length <= maxChars) return value;
  return `${value.slice(0, maxChars).trim()}…`;
}
