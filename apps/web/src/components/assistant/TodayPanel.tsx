import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  assistantApi,
  type AgendaEventItem,
  type AgendaRange,
  type AssistantStatus,
  type BirthdayItem,
  type ReminderItem,
  type TaskItem,
} from '../../lib/assistant-api';
import { dayLabel, localDayKey, repeatLabel, timeOf } from '../../lib/agenda-format';
import { Icon } from '../ui/Icon';
import { BriefingForm } from './BriefingForm';
import {
  EmptyState,
  ListSkeleton,
  LoadError,
  ReminderRow,
  TaskRow,
  useDraft,
  type ReminderGroup,
} from './shared';

/**
 * «Hoy»: what is overdue, then today's timeline (events, reminders and tasks
 * due, in time order; all-day first), every reminder (grouped as before) and
 * the daily briefing settings.
 */

type Entry =
  | { kind: 'event'; time: string; key: string; event: AgendaEventItem }
  | { kind: 'reminder'; time: string; key: string; reminder: ReminderItem }
  | { kind: 'task'; time: string; key: string; task: TaskItem }
  | { kind: 'birthday'; time: string; key: string; birthday: BirthdayItem };

export function timeline(day: AgendaRange['days'][number] | undefined): Entry[] {
  if (!day) return [];
  const entries: Entry[] = [
    ...(day.birthdays ?? []).map((b) => ({
      kind: 'birthday' as const,
      time: '',
      key: `b:${b.contactId}`,
      birthday: b,
    })),
    ...day.events.map((e) => ({
      kind: 'event' as const,
      time: e.allDay ? '' : timeOf(e.startLocal),
      key: `e:${e.id}:${e.occurrenceStart}`,
      event: e,
    })),
    ...day.reminders.map((r) => ({
      kind: 'reminder' as const,
      time: timeOf(r.dueAtLocal),
      key: `r:${r.id}:${r.dueAt}`,
      reminder: r,
    })),
    ...day.tasks.map((t) => ({
      kind: 'task' as const,
      time: t.dueAllDay ? '' : timeOf(t.dueLocal),
      key: `t:${t.id}`,
      task: t,
    })),
  ];
  return entries.sort((a, b) => a.time.localeCompare(b.time));
}

function EventLine({ event }: { event: AgendaEventItem }) {
  const { t, i18n } = useTranslation();
  const repeat = repeatLabel(event.repeat, t as never, i18n.language);
  const until = timeOf(event.endLocal);
  return (
    <li className="row ag-line" data-kind="event">
      <span className="ag-line__time tnum">
        {event.allDay ? t('agenda.allDay') : timeOf(event.startLocal)}
        {until && !event.allDay && <span className="ag-line__until">{until}</span>}
      </span>
      <span className="ag-line__mark" aria-hidden>
        <Icon name="calendar" size={14} />
      </span>
      <div className="row__main">
        <p className="task-row__text">
          <span className="sr-only">{t('agenda.kind.event')}: </span>
          {event.title}
        </p>
        {(event.location || repeat) && (
          <p className="row__meta task-row__meta">
            {event.location && <span>{event.location}</span>}
            {repeat && (
              <span className="task-row__flag">
                <Icon name="refresh" size={13} />
                {repeat}
              </span>
            )}
          </p>
        )}
      </div>
    </li>
  );
}

/** A contact's birthday today (phase 2). */
export function BirthdayLine({ birthday }: { birthday: BirthdayItem }) {
  const { t } = useTranslation();
  return (
    <li className="row ag-line" data-kind="birthday">
      <span className="ag-line__time tnum">{t('agenda.allDay')}</span>
      <span className="ag-line__mark" aria-hidden>
        <Icon name="gift" size={14} />
      </span>
      <div className="row__main">
        <p className="task-row__text">{t('agenda.birthday', { name: birthday.name })}</p>
        {birthday.turns !== null && (
          <p className="row__meta task-row__meta">
            <span>{t('agenda.birthdayTurns', { count: birthday.turns })}</span>
          </p>
        )}
      </div>
    </li>
  );
}

function ReminderLine({ reminder }: { reminder: ReminderItem }) {
  const { t } = useTranslation();
  return (
    <li className="row ag-line" data-kind="reminder">
      <span className="ag-line__time tnum">{timeOf(reminder.dueAtLocal)}</span>
      <span className="ag-line__mark" aria-hidden>
        <Icon name="bell" size={14} />
      </span>
      <div className="row__main">
        <p className="task-row__text">
          <span className="sr-only">{t('agenda.kind.reminder')}: </span>
          {reminder.text}
        </p>
      </div>
    </li>
  );
}

