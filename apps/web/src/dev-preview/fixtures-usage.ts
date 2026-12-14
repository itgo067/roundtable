/**
 * DEV-ONLY fixtures for the usage screens (see fixtures.ts). Return undefined to
 * let the next responder answer. Scenario 'empty' = a new user with no usage.
 */
// Like the real API, the display name echoes the raw model id: the screen
// must make it human («Claude Sonnet 4.5»), never show «claude-sonnet-4-5».
const ROWS = [
  {
    providerId: 'anthropic',
    modelId: 'claude-sonnet-4-5',
    displayName: 'claude-sonnet-4-5',
    inputTokens: 412_300,
    outputTokens: 168_900,
    totalTokens: 581_200,
    requestCount: 214,
    avgLatencyMs: 2140,
    estimatedCostUsd: 3.77,
    hasBreakdown: true,
  },
  {
    providerId: 'anthropic',
    modelId: 'claude-haiku-4-5',
    displayName: 'claude-haiku-4-5',
    inputTokens: 188_400,
    outputTokens: 61_200,
    totalTokens: 249_600,
    requestCount: 302,
    avgLatencyMs: 720,
    estimatedCostUsd: 0.49,
    hasBreakdown: true,
  },
  {
    providerId: 'openai',
    modelId: 'gpt-4o',
    displayName: 'gpt-4o',
    inputTokens: 236_000,
    outputTokens: 92_400,
    totalTokens: 328_400,
    requestCount: 131,
    avgLatencyMs: 1580,
    estimatedCostUsd: 1.52,
    hasBreakdown: true,
  },
  {
    providerId: 'openai',
    modelId: 'gpt-4o-mini',
    displayName: 'gpt-4o-mini',
    inputTokens: 98_200,
    outputTokens: 40_100,
    totalTokens: 138_300,
    requestCount: 167,
    avgLatencyMs: 640,
    estimatedCostUsd: 0.04,
    hasBreakdown: true,
  },
  {
    providerId: 'council',
    modelId: 'council',
    displayName: 'council',
    inputTokens: 0,
    outputTokens: 0,
    totalTokens: 96_000,
    requestCount: 12,
    avgLatencyMs: 9800,
    estimatedCostUsd: 0.88,
    hasBreakdown: false,
  },
];

function totals(rows: typeof ROWS) {
  const t = rows.reduce(
    (acc, r) => {
      acc.inputTokens += r.inputTokens;
      acc.outputTokens += r.outputTokens;
      acc.totalTokens += r.totalTokens;
      acc.totalRequests += r.requestCount;
      acc.totalCostUsd += r.estimatedCostUsd;
      acc.lat += r.avgLatencyMs * r.requestCount;
      return acc;
    },
    { inputTokens: 0, outputTokens: 0, totalTokens: 0, totalRequests: 0, totalCostUsd: 0, lat: 0 }
  );
  const { lat, ...rest } = t;
  return { ...rest, avgLatencyMs: Math.round(lat / Math.max(1, t.totalRequests)) };
}

function heatmap(empty: boolean) {
  const days: Array<{ date: string; tokens: number }> = [];
  const end = new Date();
  for (let i = 181; i >= 0; i--) {
    const d = new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth(), end.getUTCDate() - i));
    const dow = d.getUTCDay();
    // Deterministic, weekday-heavy pattern that grows over time.
    const seed = (i * 7919) % 97;
    const active = !empty && seed % 3 !== 0 && dow !== 0;
    const tokens = active ? Math.round(((182 - i) / 182) * 9000 + seed * 120) : 0;
    days.push({ date: d.toISOString().slice(0, 10), tokens });
  }
  const totalTokens = days.reduce((s, d) => s + d.tokens, 0);
  return {
    period: '6m',
    days,
    totalTokens,
    peakTokens: Math.max(0, ...days.map((d) => d.tokens)),
    activeDays: days.filter((d) => d.tokens > 0).length,
  };
}

export function respondUsage(path: string, scenario: string): unknown {
  const empty = scenario === 'empty';
  if (path.startsWith('/usage/heatmap')) return heatmap(empty);
  if (path.startsWith('/usage')) {
    const period = new URLSearchParams(path.split('?')[1] ?? '').get('period') ?? 'all';
    const rows = empty ? [] : period === '30d' ? ROWS.slice(0, 3) : ROWS;
    return {
      period,
      rows,
      totals: totals(rows),
      insights: empty
        ? []
        : [
            'Claude Sonnet 4.5 hizo el 45 % de tu trabajo y concentra el 56 % del costo.',
            'GPT-4o mini responde en menos de un segundo: úsalo para tareas cortas.',
          ],
    };
  }
  return undefined;
}
