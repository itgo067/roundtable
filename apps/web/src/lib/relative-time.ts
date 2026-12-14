/** «hace 5 min», «hace 2 h», «ayer», «12 nov»: short and relative. */
export function relativeTime(iso: string, lang: string, now: Date = new Date()): string {
  const then = new Date(iso);
  if (Number.isNaN(then.getTime())) return '';
  const diffMin = Math.round((now.getTime() - then.getTime()) / 60000);
  const rtf = new Intl.RelativeTimeFormat(lang, { numeric: 'auto', style: 'short' });
  if (diffMin < 1) return rtf.format(0, 'minute');
  if (diffMin < 60) return rtf.format(-diffMin, 'minute');
  const diffH = Math.round(diffMin / 60);
  if (diffH < 24 && then.getDate() === now.getDate()) return rtf.format(-diffH, 'hour');
  const y = new Date(now);
  y.setDate(y.getDate() - 1);
  if (then.toDateString() === y.toDateString()) return rtf.format(-1, 'day');
  return then.toLocaleDateString(lang, { day: 'numeric', month: 'short' });
}
