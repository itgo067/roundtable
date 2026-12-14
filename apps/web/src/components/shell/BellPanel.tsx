import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
  assistantApi,
  NOTIFICATIONS_CHANGED_EVENT,
  type AgendaRange,
  type NotificationItem,
  type ReminderItem,
  type TaskItem,
} from '../../lib/assistant-api';
import { dayLabel, localDayKey, timeOf } from '../../lib/agenda-format';
import { timeline } from '../assistant/TodayPanel';
import { pendingForYou, type ActivityItem } from '../../lib/conversation-feed';
import { relativeTime } from '../../lib/relative-time';
import type { ThreadIntent } from '../../lib/thread-intent';
import { Icon, type IconName } from '../ui/Icon';
import { Popover } from '../ui/Popover';
import { useOpenMesas } from '../../hooks/useOpenMesas';

const POLL_MS = 60_000;
type Tab = 'today' | 'inbox';
const TABS: Tab[] = ['today', 'inbox'];

/** Opens a new conversation with the composer prefilled (same as Pendientes). */
function useDraft() {
  const navigate = useNavigate();
  return (text: string) => navigate('/', { state: { draft: text, draftAt: Date.now() } });
}

/** One thing the agent is waiting on: an approval, a question or a failed run. */
function NeedsRow({ item, onGo }: { item: ActivityItem; onGo: (state: ThreadIntent) => void }) {
  const { t } = useTranslation();
  const kind = item.needs?.kind ?? (item.status === 'failed' ? 'failed' : 'question');
  const icon: IconName = kind === 'approval' ? 'shield' : kind === 'failed' ? 'alert' : 'reply';
  const sub =
    kind === 'question' && item.needs?.text ? item.needs.text : t(`app.bell.needs.${kind}`);
  const action =
    kind === 'approval'
      ? t('app.bell.review')
      : kind === 'failed'
        ? t('app.bell.retry')
        : t('app.bell.answer');
  return (
    <li className="bell-row" data-kind={kind}>
      <span className="bell-row__mark" aria-hidden>
        <Icon name={icon} size={14} strokeWidth={2} />
      </span>
      <span className="bell-row__text">
        <span className="bell-row__title">{item.title}</span>
        <span className="bell-row__sub">{sub}</span>
      </span>
      <button
        type="button"
        // One primary per screen: the rows share one quiet weight; the
        // section title and the mark carry the urgency.
        className="btn-secondary btn-sm"
        aria-label={`${action}: ${item.title}`}
        onClick={() =>
          onGo(
            kind === 'failed'
              ? { rerunMode: item.mode }
              : { focusReply: kind === 'question' ? true : undefined }
          )
        }
      >
        {action}
      </button>
    </li>
  );
}

/**
 * The one bell in the top bar. A panel with what needs you on top (MCP
 * approvals, questions the agent asked, failed runs: only real pending items),
 * then two tabs: «Hoy» (today's native agenda: overdue tasks, events,
 * reminders and tasks due, with cancel / check off / edit in chat) and
 * «Avisos» (notifications, mark read; a reminder notice offers «Posponer
 * 10 min» and «Hecho»). «Ver todo» opens the full Pendientes page.
 */
