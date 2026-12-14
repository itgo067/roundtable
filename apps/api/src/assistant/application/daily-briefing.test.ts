import { describe, expect, it, vi } from 'vitest';
import type { BriefingSettings } from '../domain/types';
import {
  briefingSnippet,
  composeBriefingPrompt,
  isBriefingDue,
  runDailyBriefings,
  type BriefingDeps,
} from './daily-briefing';

const TZ = 'America/Guayaquil';
// 08:10 local in Guayaquil.
const NOW = new Date('2026-11-08T13:10:00Z');

function settings(overrides: Partial<BriefingSettings> = {}): BriefingSettings {
  return {
    userId: 'u1',
    enabled: true,
    time: '08:00',
    timezone: TZ,
    providerId: null,
    modelId: null,
    lastSentDay: null,
    lastError: null,
    ...overrides,
  };
}

function deps(rows: BriefingSettings[]): BriefingDeps & Record<string, ReturnType<typeof vi.fn>> {
  return {
    listEnabled: vi.fn().mockResolvedValue(rows),
    claimDay: vi.fn().mockResolvedValue(true),
    loadContext: vi.fn().mockResolvedValue({
      reminders: [{ text: 'Dentist', dueAt: new Date('2026-11-08T20:00:00Z') }],
      overdue: [],
      notes: [{ content: 'Buy milk', createdAt: NOW }],
    }),
    userLanguage: vi.fn().mockResolvedValue('en'),
    generate: vi
      .fn()
      .mockResolvedValue({ conversationId: 'c1', content: '**Good morning!** Today: dentist.' }),
    notify: vi.fn().mockResolvedValue(undefined),
    recordError: vi.fn().mockResolvedValue(undefined),
  };
}

describe('isBriefingDue', () => {
  it('fires inside the window after the local time, once per day', () => {
    expect(isBriefingDue(settings(), NOW)).toEqual({
      due: true,
      dayKey: '2026-11-08',
      timezone: TZ,
    });
    expect(isBriefingDue(settings({ time: '09:00' }), NOW).due).toBe(false);
    expect(isBriefingDue(settings({ time: '04:00' }), NOW, 180).due).toBe(false);
    expect(isBriefingDue(settings({ lastSentDay: '2026-11-08' }), NOW).due).toBe(false);
  });

  it('falls back to UTC for an invalid timezone', () => {
    expect(isBriefingDue(settings({ timezone: 'Nope/Zone', time: '13:00' }), NOW).timezone).toBe(
      'UTC'
    );
  });
});

describe('runDailyBriefings', () => {
  it('generates through the chat pipeline and notifies with a deep link', async () => {
    const d = deps([settings(), settings({ userId: 'u2', time: '10:00' })]);
    const res = await runDailyBriefings({ now: NOW }, d);
    expect(res).toEqual({ scanned: 2, sent: 1, skipped: 1, failed: 0 });
    expect(d.claimDay).toHaveBeenCalledWith('u1', '2026-11-08');
    expect(d.generate).toHaveBeenCalledWith(
      expect.objectContaining({
        timezone: TZ,
        locale: 'en',
        title: 'Daily briefing · 2026-11-08',
        prompt: expect.stringContaining('Dentist'),
      })
    );
    expect(d.notify).toHaveBeenCalledWith({
      userId: 'u1',
      kind: 'briefing',
      title: 'Daily briefing · 2026-11-08',
      body: 'Good morning! Today: dentist.',
      conversationId: 'c1',
      dedupeKey: 'briefing:u1:2026-11-08',
    });
  });

  it('skips when another worker already claimed the day', async () => {
    const d = deps([settings()]);
    d.claimDay.mockResolvedValue(false);
    const res = await runDailyBriefings({ now: NOW }, d);
    expect(res.sent).toBe(0);
    expect(d.generate).not.toHaveBeenCalled();
  });

  it('records the error and sends a system notification when generation fails', async () => {
    const d = deps([settings()]);
    d.userLanguage.mockResolvedValue('es');
    d.generate.mockRejectedValue(new Error('No configured provider'));
    const res = await runDailyBriefings({ now: NOW }, d);
    expect(res.failed).toBe(1);
    expect(d.recordError).toHaveBeenCalledWith('u1', 'No configured provider');
    expect(d.notify).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'system', title: 'No se pudo generar el resumen diario' })
    );
  });
});

