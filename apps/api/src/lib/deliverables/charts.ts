import type { ChartSpec } from './spec';
import type { Theme } from './themes';

/**
 * Server-side charts as plain SVG (no dependency, no script). Used inside
 * documents (`![caption](chart:id)`) and as standalone `svg` / `png` files.
 * The palette follows the theme accent, then muted complementary hues that
 * stay distinguishable in grayscale print.
 */

export const CHART_WIDTH = 960;
export const CHART_HEIGHT = 540;

function esc(text: string): string {
  return text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

function palette(theme: Theme): string[] {
  return [
    theme.colors.accent,
    '#c25b34',
    '#1f8a70',
    '#b7791f',
    '#6b4fa3',
    '#3a7ca5',
    '#8c8c8c',
    '#a23b72',
  ];
}

function niceMax(value: number): number {
  if (value <= 0) return 1;
  const exp = Math.pow(10, Math.floor(Math.log10(value)));
  const f = value / exp;
  const nice = f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10;
  return nice * exp;
}

function fmt(n: number): string {
  if (Math.abs(n) >= 1e6) return `${+(n / 1e6).toFixed(1)}M`;
  if (Math.abs(n) >= 1e4) return `${+(n / 1e3).toFixed(1)}k`;
  return `${+n.toFixed(2)}`;
}

export function renderChartSvg(spec: ChartSpec, theme: Theme): string {
  const W = CHART_WIDTH;
  const H = CHART_HEIGHT;
  const colors = palette(theme);
  const font = `${theme.body.css}, ${theme.body.fallback}`;
  const ink = theme.colors.text;
  const muted = theme.colors.muted;
  const parts: string[] = [];
  const top = spec.title ? 64 : 28;
  const legend = spec.series.length > 1 || spec.type === 'pie';
  if (spec.title) {
    parts.push(
      `<text x="${W / 2}" y="38" text-anchor="middle" font-size="24" font-weight="700" fill="${ink}">${esc(spec.title)}</text>`
    );
  }

  if (spec.type === 'pie') {
    const values = (spec.series[0]?.values ?? []).map((v) => Math.max(0, v));
    const total = values.reduce((a, b) => a + b, 0) || 1;
    const cx = W * 0.36;
    const cy = top + (H - top) / 2 - 6;
    const r = Math.min(W * 0.3, (H - top) / 2 - 24);
    let angle = -Math.PI / 2;
    values.forEach((v, i) => {
      const slice = (v / total) * Math.PI * 2;
      const x1 = cx + r * Math.cos(angle);
      const y1 = cy + r * Math.sin(angle);
      const x2 = cx + r * Math.cos(angle + slice);
      const y2 = cy + r * Math.sin(angle + slice);
      const large = slice > Math.PI ? 1 : 0;
      const d =
        values.length === 1
          ? `M ${cx - r} ${cy} a ${r} ${r} 0 1 0 ${2 * r} 0 a ${r} ${r} 0 1 0 ${-2 * r} 0`
          : `M ${cx} ${cy} L ${x1.toFixed(2)} ${y1.toFixed(2)} A ${r} ${r} 0 ${large} 1 ${x2.toFixed(2)} ${y2.toFixed(2)} Z`;
      parts.push(
        `<path d="${d}" fill="${colors[i % colors.length]}" stroke="#ffffff" stroke-width="2"/>`
      );
      angle += slice;
    });
    spec.labels.slice(0, values.length).forEach((label, i) => {
      const y = top + 30 + i * 30;
      const pct = ((values[i]! / total) * 100).toFixed(1);
      parts.push(
        `<rect x="${W * 0.68}" y="${y - 14}" width="18" height="18" rx="3" fill="${colors[i % colors.length]}"/>`,
        `<text x="${W * 0.68 + 28}" y="${y}" font-size="18" fill="${ink}">${esc(label)} (${pct} %)</text>`
      );
    });
  } else {
    const left = 84;
    const right = 28;
    const bottom = legend ? 110 : 80;
    const plotW = W - left - right;
    const plotH = H - top - bottom;
    const all = spec.series.flatMap((s) => s.values);
    const minVal = Math.min(0, ...all);
    const maxVal = niceMax(Math.max(...all, 0));
    const span = maxVal - minVal || 1;
    const y = (v: number) => top + plotH - ((v - minVal) / span) * plotH;
    const ticks = 5;
    for (let t = 0; t <= ticks; t++) {
      const v = minVal + (span * t) / ticks;
      const yy = y(v);
      parts.push(
        `<line x1="${left}" x2="${W - right}" y1="${yy.toFixed(1)}" y2="${yy.toFixed(1)}" stroke="${theme.colors.rule}" stroke-width="1"/>`,
        `<text x="${left - 10}" y="${(yy + 5).toFixed(1)}" text-anchor="end" font-size="15" fill="${muted}">${fmt(v)}</text>`
      );
    }
    const n = spec.labels.length;
    const step = plotW / Math.max(1, n);
    const labelEvery = Math.ceil(n / 14);
    spec.labels.forEach((label, i) => {
      if (i % labelEvery !== 0) return;
      const x = left + step * (i + 0.5);
      parts.push(
        `<text x="${x.toFixed(1)}" y="${top + plotH + 24}" text-anchor="middle" font-size="15" fill="${muted}">${esc(label.length > 16 ? `${label.slice(0, 15)}…` : label)}</text>`
      );
    });
    if (spec.type === 'bar') {
      const groupW = step * 0.72;
      const barW = groupW / spec.series.length;
      spec.series.forEach((s, si) => {
        s.values.slice(0, n).forEach((v, i) => {
          const x = left + step * i + (step - groupW) / 2 + barW * si;
          const y0 = y(Math.max(0, v));
          const h = Math.abs(y(v) - y(0));
          parts.push(
            `<rect x="${x.toFixed(1)}" y="${y0.toFixed(1)}" width="${Math.max(1, barW - 2).toFixed(1)}" height="${h.toFixed(1)}" fill="${colors[si % colors.length]}" rx="2"/>`
          );
        });
      });
    } else {
      spec.series.forEach((s, si) => {
        const pts = s.values.slice(0, n).map((v, i) => [left + step * (i + 0.5), y(v)] as const);
        const color = colors[si % colors.length];
        if (spec.type === 'area' && pts.length > 1) {
          const d = `M ${pts[0]![0]} ${y(0)} ${pts.map(([px, py]) => `L ${px.toFixed(1)} ${py.toFixed(1)}`).join(' ')} L ${pts[pts.length - 1]![0]} ${y(0)} Z`;
          parts.push(`<path d="${d}" fill="${color}" fill-opacity="0.22"/>`);
        }
        if (spec.type !== 'scatter' && pts.length > 1) {
          parts.push(
            `<polyline points="${pts.map(([px, py]) => `${px.toFixed(1)},${py.toFixed(1)}`).join(' ')}" fill="none" stroke="${color}" stroke-width="3" stroke-linejoin="round"/>`
          );
        }
        for (const [px, py] of pts) {
          parts.push(
            `<circle cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="${spec.type === 'scatter' ? 6 : 4}" fill="${color}"/>`
          );
        }
      });
    }
    parts.push(
      `<line x1="${left}" x2="${W - right}" y1="${y(0).toFixed(1)}" y2="${y(0).toFixed(1)}" stroke="${muted}" stroke-width="1.5"/>`
    );
    if (spec.xLabel) {
      parts.push(
        `<text x="${left + plotW / 2}" y="${top + plotH + 52}" text-anchor="middle" font-size="16" fill="${ink}">${esc(spec.xLabel)}</text>`
      );
    }
    if (spec.yLabel) {
      parts.push(
        `<text transform="translate(22 ${top + plotH / 2}) rotate(-90)" text-anchor="middle" font-size="16" fill="${ink}">${esc(spec.yLabel)}</text>`
      );
    }
    if (legend) {
      let lx = left;
      const ly = H - 26;
      spec.series.forEach((s, si) => {
        parts.push(
          `<rect x="${lx}" y="${ly - 13}" width="16" height="16" rx="3" fill="${colors[si % colors.length]}"/>`,
          `<text x="${lx + 24}" y="${ly}" font-size="16" fill="${ink}">${esc(s.name)}</text>`
        );
        lx += 48 + s.name.length * 9;
      });
    }
  }

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="${esc(font)}">`,
    `<rect width="${W}" height="${H}" fill="#ffffff"/>`,
    ...parts,
    '</svg>',
  ].join('\n');
}
