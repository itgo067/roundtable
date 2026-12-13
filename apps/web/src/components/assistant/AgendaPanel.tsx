import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  assistantApi,
  type AgendaDay,
  type AgendaEventItem,
  type AgendaRange,
  type EventUpdateInput,
  type NewEventInput,
} from '../../lib/assistant-api';
import {
  addDays,
  dayLabel,
  localDayKey,
  monthGrid,
  monthLabel,
  repeatLabel,
  shiftMonth,
  timeOf,
  weekDays,
  weekStart,
} from '../../lib/agenda-format';
import { Icon } from '../ui/Icon';
import { ListSkeleton, LoadError, TaskRow } from './shared';

/**
 * «Agenda»: the user's own calendar, week and month. Items come from
 * `GET /assistant/agenda` (occurrences already expanded in the user's zone).
 * A new event can be added here; an event's options edit or move it (one
 * occurrence or the whole series), cancel one occurrence or the whole series
 * (the series asks to confirm first). The month grid moves with the arrow
 * keys (WAI-ARIA grid).
 */

type View = 'week' | 'month';
const WEEKDAY_KEYS = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'] as const;
const DURATIONS = [15, 30, 45, 60, 90, 120, 180];

/** Minutes between two local `YYYY-MM-DD HH:mm` strings (null when unknown). */
export function minutesBetween(start: string, end: string | null): number | null {
  if (!end || start.length < 16 || end.length < 16) return null;
  const at = (s: string) => Date.parse(`${s.slice(0, 10)}T${s.slice(11, 16)}:00Z`);
  const m = Math.round((at(end) - at(start)) / 60_000);
  return m > 0 ? m : null;
}

/** The body of `PATCH /assistant/events/:id` for what changed in the form. */
export function eventPatch(
  event: AgendaEventItem,
  form: { title: string; date: string; time: string; duration: number; scope: 'one' | 'series' },
  allowConflict = false
): EventUpdateInput {
  const body: EventUpdateInput = { scope: event.recurring ? form.scope : 'one' };
  if (event.recurring && form.scope === 'one') body.occurrence = event.occurrenceStart;
  if (form.title.trim() !== event.title) body.title = form.title.trim();
  // A whole series keeps its day and time here (asked in chat instead).
  const canMove = !event.recurring || form.scope === 'one';
  const start = event.allDay ? form.date : `${form.date}T${form.time}`;
  const was = event.allDay ? event.day : `${event.startLocal.slice(0, 10)}T${timeOf(event.startLocal)}`;
  if (canMove && start !== was) body.start = start;
  const before = minutesBetween(event.startLocal, event.endLocal);
  if (!event.allDay && form.duration !== before) body.durationMinutes = form.duration;
  if (allowConflict) body.allowConflict = true;
  return body;
}

