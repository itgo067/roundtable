import { describe, it, expect } from 'vitest';
import { computerKind } from './edition';

describe('computerKind follows where computers really run', () => {
  it('desktop is always this device', () => {
    expect(computerKind('desktop')).toBe('local');
  });
  it('a self-host runs computers on its own server («Tu computadora»)', () => {
    expect(computerKind('self_host')).toBe('self');
  });
});