export function TodayPanel({ status }: { status: AssistantStatus | null }) {
  const { t, i18n } = useTranslation();
  const draft = useDraft();
  const [today] = useState(() => localDayKey());
  const [agenda, setAgenda] = useState<AgendaRange | null>(null);
  const [reminders, setReminders] = useState<ReminderItem[] | null>(null);
  const [error, setError] = useState(false);
  // A failed action keeps the list on screen (error-handling: never trade the
  // user's data for an error page); the message says what did not happen.
  const [actionMsg, setActionMsg] = useState<{ text: string; tone: 'ok' | 'error' } | null>(
    null
  );

  const load = useCallback(() => {
    setError(false);
    Promise.all([assistantApi.agenda(today), assistantApi.reminders('all')])
      .then(([a, r]) => {
        setAgenda(a);
        setReminders(r.items);
      })
      .catch(() => setError(true));
  }, [today]);
  useEffect(load, [load]);

  const patch = (id: string, next: Partial<ReminderItem>) =>
    setReminders((prev) => (prev ? prev.map((x) => (x.id === id ? { ...x, ...next } : x)) : prev));

  const cancel = async (r: ReminderItem) => {
    setActionMsg(null);
    try {
      await assistantApi.cancelReminder(r.id);
      patch(r.id, { status: 'cancelled' });
    } catch {
      setActionMsg({ text: t('tasks.cancelFailed'), tone: 'error' });
    }
  };

  const snooze = async (r: ReminderItem) => {
    setActionMsg(null);
    try {
      const res = (await assistantApi.snoozeReminder(r.id, 10)) as {
        until: string;
        untilLocal?: string;
        reminder?: ReminderItem;
      };
      patch(r.id, res.reminder ?? { dueAt: res.until });
      setActionMsg({
        text: t('tasks.reminderActions.snoozed', {
          time: timeOf(res.untilLocal) || timeOf(res.reminder?.dueAtLocal),
        }),
        tone: 'ok',
      });
    } catch {
      setActionMsg({ text: t('tasks.reminderActions.failed'), tone: 'error' });
    }
  };

  const markDone = async (r: ReminderItem) => {
    setActionMsg(null);
    try {
      await assistantApi.reminderDone(r.id);
      patch(r.id, r.repeat ? {} : { status: 'delivered' });
      if (r.repeat) load();
    } catch {
      setActionMsg({ text: t('tasks.reminderActions.failed'), tone: 'error' });
    }
  };

  if (error) return <LoadError message={t('tasks.loadError')} onRetry={load} />;
  if (!agenda || !reminders) return <ListSkeleton />;

  const entries = timeline(agenda.days.find((d) => d.day === today));
  const now = Date.now();
  const pending = reminders.filter((r) => r.status === 'pending');
  const groups: Array<[ReminderGroup, ReminderItem[]]> = [
    ['overdue', pending.filter((r) => new Date(r.dueAt).getTime() < now)],
    ['upcoming', pending.filter((r) => new Date(r.dueAt).getTime() >= now)],
    ['past', reminders.filter((r) => r.status !== 'pending')],
  ];

  return (
    <div className="ag-today">
      {agenda.overdueTasks.length > 0 && (
        <section className="section" aria-labelledby="ag-today-overdue" data-group="overdue">
          <h2 id="ag-today-overdue" className="group-label tasks__group">
            {t('agenda.today.overdue')}
            <span className="tnum">{agenda.overdueTasks.length}</span>
          </h2>
          <ul className="panel rows">
            {agenda.overdueTasks.map((task) => (
              <TaskRow key={task.id} task={task} showList />
            ))}
          </ul>
        </section>
      )}

      <section className="section" aria-labelledby="ag-today-title">
        <h2 id="ag-today-title" className="group-label tasks__group">
          {t('agenda.today.title')}
          <span className="tnum">
            {dayLabel(today, i18n.language, { weekday: 'long', day: 'numeric', month: 'long' })}
          </span>
        </h2>
        {entries.length === 0 ? (
          <EmptyState
            title={t('agenda.today.empty')}
            hint={t('agenda.today.emptyHint')}
            onAsk={() => draft(t('agenda.today.emptyDraft'))}
          />
        ) : (
          <ul className="panel rows ag-timeline">
            {entries.map((e) =>
              e.kind === 'event' ? (
                <EventLine key={e.key} event={e.event} />
              ) : e.kind === 'reminder' ? (
                <ReminderLine key={e.key} reminder={e.reminder} />
              ) : e.kind === 'birthday' ? (
                <BirthdayLine key={e.key} birthday={e.birthday} />
              ) : (
                <TaskRow
                  key={e.key}
                  task={e.task}
                  showList
                  hideDue={e.task.dueAllDay}
                  gutter={e.task.dueAllDay ? t('agenda.allDay') : timeOf(e.task.dueLocal)}
                />
              )
            )}
          </ul>
        )}
      </section>

      {reminders.length > 0 && (
        <section className="section" aria-labelledby="ag-today-reminders">
          <h2 id="ag-today-reminders" className="section__title">
            {t('agenda.today.reminders')}
          </h2>
          {actionMsg && (
            <p
              role={actionMsg.tone === 'error' ? 'alert' : 'status'}
              className="notice tasks__notice"
              data-tone={actionMsg.tone === 'error' ? 'danger' : 'success'}
            >
              <span>{actionMsg.text}</span>
            </p>
          )}
          {groups
            .filter(([, list]) => list.length > 0)
            .map(([key, list]) => (
              <section
                key={key}
                className="section"
                aria-labelledby={`tasks-group-${key}`}
                data-group={key}
              >
                <h3 id={`tasks-group-${key}`} className="group-label tasks__group">
                  {t(`tasks.groups.${key}`)}
                  <span className="tnum">{list.length}</span>
                </h3>
                <ul className="panel rows">
                  {list.map((r) => (
                    <ReminderRow
                      key={r.id}
                      r={r}
                      group={key}
                      repeat={repeatLabel(r.repeat, t as never, i18n.language)}
                      onCancel={cancel}
                      onSnooze={snooze}
                      onDone={markDone}
                      onEdit={(x) =>
                        draft(t('tasks.actions.editDraft', { text: x.text, when: x.dueAtLocal }))
                      }
                    />
                  ))}
                </ul>
              </section>
            ))}
        </section>
      )}

      <BriefingForm status={status} />
    </div>
  );
}
