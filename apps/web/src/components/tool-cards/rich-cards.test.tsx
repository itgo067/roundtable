import { describe, it, expect } from 'vitest';
import { questionOf } from './QuestionCard';
import { asTable } from './PythonRunCard';
import { cardWhen } from './card-format';
import { errorKind } from '../../lib/human-error';
import { cleanModelName } from '../../lib/model-labels';

describe('ask_user question card', () => {
  const call = {
    name: 'ask_user',
    result: {
      status: 'needs_clarification',
      message: 'When and for how long?',
      options: ['Tue 10:00', 'Thu 15:00'],
      multi: false,
    },
  };

  it('reads ask_user and needs_clarification results', () => {
    expect(questionOf(call)).toEqual({
      question: 'When and for how long?',
      options: ['Tue 10:00', 'Thu 15:00'],
      multi: false,
    });
    expect(
      questionOf({
        name: 'create_reminder',
        result: { status: 'needs_clarification', message: 'When?' },
      })
    ).toEqual({ question: 'When?', options: [], multi: false });
    expect(questionOf({ name: 'web_search', result: { results: [] } })).toBeNull();
  });
});

describe('card helpers', () => {
  it('turns tabular sandbox output into a table', () => {
    expect(asTable('Month  Sales\nJul  8420\nAug  9105')).toEqual({
      head: ['Month', 'Sales'],
      rows: [
        ['Jul', '8420'],
        ['Aug', '9105'],
      ],
    });
    expect(asTable('hello world')).toBeNull();
  });

  it('writes dates like the landing cards', () => {
    const now = new Date('2026-11-09T08:00:00');
    const words = { today: 'Today', tomorrow: 'Tomorrow' };
    expect(cardWhen('2026-11-09T16:00:00', 'en', words, now)).toBe('Today · 16:00');
    expect(cardWhen('2026-11-10T09:30:00', 'en', words, now)).toBe('Tomorrow · 09:30');
    expect(cardWhen('2026-11-12T09:30:00', 'es', words, now)).toBe('Jue · 09:30');
  });

  it('humanizes tool errors', () => {
    expect(errorKind('Execution timed out after 30s')).toBe('timeout');
    expect(errorKind('429 Too Many Requests')).toBe('rateLimit');
    expect(errorKind('Stopped after 2 failed attempts (last error: x)')).toBe('gaveUp');
    expect(errorKind('weird')).toBe('generic');
  });

  it('strips build suffixes from model names', () => {
    expect(cleanModelName('GPT-5.6 Luna 1017')).toBe('GPT-5.6 Luna');
    expect(cleanModelName('Claude Sonnet 4 20250514')).toBe('Claude Sonnet 4');
    expect(cleanModelName('Gemini 2.5 Pro')).toBe('Gemini 2.5 Pro');
  });
});

describe('assistant tool lines (Spanish agreement)', () => {
  it('«notas» are «encontradas», «recordatorios» are «encontrados»', async () => {
    const { default: i18n } = await import('../../i18n');
    const es = i18n.getFixedT('es');
    expect(es('assistantTools.foundNotes', { count: 1 })).toBe('1 encontrada');
    expect(es('assistantTools.foundNotes', { count: 3 })).toBe('3 encontradas');
    expect(es('assistantTools.foundReminders', { count: 1 })).toBe('1 encontrado');
    expect(es('assistantTools.foundReminders', { count: 2 })).toBe('2 encontrados');
    expect(es('assistantTools.notFoundNote')).toBe('No encontrada');
  });
});
