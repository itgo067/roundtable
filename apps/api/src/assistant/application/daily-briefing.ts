import { dayKey, formatLocal, localParts, parseClock, pickTimezone } from '../domain/time';

const hhmm = (d: Date, tz: string) => formatLocal(d, tz).slice(11);
const withList = (title: string, list: string | null) => (list ? `${title} [${list}]` : title);
import type { BriefingSettings } from '../domain/types';

/**
 * Worker use case: opt-in daily briefing.
 *
 * For every user with `enabled = true`, once per local day, at or after the
 * configured local time (within `windowMinutes`, so a briefing enabled at
 * 20:00 for 08:00 does not fire immediately and a long outage does not send a
 * stale one), the worker:
 *  1. claims the day atomically (`lastSentDay`), so concurrent ticks or
 *     workers never send twice;
 *  2. gathers the user's own context: today's agenda (native events, through
 *     the one recurrence expansion), tasks due today, overdue tasks, what
 *     stayed pending yesterday, pending reminders and recent notes;
 *  3. asks the user's own provider/model, through the normal chat pipeline,
 *     to write the briefing → stored as a new conversation;
 *  4. drops a `briefing` notification that links to that conversation.
 *
 * A generation failure (no provider key, quota…) is recorded on the settings
 * row and surfaced as a `system` notification; it is not retried that day.
 */

export interface BriefingContext {
  reminders: Array<{ text: string; dueAt: Date }>;
  overdue: Array<{ text: string; dueAt: Date }>;
  notes: Array<{ content: string; createdAt: Date }>;
  /** Today's agenda occurrences (native events). */
  events?: Array<{ title: string; start: Date; allDay: boolean; location: string | null }>;
  /** Tasks due today. */
  tasksDue?: Array<{ title: string; list: string | null }>;
  /** Tasks due before yesterday, still pending. */
  overdueTasks?: Array<{ title: string; dueDay: string; list: string | null }>;
  /** Tasks that were due yesterday and stayed pending. */
  yesterdayPending?: Array<{ title: string; list: string | null }>;
  /** Contacts whose birthday is today (age turned when the year is known). */
  birthdays?: Array<{ name: string; turns: number | null }>;
}

export interface BriefingDeps {
  listEnabled(): Promise<BriefingSettings[]>;
  /** Atomically sets lastSentDay = dayKey if it is not already; true when this caller won. */
  claimDay(userId: string, dayKey: string): Promise<boolean>;
  loadContext(userId: string, now: Date): Promise<BriefingContext>;
  userLanguage(userId: string): Promise<string | null>;
  generate(input: {
    settings: BriefingSettings;
    timezone: string;
    locale: string;
    prompt: string;
    title: string;
  }): Promise<{ conversationId: string; content: string }>;
  notify(input: {
    userId: string;
    kind: 'briefing' | 'system';
    title: string;
    body: string;
    conversationId?: string | null;
    dedupeKey: string;
  }): Promise<void>;
  recordError(userId: string, error: string | null): Promise<void>;
}

export interface BriefingRunResult {
  scanned: number;
  sent: number;
  skipped: number;
  failed: number;
}

/** True when `now` is within [time, time + window) in the user's zone. */
export function isBriefingDue(
  settings: Pick<BriefingSettings, 'time' | 'timezone' | 'lastSentDay'>,
  now: Date,
  windowMinutes = 180
): { due: boolean; dayKey: string; timezone: string } {
  const timezone = pickTimezone(settings.timezone);
  const key = dayKey(now, timezone);
  const target = parseClock(settings.time);
  if (target === null || settings.lastSentDay === key) return { due: false, dayKey: key, timezone };
  const p = localParts(now, timezone);
  const minutes = p.hour * 60 + p.minute;
  return { due: minutes >= target && minutes < target + windowMinutes, dayKey: key, timezone };
}

function isEnglish(locale: string): boolean {
  return locale.toLowerCase().startsWith('en');
}

