import '@testing-library/jest-dom/vitest';
import { afterEach } from 'vitest';
import { cleanup } from '@testing-library/react';
// Initialize the shared i18n instance so components using useTranslation render
// real strings (English fallback in jsdom) instead of raw translation keys.
import i18n from '../i18n';

// Node >= 25 ships a native Web Storage global (`localStorage` /
// `sessionStorage`) that is `undefined` unless `--localstorage-file` is set,
// and it shadows the jsdom implementation vitest installs. Re-point both to
// jsdom's Storage so tests behave the same on every Node version.
const jsdomWindow = (globalThis as { jsdom?: { window: Window } }).jsdom?.window;
if (jsdomWindow) {
  for (const key of ['localStorage', 'sessionStorage'] as const) {
    Object.defineProperty(globalThis, key, {
      configurable: true,
      get: () => jsdomWindow[key],
    });
  }
}

// Eagerly await init so every test sees fully-loaded resources. The init in
// `../i18n/index.ts` is fire-and-forget; we bridge to the `initialized` event
// here so test files that run after setup don't race the resources load.
await (async () => {
  if (i18n.isInitialized) return;
  await new Promise<void>((resolve) => {
    if (i18n.isInitialized) {
      resolve();
      return;
    }
    i18n.on('initialized', () => resolve());
  });
})();

// Force English for legacy assertions that check English UI copy; production
// defaults to Chinese unless the user chooses another language.
await i18n.changeLanguage('en');

// Unmount React trees after every test so the DOM doesn't leak between cases.
afterEach(() => {
  cleanup();
});

// React Flow (Imagine's factory graph) measures nodes with ResizeObserver
// and pans with DOMMatrixReadOnly, which jsdom lacks.
if (typeof globalThis.ResizeObserver === 'undefined') {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
}
if (typeof globalThis.DOMMatrixReadOnly === 'undefined') {
  globalThis.DOMMatrixReadOnly = class {
    m22 = 1;
    constructor(transform?: string) {
      const scale = /scale\(([\d.]+)\)/.exec(transform ?? '')?.[1];
      if (scale) this.m22 = Number(scale);
    }
  } as unknown as typeof DOMMatrixReadOnly;
}