function EventItem({
  event,
  onChanged,
  onEdit,
}: {
  event: AgendaEventItem;
  onChanged: () => void;
  onEdit: (event: AgendaEventItem) => void;
}) {
  const { t, i18n } = useTranslation();
  const ids = useId();
  const [open, setOpen] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const keepRef = useRef<HTMLButtonElement>(null);
  const repeat = repeatLabel(event.repeat, t as never, i18n.language);
  const time = event.allDay ? t('agenda.allDay') : timeOf(event.startLocal);
  useEffect(() => {
    if (confirm) keepRef.current?.focus();
  }, [confirm]);
  const cancel = async (scope: 'one' | 'series') => {
    setFailed(false);
    setBusy(true);
    try {
      await assistantApi.cancelEvent(event.id, {
        scope,
        ...(scope === 'one' && event.recurring ? { occurrence: event.occurrenceStart } : {}),
      });
      onChanged();
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };
  const close = () => {
    setOpen(false);
    setConfirm(false);
    toggleRef.current?.focus();
  };
  return (
    <li
      className="ag-item"
      data-kind="event"
      data-open={open || undefined}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && open) {
          e.stopPropagation();
          close();
        }
      }}
    >
      <button
        ref={toggleRef}
        type="button"
        className="ag-item__main"
        aria-expanded={open}
        aria-controls={`${ids}-act`}
        aria-label={t('agenda.event.actions', { title: `${event.title}, ${time}` })}
        onClick={() => {
          setOpen(!open);
          setConfirm(false);
        }}
      >
        <span className="ag-item__time tnum">{time}</span>
        <span className="ag-item__title">{event.title}</span>
        {(event.location || repeat) && (
          <span className="ag-item__meta">
            {[event.location, repeat].filter(Boolean).join(' · ')}
          </span>
        )}
      </button>
      {open && (
        <div id={`${ids}-act`} className="ag-item__actions">
          {confirm ? (
            <div role="alertdialog" aria-labelledby={`${ids}-q`} className="ag-confirm">
              <p id={`${ids}-q`}>{t('agenda.event.confirmSeries', { title: event.title })}</p>
              <div className="ag-confirm__row">
                <button
                  ref={keepRef}
                  type="button"
                  className="btn-ghost btn-sm"
                  onClick={() => setConfirm(false)}
                >
                  {t('agenda.keep')}
                </button>
                <button
                  type="button"
                  className="btn-danger btn-sm"
                  disabled={busy}
                  onClick={() => void cancel('series')}
                >
                  {t('agenda.event.confirmYes')}
                </button>
              </div>
            </div>
          ) : (
            <>
              <button
                type="button"
                className="btn-secondary btn-sm"
                data-edit=""
                aria-label={t('agenda.event.editAria', { title: event.title })}
                onClick={() => onEdit(event)}
              >
                <Icon name="pencil" size={14} />
                {t('agenda.event.edit')}
              </button>
              {event.recurring ? (
                <>
                  <button
                    type="button"
                    className="btn-ghost btn-sm"
                    disabled={busy}
                    onClick={() => void cancel('one')}
                  >
                    {t('agenda.event.cancelOne')}
                  </button>
                  <button
                    type="button"
                    className="btn-ghost btn-sm"
                    onClick={() => setConfirm(true)}
                  >
                    {t('agenda.event.cancelSeries')}
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  className="btn-ghost btn-sm"
                  disabled={busy}
                  onClick={() => void cancel('one')}
                >
                  {t('agenda.event.cancelEvent')}
                </button>
              )}
            </>
          )}
          {failed && (
            <p role="alert" className="field__error">
              {t('agenda.event.cancelFailed')}
            </p>
          )}
        </div>
      )}
    </li>
  );
}

/** Everything of one day: events (with options), reminders, tasks due. */
function DayItems({
  day,
  onChanged,
  onEdit,
}: {
  day: AgendaDay | undefined;
  onChanged: () => void;
  onEdit: (event: AgendaEventItem) => void;
}) {
  const { t } = useTranslation();
  const birthdays = day?.birthdays ?? [];
  if (!day || day.events.length + day.reminders.length + day.tasks.length + birthdays.length === 0)
    return <p className="ag-day__empty">{t('agenda.view.dayEmpty')}</p>;
  return (
    <>
      <ul className="ag-items">
        {birthdays.map((b) => (
          <li key={`b:${b.contactId}`} className="ag-item" data-kind="birthday">
            <span className="ag-item__main ag-item__main--static">
              <span className="ag-item__title">
                <Icon name="gift" size={12} />
                <span className="sr-only">{t('agenda.kind.birthday')}: </span>
                <span className="ag-item__name">{b.name}</span>
              </span>
              {b.turns !== null && (
                <span className="ag-item__meta tnum">{t('agenda.birthdayTurns', { count: b.turns })}</span>
              )}
            </span>
          </li>
        ))}
        {day.events.map((e) => (
          <EventItem
            key={`${e.id}:${e.occurrenceStart}`}
            event={e}
            onChanged={onChanged}
            onEdit={onEdit}
          />
        ))}
        {day.reminders.map((r) => (
          <li key={`${r.id}:${r.dueAt}`} className="ag-item" data-kind="reminder">
            <span className="ag-item__main ag-item__main--static">
              <span className="ag-item__time tnum">{timeOf(r.dueAtLocal)}</span>
              <span className="ag-item__title">
                <Icon name="bell" size={12} />
                <span className="sr-only">{t('agenda.kind.reminder')}: </span>
                {r.text}
              </span>
            </span>
          </li>
        ))}
      </ul>
      {day.tasks.length > 0 && (
        <ul className="chk-list ag-day__tasks">
          {day.tasks.map((task) => (
            <TaskRow key={task.id} task={task} compact />
          ))}
        </ul>
      )}
    </>
  );
}

