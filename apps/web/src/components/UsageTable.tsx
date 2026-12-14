import { providerDisplayName } from '../lib/modes';
import type { UsageRow } from '../lib/usage-helpers';
import { useTranslation } from 'react-i18next';
import { formatCost, formatLatency, usageModelName } from '../lib/usage-helpers';
import { modelVoiceColor } from './brand/voices';

interface UsageTableProps {
  rows: UsageRow[];
  hasEstimatedCosts: boolean;
}

/** Per-model detail table with input/output/total tokens, requests, cost, latency. */
export function UsageTable({ rows, hasEstimatedCosts }: UsageTableProps) {
  const { t } = useTranslation();
  const headers = [
    { key: 'provider', label: t('usage.table.headers.provider'), numeric: false },
    { key: 'model', label: t('usage.table.headers.model'), numeric: false },
    { key: 'input', label: t('usage.table.headers.input'), numeric: true },
    { key: 'output', label: t('usage.table.headers.output'), numeric: true },
    { key: 'total', label: t('usage.table.headers.total'), numeric: true },
    { key: 'reqs', label: t('usage.table.headers.reqs'), numeric: true },
    { key: 'cost', label: t('usage.table.headers.cost'), numeric: true },
    { key: 'latency', label: t('usage.table.headers.latency'), numeric: true },
  ] as const;
  return (
    <section className="section" aria-labelledby="usage-table-title">
      <div className="section__head">
        <div className="flex flex-wrap items-center gap-2">
          <h2 id="usage-table-title" className="section__title">
            {t('usage.table.title')}
          </h2>
          {hasEstimatedCosts && (
            <span className="chip" title={t('usage.table.estimatedTooltip')}>
              {t('usage.table.estimatedBadge')}
            </span>
          )}
        </div>
        <span className="section__desc tnum" style={{ marginTop: 0 }}>
          {t(`usage.table.modelCount_${rows.length === 1 ? 'one' : 'other'}`, {
            count: rows.length,
          })}
        </span>
      </div>
      <div className="panel data-table-wrap">
        <table className="data-table">
          <caption className="sr-only">{t('usage.table.title')}</caption>
          <thead>
            <tr>
              {headers.map(({ key, label, numeric }) => (
                <th key={key} scope="col" data-numeric={numeric || undefined}>
                  {label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={`${row.providerId}-${row.modelId}`}>
                <td>
                  <span className="data-table__strong">
                    {providerDisplayName(row.providerId, t)}
                  </span>
                </td>
                <td>
                  {(() => {
                    const name = usageModelName(row);
                    return name ? (
                      <span className="flex items-center gap-2">
                        <span
                          aria-hidden="true"
                          className="series-dot"
                          style={{
                            backgroundColor: modelVoiceColor(row.modelId, row.providerId),
                          }}
                        />
                        <span title={row.modelId}>{name}</span>
                      </span>
                    ) : (
                      <span className="data-table__muted">{t('usage.table.severalModels')}</span>
                    );
                  })()}
                </td>
                <td data-numeric>{row.inputTokens.toLocaleString()}</td>
                <td data-numeric>{row.outputTokens.toLocaleString()}</td>
                <td data-numeric className="data-table__strong">
                  {row.totalTokens.toLocaleString()}
                </td>
                <td data-numeric>{row.requestCount}</td>
                <td data-numeric className="data-table__strong">
                  {formatCost(row.estimatedCostUsd)}
                  {!row.hasBreakdown && row.estimatedCostUsd > 0 && (
                    <span
                      className="data-table__est"
                      title={t('usage.table.estimatedCellTooltip')}
                      aria-label={t('usage.table.estimatedCellTooltip')}
                    >
                      ≈
                    </span>
                  )}
                </td>
                <td data-numeric>{formatLatency(row.avgLatencyMs)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
