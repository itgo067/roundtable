import { describe, it, expect } from 'vitest';
import { formatFormAnswer, labelOf, parseFormAnswer } from './ask-form';
import { questionOf } from '../components/tool-cards/QuestionCard';

const items = [
  { id: 'a', label: 'Conferencia', question: '¿Qué conferencia?', options: [], multi: false },
  { id: 'b', question: '¿Cuándo regresas?', options: ['18 nov'], multi: false },
  { id: 'c', label: 'Extras', question: '¿Extras?', options: ['Wifi', 'Desayuno'], multi: true },
];

describe('ask-form', () => {
  it('labels fall back to the question without its punctuation', () => {
    expect(labelOf(items[0]!)).toBe('Conferencia');
    expect(labelOf(items[1]!)).toBe('Cuándo regresas');
  });

  it('formats ONE natural message; blanks read as the skipped word; round-trips', () => {
    const text = formatFormAnswer(
      items,
      {
        a: { picked: [], other: '  Web Summit,   FIL Lisboa ' },
        c: { picked: ['Wifi', 'Desayuno'], other: 'cuna' },
      },
      'sin preferencia'
    );
    expect(text).toBe(
      'Conferencia: Web Summit, FIL Lisboa · Cuándo regresas: sin preferencia · Extras: Wifi, Desayuno, cuna'
    );
    expect(parseFormAnswer(items, text)).toEqual([
      { label: 'Conferencia', answer: 'Web Summit, FIL Lisboa' },
      { label: 'Cuándo regresas', answer: 'sin preferencia' },
      { label: 'Extras', answer: 'Wifi, Desayuno, cuna' },
    ]);
    // An answer that itself contains « · » still parses (the next label anchors it).
    expect(
      parseFormAnswer(items, 'Conferencia: A · B · Cuándo regresas: 18 nov · Extras: Wifi')?.[0]
    ).toEqual({ label: 'Conferencia', answer: 'A · B' });
    expect(parseFormAnswer(items, 'Vuelvo el 18')).toBeNull();
  });

  it('questionOf reads a form only with two or more questions (old results unchanged)', () => {
    const old = questionOf({
      name: 'ask_user',
      result: { status: 'needs_clarification', message: '¿Formato?', options: ['PDF'] },
    });
    expect(old).toEqual({ question: '¿Formato?', options: ['PDF'], multi: false });
    const form = questionOf({
      name: 'ask_user',
      result: {
        status: 'needs_clarification',
        message: 'x · y',
        options: [],
        questions: [{ question: 'x', options: ['1', 2] }, { id: 'y', question: 'y' }, { nope: 1 }],
      },
    });
    expect(form?.questions).toEqual([
      { id: 'q1', question: 'x', options: ['1'], multi: false },
      { id: 'y', question: 'y', options: [], multi: false },
    ]);
  });
});
