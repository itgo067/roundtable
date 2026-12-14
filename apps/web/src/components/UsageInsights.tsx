import { useTranslation } from 'react-i18next';
import { Icon } from './ui/Icon';

/** Short observations about the user's usage (empty list → renders nothing). */
export function UsageInsights({ insights }: { insights: string[] }) {
  const { t } = useTranslation();
  if (insights.length === 0) return null;
  return (
    <section className="section" aria-labelledby="usage-insights-title">
      <div className="section__head">
        <h2 id="usage-insights-title" className="section__title">
          {t('usage.insights.title')}
        </h2>
      </div>
      <ul className="panel rows">
        {insights.map((insight, index) => (
          <li key={index} className="row usage-insight">
            <span className="usage-insight__mark" aria-hidden="true">
              <Icon name="sparkle" size={16} />
            </span>
            <p className="row__main usage-insight__text">{insight}</p>
          </li>
        ))}
      </ul>
    </section>
  );
}
