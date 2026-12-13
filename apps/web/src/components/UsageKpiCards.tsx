import type { UsageTotals } from '../lib/usage-helpers';
import { useTranslation } from 'react-i18next';
import { formatCost, formatTokens, formatLatency } from '../lib/usage-helpers';

export interface Stat {
  label: string;
  value: string;
  detail?: string;
  testId?: string;
}

/**
 * A quiet row of figures split by hairlines (not a grid of headline cards):
 * label, value in tabular numerals, one line of context.
 */
export function StatRow({ stats, label }: { stats: Stat[]; label?: string }) {
  return (
    <dl className="stat-row" aria-label={label}>
      {stats.map((s) => (
        <div key={s.label} className="stat">
          <dt className="stat__label">{s.label}</dt>
          <dd className="stat__value tnum" data-testid={s.testId}>
            {s.value}
          </dd>
          {s.detail && <dd className="stat__detail">{s.detail}</dd>}
        </div>
      ))}
    </dl>
  );
}

interface UsageKpiCardsProps {
  totals: UsageTotals;
  tokensPerRequest: number;
  hasEstimatedCosts: boolean;
}

/** The four headline figures (cost, tokens, requests, latency). */
export function UsageKpiCards({ totals, tokensPerRequest, hasEstimatedCosts }: UsageKpiCardsProps) {
  const { t } = useTranslation();
  return (
    <StatRow
      label={t('usage.kpi.aria')}
      stats={[
        {
          label: t('usage.kpi.estimatedCost'),
          value: formatCost(totals.totalCostUsd),
          detail: hasEstimatedCosts ? t('usage.kpi.estimatedCostDetail') : undefined,
        },
        {
          label: t('usage.kpi.totalTokens'),
          value: formatTokens(totals.totalTokens),
          detail: t('usage.kpi.tokensInOut', {
            in: formatTokens(totals.inputTokens),
            out: formatTokens(totals.outputTokens),
          }),
        },
        {
          label: t('usage.kpi.requests'),
          value: totals.totalRequests.toLocaleString(),
          detail: t('usage.kpi.tokensPerReq', { count: tokensPerRequest.toLocaleString() }),
        },
        {
          label: t('usage.kpi.avgLatency'),
          value: formatLatency(totals.avgLatencyMs),
          detail:
            totals.avgLatencyMs > 1000 ? t('usage.kpi.latencySlow') : t('usage.kpi.latencyFast'),
        },
      ]}
    />
  );
}