export function BellPanel({ feedItems }: { feedItems: readonly ActivityItem[] }) {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const draft = useDraft();
  const ids = useId();
  const anchorRef = useRef<HTMLButtonElement>(null);
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<Tab>('today');
  const [unread, setUnread] = useState(0);
  const [inbox, setInbox] = useState<NotificationItem[] | null>(null);
  const [agenda, setAgenda] = useState<AgendaRange | null>(null);
  const [snoozed, setSnoozed] = useState<ReadonlySet<string>>(new Set());
  const [failed, setFailed] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  const needs = pendingForYou(feedItems);
  // Mesas closed while they worked that have finished since (MesasAbiertas):
  // closing never stops a run, the bell says when it is ready.
  const mesas = useOpenMesas();
  const ready = mesas?.ready ?? [];

  const refreshCount = useCallback(() => {
    assistantApi
      .unreadCount()
      .then((r) => setUnread(r.count))
      .catch(() => {});
  }, []);

  useEffect(() => {
    refreshCount();
    const timer = window.setInterval(refreshCount, POLL_MS);
    window.addEventListener(NOTIFICATIONS_CHANGED_EVENT, refreshCount);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener(NOTIFICATIONS_CHANGED_EVENT, refreshCount);
    };
  }, [refreshCount]);

  const load = useCallback(() => {
    setFailed(false);
    assistantApi
      .agenda(localDayKey())
      .then(setAgenda)
      .catch(() => setFailed(true));
    assistantApi
      .notifications()
      .then((r) => {
        setInbox(r.items);
        setUnread(r.unreadCount);
      })
      .catch(() => setFailed(true));
  }, []);

  const toggle = () => {
    const next = !open;
    setOpen(next);
    if (next) load();
  };

  const go = (path: string, state?: unknown) => {
    setOpen(false);
    navigate(path, state ? { state } : undefined);
  };

  const openNotification = async (n: NotificationItem) => {
    if (!n.readAt) {
      try {
        await assistantApi.markRead(n.id);
      } catch {
        /* non-critical */
      }
      refreshCount();
    }
    go(n.conversationId ? `/c/${n.conversationId}` : '/tasks');
  };

  const markAll = async () => {
    try {
      await assistantApi.markAllRead();
    } catch {
      /* non-critical */
    }
    setInbox(
      (prev) => prev?.map((n) => ({ ...n, readAt: n.readAt ?? new Date().toISOString() })) ?? prev
    );
    setUnread(0);
  };

  const dropReminder = (id: string) =>
    setAgenda((prev) =>
      prev
        ? {
            ...prev,
            days: prev.days.map((d) => ({
              ...d,
              reminders: d.reminders.filter((x) => x.id !== id),
            })),
          }
        : prev
    );

  const cancelReminder = async (r: ReminderItem) => {
    setBusyId(r.id);
    try {
      await assistantApi.cancelReminder(r.id);
      dropReminder(r.id);
    } catch {
      setFailed(true);
    } finally {
      setBusyId(null);
    }
  };

  const checkTask = async (task: TaskItem, done: boolean) => {
    setBusyId(task.id);
    try {
      await assistantApi.setTaskDone(task.id, done);
      const mark = (x: TaskItem) =>
        x.id === task.id ? { ...x, status: done ? 'done' : 'pending' } : x;
      setAgenda((prev) =>
        prev
          ? {
              ...prev,
              overdueTasks: prev.overdueTasks.map(mark),
              days: prev.days.map((d) => ({ ...d, tasks: d.tasks.map(mark) })),
            }
          : prev
      );
    } catch {
      setFailed(true);
    } finally {
      setBusyId(null);
    }
  };

  /** «Posponer 10 min» / «Hecho» on a reminder notice (also marks it read). */
  const quick = async (n: NotificationItem, action: 'snooze' | 'done') => {
    if (!n.reminderId) return;
    setBusyId(n.id);
    try {
      if (action === 'snooze') await assistantApi.snoozeReminder(n.reminderId, 10);
      else await assistantApi.reminderDone(n.reminderId);
      if (!n.readAt) await assistantApi.markRead(n.id).catch(() => undefined);
      setInbox(
        (prev) =>
          prev?.map((x) =>
            x.id === n.id ? { ...x, readAt: x.readAt ?? new Date().toISOString() } : x
          ) ?? prev
      );
      if (action === 'snooze') setSnoozed((prev) => new Set(prev).add(n.id));
      refreshCount();
    } catch {
      setFailed(true);
    } finally {
      setBusyId(null);
    }
  };

  const onTabKey = (e: KeyboardEvent<HTMLButtonElement>, idx: number) => {
    const delta = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    if (!delta) return;
    e.preventDefault();
    const next = (idx + delta + TABS.length) % TABS.length;
    setTab(TABS[next]!);
    tabRefs.current[next]?.focus();
  };

  const count = unread + needs.length + ready.length;
  const label = count > 0 ? t('app.bell.openWithCount', { count }) : t('app.bell.open');
  const today = agenda ? localDayKey() : '';
  const entries = timeline(agenda?.days.find((d) => d.day === today));
  const overdue = agenda?.overdueTasks ?? [];

  return (
    <>
      <button
        ref={anchorRef}
        type="button"
        className="topbar__icon"
        aria-label={label}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={toggle}
        data-testid="bell"
      >
        <Icon name="bell" size={18} />
        {count > 0 && (
          <span data-testid="unread-badge" aria-hidden className="topbar__badge tnum">
            {count > 99 ? '99+' : count}
          </span>
        )}
      </button>
      <Popover
        open={open}
        anchorRef={anchorRef}
        onClose={() => setOpen(false)}
        preferredSide="bottom"
        align="end"
        role="dialog"
        ariaLabel={t('app.bell.title')}
        className="bell"
      >
        {needs.length > 0 && (
          <section className="bell__needs" aria-labelledby={`${ids}-needs`}>
            <h2 id={`${ids}-needs`} className="bell__h">
              {t('app.bell.needsTitle')}
            </h2>
            <ul className="bell__list">
              {needs.slice(0, 5).map((item) => (
                <NeedsRow key={item.id} item={item} onGo={(state) => go(`/c/${item.id}`, state)} />
              ))}
            </ul>
          </section>
        )}

        {ready.length > 0 && (
          <section className="bell__needs" aria-labelledby={`${ids}-ready`}>
            <h2 id={`${ids}-ready`} className="bell__h">
              {t('app.bell.readyTitle')}
            </h2>
            <ul className="bell__list">
              {ready.slice(0, 5).map((item) => (
                <li key={item.id} className="bell-row" data-kind="ready">
                  <span className="bell-row__mark" aria-hidden>
                    <Icon name="check" size={14} strokeWidth={2} />
                  </span>
                  <span className="bell-row__text">
                    <span className="bell-row__title">{item.title}</span>
                    <span className="bell-row__sub">{t('app.bell.readySub')}</span>
                  </span>
                  <button
                    type="button"
                    className="btn-secondary btn-sm"
                    aria-label={`${t('app.bell.openMesa')}: ${item.title}`}
                    onClick={() => {
                      mesas?.dismissReady(item.id);
                      go(`/c/${item.id}`);
                    }}
                  >
                    {t('app.bell.openMesa')}
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}

        <div role="tablist" aria-label={t('app.bell.tabs')} className="bell__tabs">
          {TABS.map((k, idx) => (
            <button
              key={k}
              ref={(el) => {
                tabRefs.current[idx] = el;
              }}
              type="button"
              role="tab"
              id={`${ids}-tab-${k}`}
              aria-controls={`${ids}-panel-${k}`}
              aria-selected={tab === k}
              tabIndex={tab === k ? 0 : -1}
              onClick={() => setTab(k)}
              onKeyDown={(e) => onTabKey(e, idx)}
              className="bell__tab"
            >
              {k === 'today' ? t('agenda.bell.today') : t(`app.bell.tab.${k}`)}
              {k === 'inbox' && unread > 0 && (
                <span className="bell__count tnum" aria-hidden>
                  {unread}
                </span>
              )}
            </button>
          ))}
        </div>


        <div
          role="tabpanel"
          id={`${ids}-panel-${tab}`}
          aria-labelledby={`${ids}-tab-${tab}`}
          className="bell__panel"
        >
          {/* A failed load is one line and ONE «Reintentar», never an error
              over a skeleton that will not resolve. */}
          {failed && (tab === 'today' ? agenda === null : inbox === null) ? (
            <div role="alert" className="bell__state bell__state--error">
              <span>{t('app.bell.loadError')}</span>
              <button type="button" className="link-btn" onClick={load}>
                {t('app.bell.retryLoad')}
              </button>
            </div>
          ) : tab === 'today' ? (
            agenda === null ? (
              <div className="bell__state" aria-busy="true">
                <div className="h-3 rounded animate-shimmer" style={{ width: '70%' }} />
                <div className="h-3 rounded animate-shimmer" style={{ width: '45%' }} />
              </div>
            ) : entries.length === 0 && overdue.length === 0 ? (
              <p className="bell__state">{t('agenda.bell.empty')}</p>
            ) : (
              <ul className="bell__list">
                {[
                  ...overdue.map((task) => ({ kind: 'task' as const, key: `o:${task.id}`, task })),
                  ...entries,
                ].map((e) =>
                  e.kind === 'task' ? (
                    <li key={e.key} className="bell-row">
                      <input
                        type="checkbox"
                        className="bell-row__check"
                        checked={e.task.status === 'done'}
                        disabled={busyId === e.task.id}
                        aria-label={t(
                          e.task.status === 'done' ? 'agenda.tasks.uncheck' : 'agenda.tasks.check',
                          { title: e.task.title }
                        )}
                        onChange={() => void checkTask(e.task, e.task.status !== 'done')}
                      />
                      <span className="bell-row__text">
                        <span className="bell-row__tag">
                          {e.task.overdue ? t('agenda.today.overdue') : t('agenda.kind.task')}
                          {e.task.list ? ` · ${e.task.list.name}` : ''}
                        </span>
                        <span className="bell-row__title">{e.task.title}</span>
                        {e.task.dueLocal && (e.task.overdue || !e.task.dueAllDay) && (
                          <span className="bell-row__sub tnum">
                            {e.task.overdue
                              ? // Same words as Pendientes («sáb, 7 nov · 09:00»), never the raw date.
                                `${dayLabel(e.task.dueLocal.slice(0, 10), i18n.language)}${
                                  e.task.dueAllDay ? '' : ` · ${timeOf(e.task.dueLocal)}`
                                }`
                              : timeOf(e.task.dueLocal)}
                          </span>
                        )}
                      </span>
                      <span />
                    </li>
                  ) : e.kind === 'event' ? (
                    <li key={e.key} className="bell-row">
                      <span className="bell-row__mark" data-tone="accent" aria-hidden>
                        <Icon name="calendar" size={14} />
                      </span>
                      <span className="bell-row__text">
                        <span className="bell-row__tag">{t('agenda.kind.event')}</span>
                        <span className="bell-row__title">{e.event.title}</span>
                        <span className="bell-row__sub tnum">
                          {e.event.allDay ? t('agenda.allDay') : timeOf(e.event.startLocal)}
                          {e.event.location ? ` · ${e.event.location}` : ''}
                        </span>
                      </span>
                      <span />
                    </li>
                  ) : e.kind === 'birthday' ? (
                    <li key={e.key} className="bell-row">
                      <span className="bell-row__mark" data-tone="accent" aria-hidden>
                        <Icon name="gift" size={14} />
                      </span>
                      <span className="bell-row__text">
                        <span className="bell-row__tag">{t('agenda.kind.birthday')}</span>
                        <span className="bell-row__title">
                          {t('agenda.birthday', { name: e.birthday.name })}
                        </span>
                        {e.birthday.turns !== null && (
                          <span className="bell-row__sub tnum">
                            {t('agenda.birthdayTurns', { count: e.birthday.turns })}
                          </span>
                        )}
                      </span>
                      <span />
                    </li>
                  ) : (
                    <li key={e.key} className="bell-row">
                      <span className="bell-row__mark" data-tone="accent" aria-hidden>
                        <Icon name="bell" size={14} />
                      </span>
                      <span className="bell-row__text">
                        <span className="bell-row__tag">{t('app.card.reminder')}</span>
                        <span className="bell-row__title">{e.reminder.text}</span>
                        <span className="bell-row__sub tnum">{timeOf(e.reminder.dueAtLocal)}</span>
                      </span>
                      <span className="bell-row__actions">
                        <button
                          type="button"
                          className="icon-btn icon-btn--sm"
                          aria-label={t('tasks.actions.editAria', { text: e.reminder.text })}
                          title={t('tasks.actions.edit')}
                          onClick={() => {
                            setOpen(false);
                            draft(
                              t('tasks.actions.editDraft', {
                                text: e.reminder.text,
                                // «Hoy · 16:00» (this tab is today), never the raw timestamp.
                                when: `${t('app.card.today')} · ${timeOf(e.reminder.dueAtLocal)}`,
                              })
                            );
                          }}
                        >
                          <Icon name="reply" size={15} />
                        </button>
                        <button
                          type="button"
                          className="icon-btn icon-btn--sm"
                          aria-label={t('tasks.actions.cancelAria', { text: e.reminder.text })}
                          title={t('tasks.actions.cancel')}
                          disabled={busyId === e.reminder.id}
                          onClick={() => void cancelReminder(e.reminder)}
                        >
                          <Icon name="x" size={15} />
                        </button>
                      </span>
                    </li>
                  )
                )}
              </ul>
            )
          ) : inbox === null ? (
            <div className="bell__state" aria-busy="true">
              <div className="h-3 rounded animate-shimmer" style={{ width: '70%' }} />
              <div className="h-3 rounded animate-shimmer" style={{ width: '50%' }} />
            </div>
          ) : inbox.length === 0 ? (
            <p className="bell__state">{t('notifications.empty')}</p>
          ) : (
            <ul className="bell__list">
              {inbox.map((n) => (
                <li key={n.id}>
                  <button
                    type="button"
                    onClick={() => void openNotification(n)}
                    className="bell-row bell-row--button"
                    data-unread={!n.readAt}
                  >
                    <span className="bell-row__mark" aria-hidden>
                      <Icon
                        name={
                          n.kind === 'reminder' ? 'clock' : n.kind === 'event' ? 'calendar' : 'bell'
                        }
                        size={14}
                      />
                    </span>
                    <span className="bell-row__text">
                      <span className="bell-row__tag">
                        {t(`notifications.kind.${n.kind}`, { defaultValue: n.kind })}
                        <span aria-hidden> · </span>
                        <span>{relativeTime(n.createdAt, i18n.language)}</span>
                        {!n.readAt && (
                          <span className="sr-only">{` - ${t('notifications.unread')}`}</span>
                        )}
                      </span>
                      {/* Reminders store a fixed, untranslated title; show the text. */}
                      <span className="bell-row__title">
                        {n.kind === 'reminder' && n.body ? n.body : n.title}
                      </span>
                      {n.kind !== 'reminder' && n.body && (
                        <span className="bell-row__sub">{n.body}</span>
                      )}
                    </span>
                    {!n.readAt && <span aria-hidden className="bell-row__dot" />}
                  </button>
                  {n.kind === 'reminder' && n.reminderId && (
                    <div className="bell-row__quick">
                      {snoozed.has(n.id) ? (
                        <span className="bell-row__sub" role="status">
                          {t('agenda.bell.snoozed')}
                        </span>
                      ) : (
                        <>
                          <button
                            type="button"
                            className="btn-secondary btn-sm"
                            disabled={busyId === n.id}
                            aria-label={t('agenda.bell.snoozeAria', { text: n.body })}
                            onClick={() => void quick(n, 'snooze')}
                          >
                            {t('agenda.bell.snooze')}
                          </button>
                          <button
                            type="button"
                            className="btn-ghost btn-sm"
                            disabled={busyId === n.id}
                            aria-label={t('agenda.bell.doneAria', { text: n.body })}
                            onClick={() => void quick(n, 'done')}
                          >
                            {t('agenda.bell.done')}
                          </button>
                        </>
                      )}
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="bell__foot">
          {tab === 'inbox' && unread > 0 ? (
            <button type="button" className="link-btn" onClick={() => void markAll()}>
              {t('notifications.markAllRead')}
            </button>
          ) : (
            <span />
          )}
          <Link to="/tasks" className="link-btn" onClick={() => setOpen(false)}>
            {t('app.bell.seeAll')}
            <Icon name="arrow-right" size={14} />
          </Link>
        </div>
      </Popover>
    </>
  );
}