describe('briefing text helpers', () => {
  it('composes a localized prompt from the user context only', () => {
    const prompt = composeBriefingPrompt(
      { reminders: [], overdue: [{ text: 'Taxes', dueAt: NOW }], notes: [] },
      { locale: 'es', timezone: TZ, dayKey: '2026-11-08' }
    );
    expect(prompt).toContain('resumen diario');
    expect(prompt).toContain('2026-11-08 08:10 — Taxes');
    expect(prompt).toContain('- ninguno');
  });

  it('covers events, tasks due today, overdue tasks and what stayed pending yesterday', () => {
    const prompt = composeBriefingPrompt(
      {
        reminders: [],
        overdue: [],
        notes: [],
        events: [
          {
            title: 'Proveedor',
            start: new Date('2026-11-08T15:00:00Z'),
            allDay: false,
            location: 'Oficina',
          },
          {
            title: 'Feriado',
            start: new Date('2026-11-08T05:00:00Z'),
            allDay: true,
            location: null,
          },
        ],
        tasksDue: [{ title: 'Enviar factura', list: 'Trabajo' }],
        overdueTasks: [{ title: 'Pagar luz', dueDay: '2026-11-05', list: null }],
        yesterdayPending: [{ title: 'Llamar al banco', list: null }],
      },
      { locale: 'es', timezone: TZ, dayKey: '2026-11-08' }
    );
    expect(prompt).toContain('Agenda de hoy:');
    expect(prompt).toContain('- 10:00 — Proveedor (Oficina)');
    expect(prompt).toContain('- todo el día — Feriado');
    expect(prompt).toContain('Tareas para hoy:');
    expect(prompt).toContain('- Enviar factura [Trabajo]');
    expect(prompt).toContain('Tareas vencidas:');
    expect(prompt).toContain('- Pagar luz (2026-11-05)');
    expect(prompt).toContain('Quedó pendiente de ayer:');
    expect(prompt).toContain('- Llamar al banco');
    const en = composeBriefingPrompt(
      {
        reminders: [],
        overdue: [],
        notes: [],
        events: [],
        tasksDue: [],
        overdueTasks: [],
        yesterdayPending: [],
      },
      { locale: 'en', timezone: TZ, dayKey: '2026-11-08' }
    );
    expect(en).toContain("Today's agenda:");
    expect(en).toContain('- nothing scheduled');
    expect(en).not.toContain('Overdue tasks');
  });

  it('includes birthdays today (with the age when known), ES and EN', () => {
    const base = { reminders: [], overdue: [], notes: [] };
    const es = composeBriefingPrompt(
      {
        ...base,
        birthdays: [
          { name: 'Marta Pérez', turns: 36 },
          { name: 'Ana', turns: null },
        ],
      },
      { locale: 'es', timezone: TZ, dayKey: '2026-11-12' }
    );
    expect(es).toContain('Cumpleaños de hoy:');
    expect(es).toContain('- Marta Pérez (cumple 36)');
    expect(es).toContain('- Ana');
    expect(es).toMatch(/cumpleaños/);
    const en = composeBriefingPrompt(
      { ...base, birthdays: [{ name: 'Marta Pérez', turns: 36 }] },
      { locale: 'en', timezone: TZ, dayKey: '2026-11-12' }
    );
    expect(en).toContain('Birthdays today:');
    expect(en).toContain('- Marta Pérez (turns 36)');
    // No section when nobody has a birthday.
    expect(
      composeBriefingPrompt(base, { locale: 'es', timezone: TZ, dayKey: '2026-11-12' })
    ).not.toContain('Cumpleaños');
  });

  it('flattens and truncates the notification snippet', () => {
    expect(briefingSnippet('# Hi\n\n*there*')).toBe('Hi there');
    expect(briefingSnippet('x'.repeat(300))).toHaveLength(178);
  });
});
