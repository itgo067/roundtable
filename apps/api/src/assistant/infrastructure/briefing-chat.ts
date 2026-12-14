import { route } from '@chat/router';
import type { ChatRequest, Message, RoutingDecision, UserPreference } from '@chat/sdk';
import type { PrismaClient } from '@chat/db';
import { selectAllConfiguredProviders, type SelectedProvider } from '../../lib/select-provider';
import { recordUsageEvent } from '../../lib/usage-events';
import { buildChatTools, createToolContext, type ToolLogger } from '../../tools';
import { withSystemContext } from '../../tools/prompt-contributors';
import type { BriefingSettings } from '../domain/types';

/**
 * Generates the daily briefing through the same pipeline a single-model chat
 * turn uses: router → user's configured providers (BYOK, active-model
 * allowlist) → tool registry + system prompt contributors → `provider.chat`.
 * Unattended: every write/action tool (calendar creation, reminders, notes,
 * create_file, MCP tools not declared read-only) is disabled, so the briefing
 * can only read. The exchange is persisted as a new conversation.
 */

export const BRIEFING_TIMEOUT_MS = 120_000;

/** Removes anything that looks like an API key from an error message. */
export function redactSecrets(message: string): string {
  return message
    .replace(/\b(sk|pk|rk|key|xai|gsk|AIza)[-_A-Za-z0-9]{12,}/g, '[redacted]')
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [redacted]');
}

export class BriefingGenerationError extends Error {}

export interface GenerateBriefingInput {
  settings: BriefingSettings;
  timezone: string;
  locale: string;
  prompt: string;
  title: string;
}

export interface BriefingChatDeps {
  prisma: PrismaClient;
  logger: ToolLogger;
  /** Overridable for tests. */
  selectProviders?: (decision: RoutingDecision, userId: string) => Promise<SelectedProvider[]>;
  /** Overridable for tests (defaults to `@chat/router`'s `route`). */
  route?: typeof route;
}

export async function generateBriefingConversation(
  input: GenerateBriefingInput,
  deps: BriefingChatDeps
): Promise<{ conversationId: string; content: string }> {
  const { settings } = input;
  const userId = settings.userId;
  const userMessage: Message = { role: 'user', content: input.prompt };
  // Tool flags: the briefing may read (web_search…) but never create tasks.
  const preferences: Record<string, unknown> = {
    timezone: input.timezone,
    locale: input.locale,
    tools: { reminders: false, notes: false, google_calendar_create: false, create_file: false },
  };
  const routing: UserPreference | undefined =
    settings.providerId && settings.modelId
      ? { forceProvider: settings.providerId, forceModel: settings.modelId }
      : undefined;
  const decision = (deps.route ?? route)(
    { messages: [userMessage], model: settings.modelId ?? 'gpt-4o' },
    routing
  );
  const select = deps.selectProviders ?? selectAllConfiguredProviders;
  const candidates = (await select(decision, userId)).slice(0, 3);
  if (candidates.length === 0) {
    throw new BriefingGenerationError(
      'No configured provider can run the briefing. Add an API key in Settings → Providers.'
    );
  }

  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), BRIEFING_TIMEOUT_MS);
  let lastError: unknown;
  try {
    for (const selected of candidates) {
      try {
        const toolkit = buildChatTools(
          createToolContext({
            userId,
            mode: 'single',
            abortSignal: abort.signal,
            unattended: true,
            preferences,
            prisma: deps.prisma,
            logger: deps.logger,
          })
        );
        const request: ChatRequest = {
          messages: withSystemContext([userMessage], {
            mode: 'single',
            timezone: input.timezone,
            locale: input.locale,
            toolGuidance: toolkit.guidance,
          }),
          model: selected.model.modelId,
        };
        const started = Date.now();
        const response = await selected.provider.chat(
          request,
          selected.credential.apiKey,
          abort.signal,
          Object.keys(toolkit.tools).length > 0 ? toolkit.tools : undefined
        );
        const content = response.content?.trim();
        if (!content) throw new BriefingGenerationError('The model returned an empty briefing.');
        const latencyMs = response.latencyMs ?? Date.now() - started;

        const conversation = await deps.prisma.conversation.create({
          data: { userId, title: input.title, modelUsed: response.model },
          select: { id: true },
        });
        await deps.prisma.message.create({
          data: {
            conversationId: conversation.id,
            role: 'user',
            content: input.prompt,
            providerId: selected.model.provider,
            modelId: selected.model.modelId,
          },
        });
        await deps.prisma.message.create({
          data: {
            conversationId: conversation.id,
            role: 'assistant',
            content,
            providerId: response.provider,
            modelId: response.model,
            tokensUsed: response.tokensUsed,
            inputTokens: response.inputTokens,
            outputTokens: response.outputTokens,
            latencyMs,
          },
        });
        await recordUsageEvent(
          userId,
          'single',
          {
            provider: response.provider,
            model: response.model,
            inputTokens: response.inputTokens,
            outputTokens: response.outputTokens,
            latencyMs,
          },
          { warn: (o, m) => deps.logger.warn(o, m) }
        );
        return { conversationId: conversation.id, content };
      } catch (err) {
        lastError = err;
        deps.logger.warn(
          {
            userId,
            provider: selected.model.provider,
            model: selected.model.modelId,
            err: redactSecrets(String(err)),
          },
          'briefing: candidate failed'
        );
        if (abort.signal.aborted) break;
      }
    }
  } finally {
    clearTimeout(timer);
  }
  const message = lastError instanceof Error ? lastError.message : String(lastError);
  throw new BriefingGenerationError(redactSecrets(message || 'Briefing generation failed'));
}
