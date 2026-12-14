import { describe, expect, it, vi } from 'vitest';
import type { PrismaClient } from '@chat/db';
import type { SelectedProvider } from '../../lib/select-provider';
import {
  BriefingGenerationError,
  generateBriefingConversation,
  redactSecrets,
} from './briefing-chat';

const usage = vi.hoisted(() => ({ recordUsageEvent: vi.fn().mockResolvedValue(undefined) }));
vi.mock('../../lib/usage-events', () => usage);

const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };

function fakePrisma() {
  return {
    conversation: { create: vi.fn().mockResolvedValue({ id: 'conv-1' }) },
    message: { create: vi.fn().mockResolvedValue({}) },
  };
}

function candidate(chat: ReturnType<typeof vi.fn>, provider = 'openai'): SelectedProvider {
  return {
    model: { provider, modelId: 'gpt-x' },
    provider: { chat },
    credential: { apiKey: 'sk-test' },
  } as unknown as SelectedProvider;
}

const settings = {
  userId: 'user-a',
  enabled: true,
  time: '08:00',
  timezone: 'UTC',
  providerId: 'openai',
  modelId: 'gpt-x',
  lastSentDay: null,
  lastError: null,
};
const input = {
  settings,
  timezone: 'UTC',
  locale: 'en',
  prompt: 'Brief me',
  title: 'Daily briefing',
};

describe('generateBriefingConversation', () => {
  it("calls the user's pinned model with system context and persists a conversation", async () => {
    const prisma = fakePrisma();
    const chat = vi.fn().mockResolvedValue({
      content: 'Good morning',
      model: 'gpt-x',
      provider: 'openai',
      inputTokens: 10,
      outputTokens: 5,
    });
    const route = vi.fn().mockReturnValue({ primary: {}, fallbacks: [] });
    const res = await generateBriefingConversation(input, {
      prisma: prisma as unknown as PrismaClient,
      logger,
      route,
      selectProviders: vi.fn().mockResolvedValue([candidate(chat)]),
    });

    expect(res).toEqual({ conversationId: 'conv-1', content: 'Good morning' });
    expect(route).toHaveBeenCalledWith(expect.anything(), {
      forceProvider: 'openai',
      forceModel: 'gpt-x',
    });
    const [request, apiKey, , tools] = chat.mock.calls[0]!;
    expect(apiKey).toBe('sk-test');
    expect(request.messages[0].role).toBe('system');
    expect(request.messages.at(-1)).toEqual({ role: 'user', content: 'Brief me' });
    // Write tools are disabled for the briefing.
    expect(Object.keys(tools ?? {})).not.toContain('create_reminder');
    expect(prisma.conversation.create).toHaveBeenCalledWith({
      data: { userId: 'user-a', title: 'Daily briefing', modelUsed: 'gpt-x' },
      select: { id: true },
    });
    expect(prisma.message.create).toHaveBeenCalledTimes(2);
    expect(usage.recordUsageEvent).toHaveBeenCalledWith(
      'user-a',
      'single',
      expect.objectContaining({ provider: 'openai', inputTokens: 10 }),
      expect.anything()
    );
  });

  it('falls back to the next candidate and redacts secrets on total failure', async () => {
    const prisma = fakePrisma();
    const failing = vi.fn().mockRejectedValue(new Error('401 invalid key sk-abcdefghijklmnop1234'));
    const ok = vi.fn().mockResolvedValue({ content: 'Hi', model: 'm2', provider: 'groq' });
    const deps = {
      prisma: prisma as unknown as PrismaClient,
      logger,
      route: vi.fn().mockReturnValue({ primary: {}, fallbacks: [] }),
    };
    const res = await generateBriefingConversation(input, {
      ...deps,
      selectProviders: vi.fn().mockResolvedValue([candidate(failing), candidate(ok, 'groq')]),
    });
    expect(res.content).toBe('Hi');

    await expect(
      generateBriefingConversation(input, {
        ...deps,
        selectProviders: vi.fn().mockResolvedValue([candidate(failing)]),
      })
    ).rejects.toThrow('401 invalid key [redacted]');
  });

  it('fails clearly when the user has no usable provider', async () => {
    await expect(
      generateBriefingConversation(input, {
        prisma: fakePrisma() as unknown as PrismaClient,
        logger,
        route: vi.fn().mockReturnValue({ primary: {}, fallbacks: [] }),
        selectProviders: vi.fn().mockResolvedValue([]),
      })
    ).rejects.toBeInstanceOf(BriefingGenerationError);
  });

  it('redacts bearer tokens and key-like strings', () => {
    expect(redactSecrets('Bearer abc.def and key-1234567890abcdef')).toBe(
      'Bearer [redacted] and [redacted]'
    );
  });

  it('offers only read tools: no calendar creation, reminders, notes or create_file', async () => {
    const saved = {
      enabled: process.env.GOOGLE_INTEGRATION_ENABLED,
      id: process.env.GOOGLE_CLIENT_ID,
      secret: process.env.GOOGLE_CLIENT_SECRET,
    };
    process.env.GOOGLE_INTEGRATION_ENABLED = 'true';
    process.env.GOOGLE_CLIENT_ID = 'cid';
    process.env.GOOGLE_CLIENT_SECRET = 'secret';
    try {
      const prisma = fakePrisma();
      const chat = vi.fn().mockResolvedValue({ content: 'Hi', model: 'gpt-x', provider: 'openai' });
      await generateBriefingConversation(input, {
        prisma: prisma as unknown as PrismaClient,
        logger,
        route: vi.fn().mockReturnValue({ primary: {}, fallbacks: [] }),
        selectProviders: vi.fn().mockResolvedValue([candidate(chat)]),
      });
      const names = Object.keys(chat.mock.calls[0]![3] ?? {});
      expect(names).toContain('list_calendar_events');
      for (const write of [
        'create_calendar_event',
        'create_reminder',
        'cancel_reminder',
        'create_note',
        'delete_note',
        'create_file',
      ]) {
        expect(names).not.toContain(write);
      }
      expect(names.some((n) => n.startsWith('mcp__'))).toBe(false);
    } finally {
      for (const [k, v] of Object.entries({
        GOOGLE_INTEGRATION_ENABLED: saved.enabled,
        GOOGLE_CLIENT_ID: saved.id,
        GOOGLE_CLIENT_SECRET: saved.secret,
      })) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });
});
