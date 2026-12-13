/**
 * Dates as the landing's cards write them: «Jue · 09:30» within the week,
 * «12 nov · 09:30» beyond it, «Hoy · 16:00» / «Mañana · 09:00» when near.
 */
export function cardWhen(
  iso: string | undefined,
  lang: string,
  words: { today: string; tomorrow: string },
  now: Date = new Date()
): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const time = new Intl.DateTimeFormat(lang, {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(d);
  const day0 = new Date(now);
  day0.setHours(0, 0, 0, 0);
  const diffDays = Math.floor((d.getTime() - day0.getTime()) / 86_400_000);
  let day: string;
  if (diffDays === 0) day = words.today;
  else if (diffDays === 1) day = words.tomorrow;
  else if (diffDays > 1 && diffDays < 7) {
    const w = new Intl.DateTimeFormat(lang, { weekday: 'short' }).format(d).replace('.', '');
    day = w.charAt(0).toUpperCase() + w.slice(1);
  } else {
    day = new Intl.DateTimeFormat(lang, { day: 'numeric', month: 'short' })
      .format(d)
      .replace('.', '');
  }
  return `${day} · ${time}`;
}
