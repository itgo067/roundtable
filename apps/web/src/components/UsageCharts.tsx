import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
  ResponsiveContainer,
  PieChart,
  Pie,
  Cell,
  ScatterChart,
  Scatter,
  ZAxis,
} from 'recharts';
import type { CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import type { UsageRow } from '../lib/usage-helpers';
import {
  getProviderColor,
  formatTokens,
  formatLatency,
  formatCost,
  usageModelName,
} from '../lib/usage-helpers';
import { providerDisplayName } from '../lib/modes';

/** Aggregated per-provider datum the bar chart consumes. */
export interface ProviderDatum {
  providerId: string;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  estimatedCostUsd: number;
  requestCount: number;
  fill: string;
}

interface PieDatum {
  name: string;
  value: number;
  fill: string;
}

/**
 * Charts do not animate: in this product only the agent's work moves (see the
 * motion grammar in index.css), and figures should read at once.
 *
 * Shared chart chrome so every recharts surface (Usage and Admin) reads as one
 * system in light and dark: hairline grid, meta-ink axes, a popover tooltip
 * and tabular numerals.
 */
export const chartAxisTick = { fill: 'var(--text-3)', fontSize: 12 };
export const chartGridStroke = 'var(--border)';
export const chartTooltipStyle: CSSProperties = {
  backgroundColor: 'var(--bg-elevated)',
  border: '1px solid var(--border)',
  borderRadius: 10,
  boxShadow: 'var(--shadow-md)',
  padding: '8px 12px',
  fontSize: 12,
  color: 'var(--text-1)',
  fontVariantNumeric: 'tabular-nums',
};
export const chartTooltipLabelStyle: CSSProperties = {
  color: 'var(--text-1)',
  fontWeight: 600,
  marginBottom: 4,
};
export const chartTooltipItemStyle: CSSProperties = { color: 'var(--text-2)', fontSize: 12 };
export const chartLegendStyle: CSSProperties = { fontSize: 12, color: 'var(--text-2)' };

export function ScatterTooltipContent({
  active,
  payload,
}: {
  active?: boolean;
  payload?: ReadonlyArray<{ payload?: UsageRow; name?: string }>;
}) {
  const { t } = useTranslation();
  if (!active || !payload || payload.length === 0) return null;
  const p = payload[0].payload;
  if (!p) return null;
  return (
    <div className="chart-tip">
      <div className="chart-tip__title">
        {usageModelName(p) ?? providerDisplayName(p.providerId, t)}
      </div>
      <div>
        {t('usage.charts.scatterTooltip.latency')} <span>{formatLatency(p.avgLatencyMs)}</span>
      </div>
      <div>
        {t('usage.charts.scatterTooltip.tokens')} <span>{formatTokens(p.totalTokens)}</span>
      </div>
      <div>
        {t('usage.charts.scatterTooltip.requests')} <span>{p.requestCount}</span>
      </div>
    </div>
  );
}

/** A chart in a panel: a plain title, an optional one-line note, the plot. */
export function ChartCard({
  title,
  note,
  children,
  className = '',
}: {
  title: string;
  note?: string;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <figure className={`panel panel--pad chart-card ${className}`}>
      <figcaption className="chart-card__head">
        <span className="section__title">{title}</span>
        {note && <span className="chart-card__note">{note}</span>}
      </figcaption>
      {children}
    </figure>
  );
}

/** Stacked input/output tokens per provider. */
export function TokensByProviderChart({ providerData }: { providerData: ProviderDatum[] }) {
  const { t } = useTranslation();
  return (
    <ChartCard title={t('usage.charts.tokensByProvider')}>
      <ResponsiveContainer width="100%" height={260}>
        {/* Drop the per-provider `fill`: recharts would paint both stacked
            series in the provider colour instead of input vs output. */}
        <BarChart
          data={providerData.map(({ fill: _fill, ...rest }) => rest)}
          barGap={0}
          barCategoryGap="28%"
        >
          <CartesianGrid stroke={chartGridStroke} vertical={false} />
          <XAxis
            dataKey="providerId"
            tick={chartAxisTick}
            axisLine={{ stroke: chartGridStroke }}
            tickLine={false}
          />
          <YAxis
            tick={chartAxisTick}
            axisLine={false}
            tickLine={false}
            tickFormatter={formatTokens}
            width={48}
          />
          <Tooltip
            cursor={{ fill: 'var(--hover)' }}
            contentStyle={chartTooltipStyle}
            itemStyle={chartTooltipItemStyle}
            labelStyle={chartTooltipLabelStyle}
            formatter={(value: unknown, name: unknown) => {
              const num = typeof value === 'number' ? value : 0;
              return [formatTokens(num), String(name ?? '')];
            }}
          />
          <Legend
            iconType="circle"
            iconSize={8}
            wrapperStyle={{ ...chartLegendStyle, paddingTop: 12 }}
          />
          <Bar
            isAnimationActive={false}
            dataKey="inputTokens"
            name={t('usage.charts.input')}
            stackId="a"
            fill="var(--rt-accent)"
            maxBarSize={48}
          />
          <Bar
            isAnimationActive={false}
            dataKey="outputTokens"
            name={t('usage.charts.output')}
            stackId="a"
            fill="var(--rt-ink-3)"
            radius={[4, 4, 0, 0]}
            maxBarSize={48}
          />
        </BarChart>
      </ResponsiveContainer>
    </ChartCard>
  );
}

/** Cost distribution donut by provider. */
export function CostDistributionChart({ pieData }: { pieData: PieDatum[] }) {
  const { t } = useTranslation();
  return (
    <ChartCard title={t('usage.charts.costDistribution')}>
      {pieData.length === 0 ? (
        <p className="chart-card__empty">{t('usage.charts.noCost')}</p>
      ) : (
        <ResponsiveContainer width="100%" height={260}>
          <PieChart>
            <Pie
              isAnimationActive={false}
              data={pieData}
              dataKey="value"
              nameKey="name"
              cx="50%"
              cy="45%"
              innerRadius={58}
              outerRadius={86}
              paddingAngle={2}
              stroke="var(--bg-elevated)"
              strokeWidth={2}
            >
              {pieData.map((entry, index) => (
                <Cell key={`cell-${index}`} fill={entry.fill} />
              ))}
            </Pie>
            <Tooltip
              contentStyle={chartTooltipStyle}
              itemStyle={chartTooltipItemStyle}
              formatter={(value: unknown, name: unknown) => {
                const num = typeof value === 'number' ? value : 0;
                return [formatCost(num), String(name)];
              }}
            />
            <Legend iconType="circle" iconSize={8} wrapperStyle={chartLegendStyle} />
          </PieChart>
        </ResponsiveContainer>
      )}
    </ChartCard>
  );
}

/** Latency vs tokens scatter; point size encodes request volume. */
export function LatencyScatterChart({ rows }: { rows: UsageRow[] }) {
  const { t } = useTranslation();
  return (
    <ChartCard title={t('usage.charts.latencyVsTokens')} note={t('usage.charts.latencyNote')}>
      <ResponsiveContainer width="100%" height={280}>
        <ScatterChart margin={{ top: 8, right: 8, bottom: 16, left: 8 }}>
          <CartesianGrid stroke={chartGridStroke} />
          <XAxis
            type="number"
            dataKey="totalTokens"
            name={t('usage.charts.scatterTokens')}
            tick={chartAxisTick}
            axisLine={{ stroke: chartGridStroke }}
            tickLine={false}
            tickFormatter={formatTokens}
            label={{
              value: t('usage.charts.scatterTokens'),
              position: 'insideBottom',
              offset: -10,
              fill: 'var(--text-3)',
              fontSize: 12,
            }}
          />
          <YAxis
            type="number"
            dataKey="avgLatencyMs"
            name={t('usage.charts.scatterLatency')}
            tick={chartAxisTick}
            axisLine={false}
            tickLine={false}
            tickFormatter={formatLatency}
            width={56}
          />
          <ZAxis type="number" dataKey="requestCount" range={[60, 360]} />
          <Tooltip
            cursor={{ stroke: 'var(--border-strong)' }}
            content={<ScatterTooltipContent />}
          />
          <Legend
            iconType="circle"
            iconSize={8}
            wrapperStyle={{ ...chartLegendStyle, paddingTop: 12 }}
          />
          {Array.from(new Set(rows.map((r) => r.providerId))).map((providerId) => (
            <Scatter
              isAnimationActive={false}
              key={providerId}
              name={providerDisplayName(providerId, t)}
              data={rows.filter((r) => r.providerId === providerId)}
              fill={getProviderColor(providerId)}
              fillOpacity={0.85}
            />
          ))}
        </ScatterChart>
      </ResponsiveContainer>
    </ChartCard>
  );
}
