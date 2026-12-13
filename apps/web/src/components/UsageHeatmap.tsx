import { Fragment, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { HeatmapDay, HeatmapResponse } from '../hooks/useUsageHeatmap';

const CELL = 16;
const GAP = 3;
const CELL_MIN = 12;
// Display order in the leftmost label column. We pad the first week so that
// `getUTCDay()` (0 = Sun) maps cleanly: row 0 = Mon, row 6 = Sun.
// 2024-01-01 was a Monday, so +0..+6 days gives Mon..Sun in any locale.
export function localizedWeekdays(lang: string): string[] {
  let fmt: Intl.DateTimeFormat;
  try {
    fmt = new Intl.DateTimeFormat(lang, { weekday: 'short', timeZone: 'UTC' });
  } catch {
    fmt = new Intl.DateTimeFormat('en', { weekday: 'short', timeZone: 'UTC' });
  }
  return Array.from({ length: 7 }, (_, i) =>
    fmt.format(new Date(Date.UTC(2024, 0, 1 + i))).replace(/\.$/, '')
  );
}

interface Props {
  data: HeatmapResponse | null;
  loading?: boolean;
  error?: string | null;
}

/** Intensity step 0..5 for a day; the colours live in styles/usage.css. */
export function levelFor(tokens: number, max: number): number {
  if (tokens <= 0 || max <= 0) return 0;
  const ratio = tokens / max;
  if (ratio < 0.2) return 1;
  if (ratio < 0.4) return 2;
  if (ratio < 0.6) return 3;
  if (ratio < 0.8) return 4;
  return 5;
}

function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(n);
}

interface WeekColumn {
  startDate: string; // Sunday of the week, ISO date
  days: (HeatmapDay | null)[]; // length 7, indexed 0..6 = Sun..Sat
}

function groupByWeek(days: HeatmapDay[]): WeekColumn[] {
  if (days.length === 0) return [];
  const first = new Date(`${days[0].date}T00:00:00.000Z`);
  const firstDow = first.getUTCDay(); // 0 = Sunday
  const padded: (HeatmapDay | null)[] = [...Array(firstDow).fill(null), ...days.map((d) => d)];
  while (padded.length % 7 !== 0) padded.push(null);

  const cols: WeekColumn[] = [];
  for (let i = 0; i < padded.length; i += 7) {
    const slice = padded.slice(i, i + 7);
    const startDate = slice[0]?.date ?? days[Math.max(0, i - firstDow)].date;
    cols.push({ startDate, days: slice });
  }
  return cols;
}