/** «Nuevo evento», or «Editar evento» when `event` is given (move = change its day or time). */
function EventForm({
  day,
  event,
  onSaved,
  onClose,
}: {
  day: string;
  event?: AgendaEventItem | null;
  onSaved: (kind: 'created' | 'updated') => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const ids = useId();
  const titleRef = useRef<HTMLInputElement>(null);
  const editing = Boolean(event);
  const startDuration = event ? (minutesBetween(event.startLocal, event.endLocal) ?? 60) : 60;
  const [title, setTitle] = useState(event?.title ?? '');
  const [date, setDate] = useState(event ? event.startLocal.slice(0, 10) || event.day : day);
  const [time, setTime] = useState(event && !event.allDay ? timeOf(event.startLocal) : '09:00');
  const [duration, setDuration] = useState(startDuration);
  const [allDay, setAllDay] = useState(event?.allDay ?? false);
  const [repeat, setRepeat] = useState<'' | 'daily' | 'weekly' | 'monthly' | 'yearly'>('');
  const [scope, setScope] = useState<'one' | 'series'>('one');
  const [state, setState] = useState<'idle' | 'saving' | 'conflict' | 'past' | 'failed'>('idle');
  const lockTime = Boolean(event?.recurring && scope === 'series');
  const durations = DURATIONS.includes(startDuration)
    ? DURATIONS
    : [...DURATIONS, startDuration].sort((a, b) => a - b);

  useEffect(() => {
    titleRef.current?.focus();
  }, []);

  const save = async (allowConflict = false) => {
    if (!title.trim() || !date) return;
    setState('saving');
    try {
      if (event) {
        await assistantApi.updateEvent(
          event.id,
          eventPatch(event, { title, date, time, duration, scope }, allowConflict)
        );
        onSaved('updated');
      } else {
        const weekday = WEEKDAY_KEYS[(new Date(`${date}T12:00:00Z`).getUTCDay() + 6) % 7]!;
        const body: NewEventInput = {
          title: title.trim(),
          start: allDay ? date : `${date}T${time}`,
          allDay,
          ...(allDay ? {} : { durationMinutes: duration }),
          ...(repeat
            ? { repeat: { freq: repeat, ...(repeat === 'weekly' ? { byDay: [weekday] } : {}) } }
            : {}),
          allowConflict,
        };
        await assistantApi.createEvent(body);
        onSaved('created');
      }
    } catch (err) {
      const status = (err as { status?: number }).status;
      const message = String((err as { message?: unknown }).message ?? '');
      setState(
        status === 409 ? 'conflict' : status === 422 && /past/i.test(message) ? 'past' : 'failed'
      );
    }
  };

  return (
    <form
      className="panel panel--pad ag-form"
      aria-labelledby={`${ids}-h`}
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          onClose();
        }
      }}
    >
      <h3 id={`${ids}-h`} className="section__title">
        {editing ? t('agenda.event.editTitle') : t('agenda.event.new')}
      </h3>
      {event?.recurring && (
        <fieldset className="ag-form__scope">
          <legend className="field__label">{t('agenda.event.scope')}</legend>
          <div role="radiogroup" className="segmented">
            {(['one', 'series'] as const).map((s) => (
              <label key={s} className="segmented__option" data-checked={scope === s || undefined}>
                <input
                  type="radio"
                  name={`${ids}-scope`}
                  className="sr-only"
                  checked={scope === s}
                  onChange={() => setScope(s)}
                />
                {s === 'one' ? t('agenda.event.scopeOne') : t('agenda.event.scopeSeries')}
              </label>
            ))}
          </div>
        </fieldset>
      )}
      <div className="ag-form__grid">
        <div className="field ag-form__wide">
          <label htmlFor={`${ids}-t`} className="field__label">
            {t('agenda.event.title')}
          </label>
          <input
            ref={titleRef}
            id={`${ids}-t`}
            className="input"
            value={title}
            maxLength={300}
            placeholder={t('agenda.event.titlePlaceholder')}
            onChange={(e) => setTitle(e.target.value)}
            required
          />
        </div>
        <div className="field">
          <label htmlFor={`${ids}-d`} className="field__label">
            {t('agenda.event.date')}
          </label>
          <input
            id={`${ids}-d`}
            type="date"
            className="input tnum"
            value={date}
            disabled={lockTime}
            onChange={(e) => setDate(e.target.value)}
            required
          />
        </div>
        {!allDay && (
          <>
            <div className="field">
              <label htmlFor={`${ids}-h2`} className="field__label">
                {t('agenda.event.time')}
              </label>
              <input
                id={`${ids}-h2`}
                type="time"
                className="input tnum"
                value={time}
                disabled={lockTime}
                onChange={(e) => setTime(e.target.value)}
                required
              />
            </div>
            <div className="field">
              <label htmlFor={`${ids}-du`} className="field__label">
                {t('agenda.event.duration')}
              </label>
              <select
                id={`${ids}-du`}
                className="select"
                value={duration}
                onChange={(e) => setDuration(Number(e.target.value))}
              >
                {durations.map((m) => (
                  <option key={m} value={m}>
                    {m < 60 || m % 60
                      ? t('agenda.event.minutes', { count: m })
                      : t('agenda.event.hours', { count: m / 60 })}
                  </option>
                ))}
              </select>
            </div>
          </>
        )}
        {!editing && (
          <>
            <div className="field">
              <label htmlFor={`${ids}-r`} className="field__label">
                {t('agenda.event.repeat')}
              </label>
              <select
                id={`${ids}-r`}
                className="select"
                value={repeat}
                onChange={(e) => setRepeat(e.target.value as typeof repeat)}
              >
                <option value="">{t('agenda.repeat.none')}</option>
                <option value="daily">{t('agenda.repeat.daily')}</option>
                <option value="weekly">{t('agenda.repeat.weekly')}</option>
                <option value="monthly">{t('agenda.repeat.monthly')}</option>
                <option value="yearly">{t('agenda.repeat.yearly')}</option>
              </select>
            </div>
            <label className="ag-form__check">
              <input
                type="checkbox"
                checked={allDay}
                onChange={(e) => setAllDay(e.target.checked)}
              />
              {t('agenda.event.allDay')}
            </label>
          </>
        )}
      </div>
      {lockTime && <p className="field__hint">{t('agenda.event.seriesTimeHint')}</p>}
      {state === 'conflict' && (
        <div role="alert" className="notice" data-tone="warning">
          <span>{t('agenda.event.conflict')}</span>
          <button type="button" className="link-btn" onClick={() => void save(true)}>
            {t('agenda.event.keepBoth')}
          </button>
        </div>
      )}
      {(state === 'failed' || state === 'past') && (
        <p role="alert" className="field__error">
          {state === 'past' ? t('agenda.event.past') : t('agenda.event.failed')}
        </p>
      )}
      <div className="ag-form__foot">
        <button type="button" className="btn-ghost" onClick={onClose}>
          {t('agenda.event.cancel')}
        </button>
        <button
          type="submit"
          className="btn-primary"
          disabled={state === 'saving' || !title.trim()}
          aria-busy={state === 'saving' || undefined}
        >
          {state === 'saving'
            ? t('agenda.event.saving')
            : editing
              ? t('agenda.event.update')
              : t('agenda.event.save')}
        </button>
      </div>
    </form>
  );
}

