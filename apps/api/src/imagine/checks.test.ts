import { describe, expect, it } from 'vitest';
import {
  allGood,
  filesDigest,
  findingsOf,
  isGood,
  makeCheck,
  readStoredChecks,
  reviewCheck,
  unknownCheck,
  type ImagineCheck,
} from './checks';

const claim = (passed: boolean, id = 'x') => ({ id, title: `T ${id}`, passed, detail: 'd' });

describe('isGood: the single rule', () => {
  it('needs passed, no unknowns, every claim passed and the score at its threshold', () => {
    const good: ImagineCheck = makeCheck('static', [claim(true)]);
    expect(isGood(good)).toBe(true);
    expect(isGood({ ...good, passed: false })).toBe(false);
    expect(isGood({ ...good, unknowns: ['no se pudo observar'] })).toBe(false);
    expect(isGood({ ...good, claims: [claim(true), claim(false, 'y')] })).toBe(false);
    expect(isGood({ ...good, score: 0.4, threshold: 0.5 })).toBe(false);
    expect(isGood({ ...good, score: 0.5, threshold: 0.5 })).toBe(true);
    // A score without a threshold is informational only.
    expect(isGood({ ...good, score: 0.1 })).toBe(true);
  });

  it('an unknown is never a pass; no checks is not «all good»', () => {
    expect(isGood(unknownCheck('runtime', 'No se pudo observar en ejecución'))).toBe(false);
    expect(allGood([])).toBe(false);
    expect(allGood([makeCheck('a', [claim(true)]), makeCheck('b', [])])).toBe(true);
  });

  it('makeCheck derives passed from the claims', () => {
    expect(makeCheck('s', [claim(true), claim(false, 'y')]).passed).toBe(false);
  });
});

describe('Revisa’s typed output', () => {
  it('reads {claims:[…]} and never treats a malformed answer as approval', () => {
    const ok = reviewCheck(
      { claims: [{ id: 'Does What Asked', title: 'Hace lo pedido', passed: true, detail: '' }] },
      'ilegible'
    );
    expect(ok).toMatchObject({ id: 'review', passed: true, unknowns: [] });
    expect(ok.claims[0]!.id).toBe('does-what-asked');
    // The old prose-ish shape, an empty list, garbage: unknowns.
    for (const bad of [{ ok: true }, { claims: [] }, null, 'sí', { claims: [{ id: 'x' }] }])
      expect(reviewCheck(bad, 'ilegible')).toMatchObject({ passed: false, unknowns: ['ilegible'] });
  });

  it('dedupes claim ids and keeps failing details for Construye', () => {
    const c = reviewCheck(
      {
        claims: [
          { id: 'a', title: 'A', passed: false, detail: 'El botón no reserva' },
          { id: 'a', title: 'A otra vez', passed: true },
        ],
      },
      'x'
    );
    expect(c.claims).toHaveLength(1);
    expect(findingsOf(c.claims)).toEqual(['A: El botón no reserva']);
  });
});

describe('filesDigest', () => {
  it('is the same for the same set in any order and changes with any byte', () => {
    const a = [
      { path: 'b.js', content: '2' },
      { path: 'index.html', content: '1' },
    ];
    expect(filesDigest(a)).toBe(filesDigest([...a].reverse()));
    expect(filesDigest(a)).toMatch(/^[0-9a-f]{64}$/);
    expect(filesDigest(a)).not.toBe(filesDigest([{ ...a[0]!, content: '3' }, a[1]!]));
    // Path / content boundaries cannot be confused.
    expect(filesDigest([{ path: 'ab', content: 'c' }])).not.toBe(
      filesDigest([{ path: 'a', content: 'bc' }])
    );
  });
});

describe('readStoredChecks', () => {
  it('round-trips checks and drops malformed entries', () => {
    const checks = [
      makeCheck('static', [{ ...claim(false), must: true }], { score: 0.5, note: 'n' }),
    ];
    expect(readStoredChecks(JSON.parse(JSON.stringify(checks)))).toEqual(checks);
    expect(readStoredChecks([{ id: 1 }, null, 'x'])).toEqual([]);
    expect(readStoredChecks(null)).toEqual([]);
  });
});
