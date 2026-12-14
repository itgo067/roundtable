import { describe, expect, it } from 'vitest';
import { resolveDefaultExport } from './optional-module';

const isFn = (v: unknown): v is () => void => typeof v === 'function';

describe('resolveDefaultExport', () => {
  const router = () => {};

  it('reads the ESM default export', () => {
    expect(resolveDefaultExport({ default: router }, isFn)).toBe(router);
  });

  it('reads the default export of a CommonJS build wrapped by import()', () => {
    expect(resolveDefaultExport({ default: { default: router } }, isFn)).toBe(router);
  });

  it('returns null when there is no matching export', () => {
    expect(resolveDefaultExport({ default: { other: 1 } }, isFn)).toBeNull();
    expect(resolveDefaultExport(null, isFn)).toBeNull();
  });
});
