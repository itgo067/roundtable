import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import LanguageDetector from 'i18next-browser-languagedetector';
import zh from './locales/zh.json';
import en from './locales/en.json';
import es from './locales/es.json';

export const SUPPORTED_LANGUAGES = ['zh', 'en', 'es'] as const;
export type Language = (typeof SUPPORTED_LANGUAGES)[number];

/** localStorage key holding the user's explicit language choice. */
export const LANGUAGE_STORAGE_KEY = 'roundtable:lang';

// Initialize the shared i18next instance. An explicit choice in localStorage
// wins; otherwise Roundtable defaults to Chinese. `nonExplicitSupportedLngs`
// maps regional variants (zh-CN, es-AR, en-US) to our base languages.
void i18n
  .use(LanguageDetector)
  .use(initReactI18next)
  .init({
    resources: {
      zh: { translation: zh },
      en: { translation: en },
      es: { translation: es },
    },
    // Chinese ships progressively: untranslated keys fall back to English
    // instead of rendering the raw key path.
    fallbackLng: ['zh', 'en'],
    supportedLngs: SUPPORTED_LANGUAGES,
    nonExplicitSupportedLngs: true,
    // Resources are bundled inline (no async backend), so init is synchronous
    // by default in i18next v23+ and `t` works on the next tick — important
    // for tests and to avoid a flash of translation keys on first paint.
    interpolation: {
      escapeValue: false, // React already escapes against XSS
    },
    react: {
      useSuspense: false,
    },
    detection: {
      order: ['localStorage'],
      lookupLocalStorage: LANGUAGE_STORAGE_KEY,
      caches: ['localStorage'],
    },
  });

export default i18n;
