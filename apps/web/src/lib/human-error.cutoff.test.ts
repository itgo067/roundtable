import { describe, it, expect } from 'vitest';
import { errorKind } from './human-error';

describe('errorKind', () => {
  it('a cut tool call is not a rate limit, even with «position 429»', () => {
    expect(
      errorKind(
        'AI_InvalidToolInputError: Invalid input for tool create_file: AI_JSONParseError: JSON parsing failed: Text: {"a": "b. Error message: SyntaxError: Unterminated string in JSON at position 429'
      )
    ).toBe('cutOff');
  });
  it('real 429s are still rate limits', () => {
    expect(errorKind('Request failed with status code 429')).toBe('rateLimit');
    expect(errorKind('429 Too Many Requests')).toBe('rateLimit');
    expect(errorKind('rate limit exceeded')).toBe('rateLimit');
  });
});

describe('search errors', () => {
  it('a busy search is not blamed on the model provider', () => {
    expect(
      errorKind('Search engines are busy right now (rate limited). Do not retry this turn.')
    ).toBe('searchBusy');
  });
});
