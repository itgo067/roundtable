import { useTranslation } from 'react-i18next';
import { useUsageData } from '../hooks/useUsageData';
import { useUsageHeatmap } from '../hooks/useUsageHeatmap';
import { UsageLoading, UsageError, UsageEmpty } from '../components/UsageStates';
import { UsageKpiCards } from '../components/UsageKpiCards';
import {
  TokensByProviderChart,
  CostDistributionChart,
  LatencyScatterChart,
} from '../components/UsageCharts';
import { UsageTable } from '../components/UsageTable';
import { UsageInsights } from '../components/UsageInsights';
import { UsageHeatmap } from '../components/UsageHeatmap';

// Re-exported for tests that import it from this module's public surface.
export { ScatterTooltipContent } from '../components/UsageCharts';

/**
 * Usage dashboard. Standalone it is a page (title + lede); embedded in
 * Settings the parent supplies the section title, so it renders only the
 * content, with no outer padding and no h1.
 */
export default function UsagePage({ embedded = false }: { embedded?: boolean } = {}) {
  const { t } = useTranslation();
  const wrap = embedded ? 'usage' : 'page page--wide usage';
  const {
    period,
    setPeriod,
    loading,
    error,
    fetchUsage,
    view,
    providerData,
    pieData,
    tokensPerRequest,
    hasEstimatedCosts,
  } = useUsageData();
  const heatmap = useUsageHeatmap();

  const title = !embedded && <h1 className="page__title">{t('usage.title')}</h1>;

  if (loading) {
    return (
      <div className={wrap}>
        {title && <header className="page__head">{title}</header>}
        <UsageLoading wrap="" />
      </div>
    );
  }
  if (error) {
    return (
      <div className={wrap}>
        {title && <header className="page__head">{title}</header>}
        <UsageError wrap="" error={error} onRetry={() => fetchUsage(period)} />
      </div>
    );
  }

  const periodToggle = (
    <div className="segmented" role="radiogroup" aria-label={t('usage.periodToggle.aria')}>
      {(
        [
          { key: 'all', label: t('usage.periodToggle.total') },
          { key: '30d', label: t('usage.periodToggle.days30') },
        ] as const
      ).map(({ key, label }) => (
        <button
          key={key}
          type="button"
          role="radio"
          aria-checked={period === key}
          onClick={() => setPeriod(key)}
          className="segmented__option"
        >
          {label}
        </button>
      ))}
    </div>
  );

  // Empty state first: a new user sees what this page is for and the next
  // step, never a wall of zero-filled charts. Keep the period toggle when the
  // 30-day window is empty but the all-time history may not be.
  if (!view || view.rows.length === 0) {
    return (
      <div className={wrap}>
        {(title || period !== 'all') && (
          <header className="page__head">
            <div>{title}</div>
            {period !== 'all' && periodToggle}
          </header>
        )}
        <div className="usage__stack">
          <UsageHeatmap data={heatmap.data} loading={false} error={null} />
          <UsageEmpty wrap="" />
        </div>
      </div>
    );
  }

  const summary = t('usage.summary', {
    period: period === 'all' ? t('usage.summaryAll') : t('usage.summary30d'),
    modelsCount: view.rows.length,
    modelsLabel: t(`usage.summaryModel_${view.rows.length === 1 ? 'one' : 'other'}`),
    providersCount: providerData.length,
    providersLabel: t(`usage.summaryProvider_${providerData.length === 1 ? 'one' : 'other'}`),
  });

  return (
    <div className={wrap}>
      <header className="page__head">
        <div>
          {title}
          <p className={title ? 'page__lede' : 'usage__summary'}>{summary}</p>
        </div>
        {periodToggle}
      </header>

      <div className="usage__stack">
        <UsageKpiCards
          totals={view.totals}
          tokensPerRequest={tokensPerRequest}
          hasEstimatedCosts={hasEstimatedCosts}
        />

        <UsageHeatmap data={heatmap.data} loading={heatmap.loading} error={heatmap.error} />

        <div className="usage__grid">
          <TokensByProviderChart providerData={providerData} />
          <CostDistributionChart pieData={pieData} />
        </div>

        <LatencyScatterChart rows={view.rows} />
      </div>

      <UsageTable rows={view.rows} hasEstimatedCosts={hasEstimatedCosts} />

      <UsageInsights insights={view.insights} />
    </div>
  );
}
