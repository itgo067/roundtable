import { describe, expect, it } from 'vitest';
import { inlineText, parseInline, parseMarkdown } from './markdown';

describe('parseInline', () => {
  it('handles bold, italic, code and links', () => {
    expect(parseInline('a **b** *c* `d` [e](https://x.y)')).toEqual([
      { text: 'a ' },
      { text: 'b', bold: true },
      { text: ' ' },
      { text: 'c', italic: true },
      { text: ' ' },
      { text: 'd', code: true },
      { text: ' ' },
      { text: 'e', link: 'https://x.y' },
    ]);
  });

  it('keeps unmatched markers and snake_case literal', () => {
    expect(inlineText(parseInline('2 * 3 = 6'))).toBe('2 * 3 = 6');
    expect(parseInline('my_var_name')).toEqual([{ text: 'my_var_name' }]);
    expect(parseInline('**bold** and a stray **')).toEqual([
      { text: 'bold', bold: true },
      { text: ' and a stray **' },
    ]);
  });

  it('unescapes markdown escapes', () => {
    expect(inlineText(parseInline('1\\. not a list \\*'))).toBe('1. not a list *');
  });
});

describe('parseMarkdown', () => {
  it('parses the block types models write', () => {
    const blocks = parseMarkdown(
      [
        '# Title',
        '',
        'First line',
        'continues here.',
        '',
        '- one',
        '- two',
        '  - nested',
        '',
        '3. three',
        '4. four',
        '',
        '> quoted',
        '',
        '```py',
        'print(1)',
        '```',
        '',
        '---',
        '',
        '| A | B |',
        '|---|:-:|',
        '| 1 | 2 |',
        '| 3 |',
      ].join('\n')
    );
    expect(blocks.map((b) => b.type)).toEqual([
      'heading',
      'paragraph',
      'list',
      'list',
      'quote',
      'code',
      'hr',
      'table',
    ]);
    expect(blocks[1]).toEqual({
      type: 'paragraph',
      inlines: [{ text: 'First line continues here.' }],
    });
    expect(blocks[2]).toMatchObject({
      ordered: false,
      items: [{ level: 0 }, { level: 0 }, { level: 1 }],
    });
    expect(blocks[3]).toMatchObject({ ordered: true, start: 3 });
    expect(blocks[5]).toEqual({ type: 'code', lang: 'py', text: 'print(1)' });
    const table = blocks[7] as Extract<(typeof blocks)[number], { type: 'table' }>;
    expect(table.header.map(inlineText)).toEqual(['A', 'B']);
    expect(table.rows.map((r) => r.map(inlineText))).toEqual([
      ['1', '2'],
      ['3', ''],
    ]);
  });

  it('survives an unterminated code fence and empty input', () => {
    expect(parseMarkdown('```\ncode')).toEqual([{ type: 'code', lang: undefined, text: 'code' }]);
    expect(parseMarkdown('')).toEqual([]);
  });
});
