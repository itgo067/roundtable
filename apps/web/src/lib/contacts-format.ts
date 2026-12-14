/**
 * Small formatters for contacts (Pendientes → Contactos, the «Contacto» card).
 */

/** `1990-11-12` / `--11-12` → «12 nov» (with the year when known: «12 nov 1990»). */
export function birthdayLabel(
  birthday: string | null | undefined,
  lang: string,
  withYear = false
): string | null {
  if (!birthday) return null;
  const m = /^(?:(\d{4})|-)-(\d{2})-(\d{2})$/.exec(birthday);
  if (!m) return null;
  const [, year, month, day] = m;
  try {
    const date = new Date(Date.UTC(2000, Number(month) - 1, Number(day), 12));
    const short = new Intl.DateTimeFormat(lang, {
      day: 'numeric',
      month: 'short',
      timeZone: 'UTC',
    }).format(date);
    return withYear && year ? `${short} ${year}` : short;
  } catch {
    return birthday;
  }
}

/** A phone number as a `tel:` link target (digits and a leading +). */
export function telHref(phone: string): string {
  const trimmed = phone.trim();
  return `tel:${trimmed.startsWith('+') ? '+' : ''}${trimmed.replace(/[^\d]/g, '')}`;
}

/** Initials for the avatar dot: «Marta Pérez» → «MP». */
export function contactInitials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  const first = words[0]?.[0] ?? '';
  const last = words.length > 1 ? (words[words.length - 1]?.[0] ?? '') : '';
  return `${first}${last}`.toLocaleUpperCase();
}