/** Arrow keys on the month grid: the next day to select (or null). */
export function monthKeyTarget(key: string, day: string): string | null {
  switch (key) {
    case 'ArrowRight':
      return addDays(day, 1);
    case 'ArrowLeft':
      return addDays(day, -1);
    case 'ArrowDown':
      return addDays(day, 7);
    case 'ArrowUp':
      return addDays(day, -7);
    case 'Home':
      return weekStart(day);
    case 'End':
      return addDays(weekStart(day), 6);
    case 'PageDown':
    case 'PageUp': {
      const next = shiftMonth(day, key === 'PageDown' ? 1 : -1);
      const last = addDays(shiftMonth(next, 1), -1);
      const wanted = `${next.slice(0, 8)}${day.slice(8)}`;
      return wanted > last ? last : wanted;
    }
    default:
      return null;
  }
}

export function AgendaPanel() {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const today = localDayKey();
  const [view, setView] = useState<View>('week');
  const [anchor, setAnchor] = useState(today);
  const [selected, setSelected] = useState(today);
  const [data, setData] = useState<{ key: string; range: AgendaRange } | null>(null);
  const latest = useRef('');
  const [error, setError] = useState(false);
  const [form, setForm] = useState<{ event: AgendaEventItem | null } | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const newRef = useRef<HTMLButtonElement>(null);
  const formRef = useRef<HTMLDivElement>(null);
  const focusDay = useRef<string | null>(null);
  const monthRef = useRef<HTMLDivElement>(null);

  const days = view === 'week' ? weekDays(anchor) : monthGrid(anchor);
  const from = days[0]!;
  const to = days[days.length - 1]!;
  const key = `${from}|${to}`;
  const load = useCallback(() => {
    const asked = `${from}|${to}`;
    latest.current = asked;
    setError(false);
    assistantApi
      .agenda(from, to)
      // A late answer for a range the user already left is dropped.
      .then((range) => latest.current === asked && setData({ key: asked, range }))
      .catch(() => latest.current === asked && setError(true));
  }, [from, to]);
  useEffect(load, [load]);

  // After an arrow key on the month grid, focus follows the selection.
  useEffect(() => {
    if (!focusDay.current) return;
    monthRef.current
      ?.querySelector<HTMLElement>(`[data-day="${focusDay.current}"]`)
      ?.focus();
    focusDay.current = null;
  });

  // The data on screen belongs to another range while the next one loads:
  // say so instead of showing every day as «Libre».
  const stale = Boolean(data && data.key !== key);
  const byDay = new Map(stale ? [] : (data?.range.days ?? []).map((d) => [d.day, d]));
  const step = (dir: 1 | -1) =>
    setAnchor(view === 'week' ? addDays(weekStart(anchor), 7 * dir) : shiftMonth(anchor, dir));
  const rangeLabel =
    view === 'week'
      ? `${dayLabel(from, lang, { day: 'numeric', month: 'short' })} – ${dayLabel(to, lang, { day: 'numeric', month: 'short', year: 'numeric' })}`
      : monthLabel(anchor, lang).replace(/^\p{Ll}/u, (c) => c.toLocaleUpperCase(lang));

  const openForm = (event: AgendaEventItem | null) => {
    setSaved(null);
    setForm({ event });
    requestAnimationFrame(() => formRef.current?.scrollIntoView?.({ block: 'nearest' }));
  };
  const closeForm = () => {
    setForm(null);
    newRef.current?.focus();
  };

  const onCellKey = (e: React.KeyboardEvent, day: string) => {
    const next = monthKeyTarget(e.key, day);
    if (!next) return;
    e.preventDefault();
    setSelected(next);
    if (next.slice(0, 7) !== anchor.slice(0, 7)) setAnchor(`${next.slice(0, 7)}-01`);
    focusDay.current = next;
  };

  const dayContent = (d: string) =>
    stale ? (
      <div className="ag-day__loading animate-shimmer" aria-hidden />
    ) : (
      <DayItems day={byDay.get(d)} onChanged={load} onEdit={openForm} />
    );

  return (
    <div className="ag-agenda">
      <div className="ag-toolbar">
        <div role="group" aria-label={t('agenda.view.label')} className="segmented">
          {(['week', 'month'] as const).map((v) => (
            <button
              key={v}
              type="button"
              className="segmented__option"
              aria-pressed={view === v}
              onClick={() => setView(v)}
            >
              {t(`agenda.view.${v}`)}
            </button>
          ))}
        </div>
        <div className="ag-toolbar__nav">
          <button
            type="button"
            className="icon-btn"
            aria-label={t('agenda.view.prev')}
            onClick={() => step(-1)}
          >
            <Icon name="arrow-left" size={16} />
          </button>
          <button
            type="button"
            className="btn-ghost btn-sm"
            onClick={() => {
              setAnchor(today);
              setSelected(today);
            }}
          >
            {t('agenda.view.today')}
          </button>
          <button
            type="button"
            className="icon-btn"
            aria-label={t('agenda.view.next')}
            onClick={() => step(1)}
          >
            <Icon name="arrow-right" size={16} />
          </button>
        </div>
        <h2 className="ag-toolbar__range tnum" aria-live="polite">
          {rangeLabel}
        </h2>
        <button
          ref={newRef}
          type="button"
          className="btn-primary btn-sm"
          aria-expanded={Boolean(form && !form.event)}
          onClick={() => openForm(null)}
        >
          <Icon name="plus" size={16} />
          {t('agenda.event.new')}
        </button>
      </div>

      <p role="status" className={saved ? 'notice tasks__notice' : 'sr-only'} data-tone="success">
        {saved ?? ''}
      </p>

      {form && (
        <div ref={formRef}>
          <EventForm
            key={form.event ? `${form.event.id}:${form.event.occurrenceStart}` : 'new'}
            day={selected}
            event={form.event}
            onClose={closeForm}
            onSaved={(kind) => {
              closeForm();
              setSaved(kind === 'created' ? t('agenda.event.saved') : t('agenda.event.updated'));
              load();
            }}
          />
        </div>
      )}

      {error ? (
        <LoadError message={t('tasks.loadError')} onRetry={load} />
      ) : !data ? (
        <ListSkeleton />
      ) : view === 'week' ? (
        <ol className="ag-week" aria-busy={stale || undefined}>
          {days.map((d) => (
            <li key={d} className="ag-day" data-today={d === today || undefined}>
              <h3 className="ag-day__head">
                <span className="ag-day__dow">{dayLabel(d, lang, { weekday: 'short' })}</span>
                <span className="ag-day__num tnum">{dayLabel(d, lang, { day: 'numeric' })}</span>
              </h3>
              {dayContent(d)}
            </li>
          ))}
        </ol>
      ) : (
        <>
          <p id="ag-month-hint" className="sr-only">
            {t('agenda.view.gridHint')}
          </p>
          <div
            ref={monthRef}
            className="ag-month"
            role="grid"
            aria-label={monthLabel(anchor, lang)}
            aria-describedby="ag-month-hint"
            aria-busy={stale || undefined}
          >
            <div role="row" className="ag-month__row ag-month__dows">
              {days.slice(0, 7).map((d) => (
                <span key={d} role="columnheader" className="ag-month__dow">
                  {dayLabel(d, lang, { weekday: 'short' })}
                </span>
              ))}
            </div>
            {Array.from({ length: 6 }, (_, w) => (
              <div key={w} role="row" className="ag-month__row">
                {days.slice(w * 7, w * 7 + 7).map((d) => {
                  const info = byDay.get(d);
                  const chips = [
                    ...(info?.birthdays?.map((b) => ['birthday', b.name] as const) ?? []),
                    ...(info?.events.map((e) => ['event', e.title] as const) ?? []),
                    ...(info?.tasks.map((x) => ['task', x.title] as const) ?? []),
                    ...(info?.reminders.map((r) => ['reminder', r.text] as const) ?? []),
                  ];
                  const titles = chips.map(([, title]) => title);
                  return (
                    <button
                      key={d}
                      type="button"
                      role="gridcell"
                      className="ag-cell"
                      data-day={d}
                      tabIndex={d === selected ? 0 : -1}
                      aria-selected={d === selected}
                      data-today={d === today || undefined}
                      data-out={d.slice(0, 7) !== anchor.slice(0, 7) || undefined}
                      aria-label={`${dayLabel(d, lang, { weekday: 'long', day: 'numeric', month: 'long' })}${titles.length ? `: ${titles.join(', ')}` : ''}`}
                      onClick={() => setSelected(d)}
                      onKeyDown={(e) => onCellKey(e, d)}
                    >
                      <span className="ag-cell__num tnum">{Number(d.slice(8))}</span>
                      {chips.slice(0, 2).map(([kind, title], i) => (
                        <span key={i} className="ag-cell__item" data-kind={kind} aria-hidden>
                          {title}
                        </span>
                      ))}
                      {titles.length > 2 && (
                        <span className="ag-cell__more" aria-hidden>
                          {t('agenda.view.more', { count: titles.length - 2 })}
                        </span>
                      )}
                      {titles.length > 0 && <span className="ag-cell__dot" aria-hidden />}
                    </button>
                  );
                })}
              </div>
            ))}
          </div>
          <section className="ag-selected" aria-label={t('agenda.view.selected')}>
            <h3 className="ag-day__head ag-day__head--full">
              {dayLabel(selected, lang, { weekday: 'long', day: 'numeric', month: 'long' }).replace(
                /^\p{Ll}/u,
                (c) => c.toLocaleUpperCase(lang)
              )}
            </h3>
            {dayContent(selected)}
          </section>
        </>
      )}
    </div>
  );
}
