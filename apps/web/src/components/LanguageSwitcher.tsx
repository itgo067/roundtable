import { useTranslation } from 'react-i18next';
import { SUPPORTED_LANGUAGES, type Language } from '../i18n';

const LABELS: Record<Language, string> = { zh: '中', en: 'EN', es: 'ES' };

/**
 * Compact language toggle. Persists the choice via i18next's localStorage
 * detector, so the selection survives reloads and propagates to every
 * `useTranslation` consumer through the shared i18n instance.
 */
export default function LanguageSwitcher({ className = '' }: { className?: string }) {
  const { i18n, t } = useTranslation();
  const resolved = i18n.resolvedLanguage as Language | undefined;
  const current: Language = resolved && SUPPORTED_LANGUAGES.includes(resolved) ? resolved : 'zh';

  return (
    <div role="group" aria-label={t('common.language')} className={`segmented ${className}`}>
      {SUPPORTED_LANGUAGES.map((lng) => (
        <button
          key={lng}
          type="button"
          onClick={() => void i18n.changeLanguage(lng)}
          aria-pressed={current === lng}
          className="segmented__option"
        >
          {LABELS[lng]}
        </button>
      ))}
    </div>
  );
}
