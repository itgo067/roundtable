import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
  assistantApi,
  NOTIFICATIONS_CHANGED_EVENT,
  type AssistantStatus,
} from '../lib/assistant-api';
import { TodayPanel } from '../components/assistant/TodayPanel';
import { AgendaPanel } from '../components/assistant/AgendaPanel';
import { TasksPanel } from '../components/assistant/TasksPanel';
import { ListsPanel } from '../components/assistant/ListsPanel';
import { NotesPanel } from '../components/assistant/NotesPanel';
import { ContactsPanel } from '../components/assistant/ContactsPanel';

/**
 * Pendientes: the native assistant's home. Tabs Hoy · Agenda · Tareas ·
 * Listas · Notas · Contactos. Everything is the user's own data, stored in
 * Roundtable, with no external account (see openspec/changes/native-assistant).
 *
 * `/tasks?n=<notification id>` is where a browser notification lands (the
 * service worker opens it): the notice is marked read, then its mesa opens
 * (a daily briefing) or Hoy stays (a reminder, an event alert).
 */

type Tab = 'today' | 'agenda' | 'tasks' | 'lists' | 'notes' | 'contacts';
const TABS: Tab[] = ['today', 'agenda', 'tasks', 'lists', 'notes', 'contacts'];

export default function TasksPage() {
  const { t } = useTranslation();
  const location = useLocation();
  const asked = (location.state as { tab?: unknown } | null)?.tab;
  const [tab, setTab] = useState<Tab>(TABS.includes(asked as Tab) ? (asked as Tab) : 'today');
  const [status, setStatus] = useState<AssistantStatus | null>(null);
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const opened = params.get('n');

  useEffect(() => {
    assistantApi
      .status()
      .then(setStatus)
      .catch(() => setStatus(null));
  }, []);

  // A browser notification was clicked: mark it read, then show where it points.
  useEffect(() => {
    if (!opened) return;
    let cancelled = false;
    void (async () => {
      await assistantApi.markRead(opened).catch(() => undefined);
      window.dispatchEvent(new Event(NOTIFICATIONS_CHANGED_EVENT));
      const list = await assistantApi.notifications().catch(() => null);
      if (cancelled) return;
      const notice = list?.items.find((x) => x.id === opened);
      if (notice?.conversationId) navigate(`/c/${notice.conversationId}`, { replace: true });
      else {
        setTab('today');
        navigate('/tasks', { replace: true });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [opened, navigate]);

  // WAI-ARIA tabs: Left/Right/Home/End move between the sections.
  const onTabKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>, index: number) => {
    let next: number | null = null;
    if (e.key === 'ArrowRight') next = (index + 1) % TABS.length;
    else if (e.key === 'ArrowLeft') next = (index - 1 + TABS.length) % TABS.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = TABS.length - 1;
    if (next === null) return;
    e.preventDefault();
    setTab(TABS[next]!);
    tabRefs.current[next]?.focus();
  };

  return (
    <div className="page page--narrow tasks">
      <header className="page__head">
        <div className="min-w-0">
          <h1 className="page__title">{t('tasks.title')}</h1>
          <p className="page__lede">{t('agenda.lead')}</p>
        </div>
      </header>

      <div role="tablist" aria-label={t('tasks.tabsLabel')} className="segmented tasks__tabs">
        {TABS.map((k, index) => (
          <button
            key={k}
            ref={(el) => {
              tabRefs.current[index] = el;
            }}
            role="tab"
            type="button"
            id={`tasks-tab-${k}`}
            aria-selected={tab === k}
            aria-controls={`tasks-panel-${k}`}
            tabIndex={tab === k ? 0 : -1}
            className="segmented__option"
            onClick={() => setTab(k)}
            onKeyDown={(e) => onTabKeyDown(e, index)}
          >
            {t(`agenda.tabs.${k}`)}
          </button>
        ))}
      </div>

      {status && !status.deliveryEnabled && (
        <div role="note" className="notice tasks__notice" data-tone="warning">
          <span>{t('tasks.deliveryDisabled')}</span>
        </div>
      )}

      <div
        role="tabpanel"
        id={`tasks-panel-${tab}`}
        aria-labelledby={`tasks-tab-${tab}`}
        className="tasks__panel"
      >
        {tab === 'today' && <TodayPanel status={status} />}
        {tab === 'agenda' && <AgendaPanel />}
        {tab === 'tasks' && <TasksPanel />}
        {tab === 'lists' && <ListsPanel />}
        {tab === 'notes' && <NotesPanel />}
        {tab === 'contacts' && <ContactsPanel />}
      </div>
    </div>
  );
}