export function UsageHeatmap({ data, loading, error }: Props) {
  const { t, i18n } = useTranslation();
  const [hover, setHover] = useState<{ day: HeatmapDay; x: number; y: number } | null>(null);
  // Weekday / month labels follow the UI language (they were hardcoded to
  // English, so the Spanish dashboard showed "MON", "AUG", ...).
  const lang = i18n.resolvedLanguage || i18n.language || 'en';
  const rowLabels = useMemo(() => localizedWeekdays(lang), [lang]);

  const weeks = useMemo(() => groupByWeek(data?.days ?? []), [data]);
  const max = data?.peakTokens ?? 0;

  if (loading) {
    return (
      <div className="panel panel--pad" role="status" aria-live="polite">
        <p className="heatmap__msg">{t('usage.heatmap.loading')}</p>
      </div>
    );
  }

  if (error) {
    return (
      <div className="notice" data-tone="danger" role="alert">
        <span>{t('usage.heatmap.error', { error })}</span>
      </div>
    );
  }

  // Nothing to show until there is at least one active day: an all-zero grid
  // is noise for a new user (the page's empty state explains what comes next).
  if (!data || !(data.totalTokens > 0) || !(data.activeDays > 0)) return null;

  // Render one month label per visible month boundary. We start the label at
  // the first week of each new month — the previous month label sits exactly
  // under its first column, just like GitHub's contribution graph.
  const seenMonths = new Set<string>();
  const monthLabels: { col: number; label: string }[] = [];
  weeks.forEach((w, idx) => {
    const d = new Date(`${w.startDate}T00:00:00.000Z`);
    const key = `${d.getUTCFullYear()}-${d.getUTCMonth()}`;
    if (seenMonths.has(key)) return;
    seenMonths.add(key);
    monthLabels.push({
      col: idx,
      label: d.toLocaleString(lang, { month: 'short', timeZone: 'UTC' }),
    });
  });

  return (
    <figure className="panel panel--pad heatmap" data-testid="usage-heatmap">
      <figcaption className="chart-card__head">
        <span className="section__title">{t('usage.heatmap.title')}</span>
        <span className="chart-card__note">
          {t('usage.heatmap.periodLabel', { period: data.period })}
        </span>
      </figcaption>

      <div className="heatmap__layout">
        <div className="heatmap__scroll">
          <div
            data-testid="usage-heatmap-grid"
            style={{
              display: 'grid',
              gridTemplateColumns: `32px repeat(${weeks.length}, minmax(${CELL_MIN}px, 1fr))`,
              gridTemplateRows: `auto repeat(7, ${CELL}px)`,
              columnGap: GAP,
              rowGap: GAP,
              color: 'var(--text-3)',
              width: '100%',
            }}
          >
            {/* Row 0: month labels (one per new month, others blank). */}
            <span />
            {weeks.map((_w, idx) => {
              const ml = monthLabels.find((m) => m.col === idx);
              return (
                <span key={`month-${idx}`} className="heatmap__label heatmap__month">
                  {ml?.label ?? ''}
                </span>
              );
            })}

            {/* Rows 1..7: Mon..Sun. The first column is the row label, the rest
                are the actual cells (one per week, ISO Sun=0 .. Sat=6). */}
            {rowLabels.map((rowLabel, displayRow) => {
              // displayRow 0..6 = Mon..Sun. We need to look up the matching
              // index inside each week's `days` (which is Sun=0 .. Sat=6).
              const isoDow = (displayRow + 1) % 7; // 0..6, Mon=1
              return (
                <Fragment key={`row-${rowLabel}`}>
                  <span
                    className="heatmap__label"
                    style={{ alignSelf: 'center', height: CELL, lineHeight: `${CELL}px` }}
                  >
                    {rowLabel}
                  </span>
                  {weeks.map((w) => {
                    const day = w.days[isoDow] ?? null;
                    if (day === null) {
                      return (
                        <div
                          key={`empty-${w.startDate}-${isoDow}`}
                          style={{ width: CELL, height: CELL }}
                        />
                      );
                    }
                    return (
                      <div
                        key={day.date}
                        role="button"
                        tabIndex={0}
                        className="heat-cell"
                        data-level={levelFor(day.tokens, max)}
                        aria-label={`${day.date}: ${formatTokens(day.tokens)} tokens`}
                        onMouseEnter={(e) => {
                          const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
                          // Viewport-relative coords — the tooltip uses
                          // position: fixed so it sticks to the cell on scroll.
                          setHover({
                            day,
                            x: rect.left + rect.width / 2,
                            y: rect.top,
                          });
                        }}
                        onMouseLeave={() => setHover(null)}
                        onFocus={(e) => {
                          const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
                          setHover({
                            day,
                            x: rect.left + rect.width / 2,
                            y: rect.top,
                          });
                        }}
                        onBlur={() => setHover(null)}
                        style={{
                          width: '100%',
                          height: CELL,
                        }}
                        data-testid={`heatmap-day-${day.date}`}
                      />
                    );
                  })}
                </Fragment>
              );
            })}
          </div>

          <div className="heatmap__legend" aria-hidden="true">
            <span>{t('usage.heatmap.less')}</span>
            {[1, 2, 3, 4, 5].map((level) => (
              <span key={level} className="heat-cell" data-level={level} />
            ))}
            <span>{t('usage.heatmap.more')}</span>
          </div>
        </div>

        <dl className="heatmap__stats">
          <Stat
            label={t('usage.heatmap.totalLabel')}
            value={formatTokens(data.totalTokens)}
            testId="heatmap-total"
          />
          <Stat
            label={t('usage.heatmap.peakLabel')}
            value={formatTokens(data.peakTokens)}
            testId="heatmap-peak"
          />
          <Stat
            label={t('usage.heatmap.activeDaysLabel')}
            value={String(data.activeDays)}
            testId="heatmap-active-days"
          />
        </dl>
      </div>

      {hover && (
        <div
          role="tooltip"
          data-testid="usage-heatmap-tooltip"
          className="fixed z-50 pointer-events-none chart-tip"
          style={{
            left: hover.x,
            top: hover.y - 8,
            transform: 'translate(-50%, -100%)',
            whiteSpace: 'nowrap',
          }}
        >
          <div className="chart-tip__title">{hover.day.date}</div>
          <div>
            <span>{formatTokens(hover.day.tokens)}</span> tokens
          </div>
        </div>
      )}
    </figure>
  );
}

function Stat({ label, value, testId }: { label: string; value: string; testId: string }) {
  return (
    <div className="heatmap__stat">
      <dt className="stat__label">{label}</dt>
      <dd className="stat__value tnum" data-testid={testId}>
        {value}
      </dd>
    </div>
  );
}
