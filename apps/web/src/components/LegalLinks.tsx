import { useTranslation } from 'react-i18next';
import { legalLinks } from '../lib/legal';

/** «Privacidad · Términos», opening the landing's legal pages in a new tab. */
export function LegalLinks({ className }: { className?: string }) {
  const { t, i18n } = useTranslation();
  const links = legalLinks(i18n.resolvedLanguage ?? i18n.language);
  if (!links) return null;
  return (
    <span className={className}>
      <a href={links.privacy} target="_blank" rel="noopener noreferrer">
        {t('legal.privacy')}
      </a>
      <span aria-hidden="true"> · </span>
      <a href={links.terms} target="_blank" rel="noopener noreferrer">
        {t('legal.terms')}
      </a>
    </span>
  );
}
