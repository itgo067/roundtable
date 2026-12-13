import { describe, it, expect } from 'vitest';
import { buildSystemMessages, composeToolGuidance, type PromptContributor } from './prompt';
import { buildChatSystemMessages, PROMPT_CONTRIBUTORS } from './prompt-contributors';
import { webSearchModule } from './web-search';
import type { ToolGuidance } from './types';

const NOW = new Date('2026-06-12T19:30:00Z');
const webGuidance = webSearchModule.guidance as ToolGuidance;

describe('prompt contributor seam', () => {
  it('registers persona, temporal, tool-guidance and memory in that order', () => {
    expect(PROMPT_CONTRIBUTORS.map((c) => c.id)).toEqual([
      'persona',
      'temporal',
      'tool-guidance',
      'deliverables',
      'native-assistant',
      'plan',
      'mode-suggestion',
      'truthfulness',
      'history-summary',
      'memory',
    ]);
  });

  it('single mode: persona + temporal + tools', () => {
    const msgs = buildChatSystemMessages({
      mode: 'single',
      now: NOW,
      timezone: 'UTC',
      toolGuidance: [webGuidance],
    });
    expect(msgs).toHaveLength(4);
    expect(msgs[0]?.content).toMatch(/Roundtable/);
    expect(msgs[1]?.content).toContain('Zona horaria: UTC');
    expect(msgs[2]?.content).toContain('web_search');
    // Truthful about tool results; reasoning in the user's language.
    expect(msgs[3]?.content).toMatch(/nunca digas que algo está listo/);
    expect(msgs[3]?.content).toMatch(/idioma del usuario/);
  });

  it('council mode skips persona and memory but keeps temporal context and tools', () => {
    const msgs = buildChatSystemMessages({
      mode: 'council',
      now: NOW,
      timezone: 'UTC',
      toolGuidance: [webGuidance],
      memories: [
        {
          id: 'm',
          content: 'secret',
        } as never,
      ],
    });
    expect(msgs).toHaveLength(2);
    expect(msgs[0]?.content).toContain('Zona horaria');
    expect(msgs[1]?.content).toContain('web_search');
    expect(msgs.map((m) => m.content).join('\n')).not.toContain('secret');
  });

  it('skips empty and throwing contributors', () => {
    const contributors: PromptContributor[] = [
      { id: 'a', contribute: () => 'A' },
      { id: 'empty', contribute: () => '  ' },
      {
        id: 'boom',
        contribute: () => {
          throw new Error('x');
        },
      },
      { id: 'b', modes: ['mixin'], contribute: () => 'B' },
    ];
    const ctx = { mode: 'single' as const, now: NOW, toolGuidance: [], memories: [] };
    expect(buildSystemMessages(ctx, contributors).map((m) => m.content)).toEqual(['A']);
    expect(
      buildSystemMessages({ ...ctx, mode: 'mixin' }, contributors).map((m) => m.content)
    ).toEqual(['A', 'B']);
  });

  it('composeToolGuidance returns null with no active tools', () => {
    expect(composeToolGuidance([])).toBeNull();
  });

  it('composeToolGuidance appends each tool rule after the shared rule', () => {
    const text = composeToolGuidance([
      { capability: '- `a`: tool A', rules: ['- rule A'] },
      { capability: '- `b`: tool B' },
    ])!;
    const lines = text.split('\n');
    expect(lines[1]).toBe('- `a`: tool A');
    expect(lines[2]).toBe('- `b`: tool B');
    expect(lines[lines.length - 1]).toBe('- rule A');
  });

  it('mode-suggestion block only appears when suggest_mode is active', () => {
    const base = { mode: 'single' as const, now: NOW, timezone: 'UTC' };
    const without = buildChatSystemMessages(base)
      .map((m) => m.content)
      .join('\n');
    expect(without).not.toContain('suggest_mode');

    const msgs = buildChatSystemMessages({
      ...base,
      plan: { items: [] },
      modeSuggestion: { modes: ['council', 'mixin'] },
    }).map((m) => m.content);
    const planIdx = msgs.findIndex((c) => c.includes('todo_write'));
    const suggestIdx = msgs.findIndex((c) => c.includes('`suggest_mode`'));
    expect(planIdx).toBeGreaterThan(-1);
    expect(suggestIdx).toBe(planIdx + 1);
    expect(msgs[suggestIdx]).toContain('`council`');
    expect(msgs[suggestIdx]).toContain('`mixin`');
    expect(msgs[suggestIdx]).not.toContain('`imagine`');

    const withImagine = buildChatSystemMessages({
      ...base,
      modeSuggestion: { modes: ['council', 'mixin', 'imagine'] },
    })
      .map((m) => m.content)
      .join('\n');
    expect(withImagine).toContain('`imagine`');
  });
});
