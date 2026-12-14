import { describe, expect, it } from 'vitest';
import { firstSentence, splitAnswer } from './council-answer';

describe('splitAnswer (the frame shows the decision; the rest is its own card)', () => {
  it('takes the first prose paragraph as the summary and the rest as the body', () => {
    const { summary, body } = splitAnswer(
      '# Plan anual\n\nLanza el plan anual. Pruébalo antes con un grupo pequeño.\n\n## Por qué\n\n| a | b |\n|---|---|'
    );
    expect(summary).toBe('Lanza el plan anual. Pruébalo antes con un grupo pequeño.');
    expect(body).toContain('## Por qué');
    expect(body).not.toContain('Lanza el plan');
  });

  it('a short answer is all summary; the API summary wins when given', () => {
    expect(splitAnswer('Sí, hazlo ya.')).toEqual({ summary: 'Sí, hazlo ya.', body: '' });
    expect(splitAnswer('## Decisión\n\nSí.').body).toBe('');
    expect(splitAnswer('Uno. Dos.', 'La decisión.').summary).toBe('La decisión.');
  });

  it('old memos: three sentences at most, nothing lost from the body', () => {
    const split = splitAnswer('Uno. Dos. Tres. Cuatro.\n\nMás.');
    expect(split.summary).toBe('Uno. Dos. Tres.');
    expect(split.body).toContain('Cuatro.');
  });
});

describe('firstSentence', () => {
  it('one plain sentence of stance, skipping headings and markdown marks', () => {
    expect(firstSentence('## Enfoque\n\n**Anual** con descuento: adelanta caja. Además…')).toBe(
      'Anual con descuento: adelanta caja.'
    );
  });
});
