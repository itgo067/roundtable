import { describe, it, expect } from 'vitest';
import { extractFileRefs, hideFileRefs, restoreFileRefs } from './file-refs';

const ID = 'e51fb45a-07cf-45e2-a89b-f4e29cced1db';

describe('file refs', () => {
  it('shows the name only and restores the id on send', () => {
    const { text, refs } = extractFileRefs(
      `Convierte «ensayo.pdf» [archivo ${ID}] en 8 diapositivas.`
    );
    expect(text).toBe('Convierte «ensayo.pdf» en 8 diapositivas.');
    expect(restoreFileRefs(text + ' Breve.', refs)).toBe(
      `Convierte «ensayo.pdf» [archivo ${ID}] en 8 diapositivas. Breve.`
    );
  });
  it('does not restore a ref the user deleted', () => {
    const { refs } = extractFileRefs(`«a.pdf» [archivo ${ID}]`);
    expect(restoreFileRefs('otra cosa', refs)).toBe('otra cosa');
  });
  it('hides ids in the request card', () => {
    expect(hideFileRefs(`Analiza «a.pdf» [archivo ${ID}] ya`)).toBe('Analiza «a.pdf» ya');
  });
});