/** The user-visible request the briefing conversation starts with. */
export function composeBriefingPrompt(
  ctx: BriefingContext,
  opts: { locale: string; timezone: string; dayKey: string }
): string {
  const en = isEnglish(opts.locale);
  const fmt = (d: Date) => formatLocal(d, opts.timezone);
  const lines: string[] = [];
  lines.push(
    en
      ? `Write my daily briefing for ${opts.dayKey}. Keep it short (under 200 words), warm and practical: what I have today (agenda, tasks and birthdays), what is overdue or stayed pending, and one suggestion to start the day. Use only the data below; do not invent events.`
      : `Escribe mi resumen diario para el ${opts.dayKey}. Breve (menos de 200 palabras), cálido y práctico: qué tengo hoy (agenda, tareas y cumpleaños), qué está vencido o quedó pendiente y una sugerencia para arrancar el día. Usa solo los datos de abajo; no inventes eventos.`
  );
  lines.push('');
  lines.push(en ? "Today's agenda:" : 'Agenda de hoy:');
  const events = ctx.events ?? [];
  if (events.length === 0) lines.push(en ? '- nothing scheduled' : '- nada agendado');
  for (const e of events) {
    const when = e.allDay ? (en ? 'all day' : 'todo el día') : hhmm(e.start, opts.timezone);
    lines.push(`- ${when} — ${e.title}${e.location ? ` (${e.location})` : ''}`);
  }
  if (ctx.birthdays?.length) {
    lines.push('');
    lines.push(en ? 'Birthdays today:' : 'Cumpleaños de hoy:');
    for (const b of ctx.birthdays)
      lines.push(
        b.turns !== null ? `- ${b.name} (${en ? 'turns' : 'cumple'} ${b.turns})` : `- ${b.name}`
      );
  }
  if (ctx.tasksDue?.length) {
    lines.push('');
    lines.push(en ? 'Tasks due today:' : 'Tareas para hoy:');
    for (const t of ctx.tasksDue) lines.push(`- ${withList(t.title, t.list)}`);
  }
  if (ctx.yesterdayPending?.length) {
    lines.push('');
    lines.push(en ? 'Still pending from yesterday:' : 'Quedó pendiente de ayer:');
    for (const t of ctx.yesterdayPending) lines.push(`- ${withList(t.title, t.list)}`);
  }
  if (ctx.overdueTasks?.length) {
    lines.push('');
    lines.push(en ? 'Overdue tasks:' : 'Tareas vencidas:');
    for (const t of ctx.overdueTasks) lines.push(`- ${withList(t.title, t.list)} (${t.dueDay})`);
  }
  lines.push('');
  lines.push(en ? 'Upcoming reminders (next 24h):' : 'Recordatorios próximos (24 h):');
  if (ctx.reminders.length === 0) lines.push(en ? '- none' : '- ninguno');
  for (const r of ctx.reminders) lines.push(`- ${fmt(r.dueAt)} — ${r.text}`);
  if (ctx.overdue.length > 0) {
    lines.push('');
    lines.push(en ? 'Overdue:' : 'Vencidos:');
    for (const r of ctx.overdue) lines.push(`- ${fmt(r.dueAt)} — ${r.text}`);
  }
  lines.push('');
  lines.push(en ? 'Recent notes:' : 'Notas recientes:');
  if (ctx.notes.length === 0) lines.push(en ? '- none' : '- ninguna');
  for (const n of ctx.notes) lines.push(`- ${n.content.replace(/\s+/g, ' ').slice(0, 200)}`);
  return lines.join('\n');
}

export function briefingTitle(locale: string, key: string): string {
  return isEnglish(locale) ? `Daily briefing · ${key}` : `Resumen diario · ${key}`;
}

/** First ~180 chars of the reply, on one line, for the notification body. */
export function briefingSnippet(content: string): string {
  const flat = content
    .replace(/[#*_`>]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return flat.length > 180 ? `${flat.slice(0, 177)}…` : flat;
}

export async function runDailyBriefings(
  input: { now?: Date; windowMinutes?: number },
  deps: BriefingDeps
): Promise<BriefingRunResult> {
  const now = input.now ?? new Date();
  const all = await deps.listEnabled();
  let sent = 0;
  let skipped = 0;
  let failed = 0;

  for (const settings of all) {
    const check = isBriefingDue(settings, now, input.windowMinutes);
    if (!check.due) {
      skipped += 1;
      continue;
    }
    if (!(await deps.claimDay(settings.userId, check.dayKey))) {
      skipped += 1;
      continue;
    }
    const locale = (await deps.userLanguage(settings.userId)) ?? 'es';
    const title = briefingTitle(locale, check.dayKey);
    try {
      const context = await deps.loadContext(settings.userId, now);
      const prompt = composeBriefingPrompt(context, {
        locale,
        timezone: check.timezone,
        dayKey: check.dayKey,
      });
      const reply = await deps.generate({
        settings,
        timezone: check.timezone,
        locale,
        prompt,
        title,
      });
      await deps.notify({
        userId: settings.userId,
        kind: 'briefing',
        title,
        body: briefingSnippet(reply.content),
        conversationId: reply.conversationId,
        dedupeKey: `briefing:${settings.userId}:${check.dayKey}`,
      });
      await deps.recordError(settings.userId, null);
      sent += 1;
    } catch (err) {
      failed += 1;
      const message = (err instanceof Error ? err.message : String(err)).slice(0, 300);
      await deps.recordError(settings.userId, message);
      await deps
        .notify({
          userId: settings.userId,
          kind: 'system',
          title: isEnglish(locale)
            ? 'Daily briefing could not be generated'
            : 'No se pudo generar el resumen diario',
          body: message,
          dedupeKey: `briefing-error:${settings.userId}:${check.dayKey}`,
        })
        .catch(() => undefined);
    }
  }

  return { scanned: all.length, sent, skipped, failed };
}
