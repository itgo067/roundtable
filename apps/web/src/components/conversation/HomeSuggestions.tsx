import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { apiGet } from '../../lib/api-client';
import { browserTimezone } from '../../lib/assistant-api';
import { cardWhen } from '../tool-cards/card-format';
import { Icon, type IconName } from '../ui/Icon';
import { Popover } from '../ui/Popover';
import { homePrefsApi, keyKind } from '../../lib/home-prefs';

/** Typed suggestions from GET /home/suggestions (the copy is written here). */
export type HomeSuggestion = HomeSuggestionData & { key?: string };

type HomeSuggestionData =
  | {
      id: string;
      kind: 'needs_you';
      conversationId: string;
      title: string;
      need: 'approval' | 'question' | 'failed';
      question: string | null;
    }
  | {
      id: string;
      kind: 'reminder';
      reminderId: string;
      text: string;
      dueAt: string;
      overdue: boolean;
      conversationId?: string | null;
    }
  | { id: string; kind: 'calendar'; summary: string; start: string }
  | {
      id: string;
      kind: 'continue';
      conversationId: string;
      title: string;
      done: number;
      total: number;
    }
  | {
      id: string;
      kind: 'file';
      fileId: string;
      filename: string;
      format: string;
      conversationId?: string | null;
    }
  | { id: string; kind: 'starter'; starter: 'reminder' | 'research' | 'document' };

export function fetchHomeSuggestions(): Promise<{ items: HomeSuggestion[] }> {
  const tz = browserTimezone();
  return apiGet(`/home/suggestions${tz ? `?tz=${encodeURIComponent(tz)}` : ''}`);
}

interface View {
  icon: IconName;
  tag: string;
  title: string;
  sub?: string;
  action: string;
  run: () => void;
  tone?: 'attention';
}

/**
 * The home's next steps, personalized: reminders due today, mesas that need
 * you, today's calendar, the unfinished mesa, a recent file to follow up;
 * nothing when there is nothing worth suggesting. Landing-style mini cards; one tap
 * opens the mesa or prefills the composer.
 */
export function HomeSuggestions({ onPrefill }: { onPrefill: (text: string) => void }) {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const [items, setItems] = useState<HomeSuggestion[] | null>(null);
  const [leaving, setLeaving] = useState<string | null>(null);
  const [undo, setUndo] = useState<{ label: string; run: () => void } | null>(null);
  const undoTimer = useRef<number | null>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const undoRef = useRef<HTMLButtonElement>(null);
  /** Where keyboard focus goes once a dismissed card has left (its index). */
  const refocusAt = useRef<number | null>(null);

  // Keyboard first: dismissing the focused card (Delete, ×, the menu) never
  // drops focus on the page; it moves to the card now in that place, or to
  // «Deshacer» when none is left.
  useEffect(() => {
    const at = refocusAt.current;
    if (at === null || leaving) return;
    refocusAt.current = null;
    const cards = listRef.current?.querySelectorAll<HTMLElement>('.next__card');
    const target = cards && cards.length > 0 ? cards[Math.min(at, cards.length - 1)] : null;
    (target ?? undoRef.current)?.focus();
  }, [items, leaving]);

  const load = useCallback(() => {
    return fetchHomeSuggestions()
      .then((r) => setItems(Array.isArray(r.items) ? r.items : []))
      .catch(() => setItems((prev) => prev ?? []));
  }, []);

  useEffect(() => {
    void load();
    // A mesa deleted, renamed or finished elsewhere (Historial, another tab
    // coming back into view) must never leave a stale suggestion behind.
    const refresh = () => void load();
    const onVisible = () => {
      if (document.visibilityState === 'visible') refresh();
    };
    window.addEventListener('conversation:updated', refresh);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.removeEventListener('conversation:updated', refresh);
      document.removeEventListener('visibilitychange', onVisible);
      if (undoTimer.current) window.clearTimeout(undoTimer.current);
    };
  }, [load]);

  /** Removes a card with the motion grammar, then lets the next one resolve in. */
  const remove = (
    s: HomeSuggestion,
    persist: () => Promise<unknown>,
    revert: () => Promise<unknown>,
    label: string
  ) => {
    const id = s.key ?? s.id;
    const list = listRef.current;
    if (list && list.contains(document.activeElement)) {
      refocusAt.current = items?.findIndex((x) => (x.key ?? x.id) === id) ?? 0;
    }
    setLeaving(id);
    window.setTimeout(() => {
      setItems((prev) => prev?.filter((x) => (x.key ?? x.id) !== id) ?? prev);
      setLeaving(null);
      void persist().then(load);
    }, 240);
    if (undoTimer.current) window.clearTimeout(undoTimer.current);
    setUndo({
      label,
      run: () => {
        setUndo(null);
        void revert().then(load);
      },
    });
    undoTimer.current = window.setTimeout(() => setUndo(null), 5000);
  };
  const dismiss = (s: HomeSuggestion) =>
    s.key &&
    remove(
      s,
      () => homePrefsApi.dismiss(s.key!),
      () => homePrefsApi.undismiss(s.key!),
      t('app.home.next.dismissed')
    );
  const mute = (s: HomeSuggestion) =>
    s.key &&
    remove(
      s,
      () => homePrefsApi.mute(keyKind(s.key!)),
      () => homePrefsApi.unmute(keyKind(s.key!)),
      t('app.home.next.muted')
    );

  if (!items || (items.length === 0 && !undo)) return null;
  const words = { today: t('app.card.today'), tomorrow: t('app.card.tomorrow') };
  const when = (iso: string) => cardWhen(iso, i18n.language, words) ?? '';

  /**
   * A suggestion about an artifact opens the artifact's own mesa with the
   * request prefilled; without a mesa it starts a new one whose request
   * carries the file reference, so the agent can read it right away.
   */
  const prefillIn = (conversationId: string | null | undefined, text: string) => {
    if (conversationId)
      navigate(`/c/${conversationId}`, { state: { draft: text, draftAt: Date.now() } });
    else onPrefill(text);
  };

  const view = (s: HomeSuggestion): View => {
    switch (s.kind) {
      case 'needs_you':
        return {
          icon: s.need === 'approval' ? 'lock' : s.need === 'failed' ? 'alert' : 'reply',
          tag: t(`app.home.next.needs.${s.need}`),
          title: s.title,
          sub: s.question ?? undefined,
          action: t('app.home.next.resume'),
          tone: 'attention',
          run: () =>
            navigate(`/c/${s.conversationId}`, {
              state: s.need === 'question' ? { focusReply: true } : undefined,
            }),
        };
      case 'reminder':
        return {
          icon: 'bell',
          tag: s.overdue ? t('app.home.next.overdue') : t('app.card.reminder'),
          title: `${when(s.dueAt)} · ${s.text}`,
          action: t('app.home.next.reminderAction'),
          tone: s.overdue ? 'attention' : undefined,
          run: () =>
            onPrefill(t('app.home.next.reminderPrompt', { text: s.text, when: when(s.dueAt) })),
        };
      case 'calendar':
        return {
          icon: 'calendar',
          tag: t('app.card.event'),
          title: t('app.home.next.calendarTitle', { time: when(s.start), summary: s.summary }),
          action: t('app.home.next.calendarAction'),
          run: () => onPrefill(t('app.home.next.calendarPrompt', { summary: s.summary })),
        };
      case 'continue':
        return {
          icon: 'tasks',
          tag: t('app.home.next.continueTag', { done: s.done, total: s.total }),
          title: t('app.home.next.continueTitle', { title: s.title }),
          action: t('app.home.next.continueAction'),
          run: () => navigate(`/c/${s.conversationId}`),
        };
      case 'file': {
        const doc = s.format === 'pdf' || s.format === 'docx' || s.format === 'md';
        return {
          icon: 'doc',
          tag: s.format.toUpperCase(),
          title: doc
            ? t('app.home.next.fileSlides', { name: s.filename })
            : t('app.home.next.fileAnalyze', { name: s.filename }),
          action: t('app.home.next.fileAction'),
          run: () =>
            prefillIn(
              s.conversationId,
              t(doc ? 'app.home.next.fileSlidesPrompt' : 'app.home.next.fileAnalyzePrompt', {
                name: s.filename,
                id: s.fileId,
              })
            ),
        };
      }
      case 'starter': {
        const icon: IconName =
          s.starter === 'reminder' ? 'bell' : s.starter === 'research' ? 'search' : 'doc';
        return {
          icon,
          tag: t(`app.home.next.starter.${s.starter}.tag`),
          title: t(`app.home.next.starter.${s.starter}.title`),
          action: t('app.home.next.starterAction'),
          run: () => onPrefill(t(`app.home.next.starter.${s.starter}.prompt`)),
        };
      }
    }
  };

  return (
    <div className="next-wrap">
      <ul ref={listRef} className="next" aria-label={t('app.home.next.label')}>
        {items.slice(0, 3).map((s, i) => {
          const v = view(s);
          const id = s.key ?? s.id;
          return (
            <li
              key={id}
              style={{ ['--i' as string]: i }}
              data-leaving={leaving === id || undefined}
            >
              <button
                type="button"
                className="next__card"
                onClick={v.run}
                data-tone={v.tone}
                onKeyDown={(e) => {
                  if (e.key === 'Delete' || e.key === 'Backspace') {
                    e.preventDefault();
                    dismiss(s);
                  }
                }}
                aria-keyshortcuts="Delete"
              >
                <span className="next__icon" aria-hidden>
                  <Icon name={v.icon} size={16} />
                </span>
                <span className="next__text">
                  <span className="next__tag">{v.tag}</span>
                  <span className="next__title">{v.title}</span>
                  {v.sub && <span className="next__sub">{v.sub}</span>}
                </span>
                <span className="next__action">
                  {v.action}
                  <Icon name="arrow-right" size={14} />
                </span>
              </button>
              {s.key && (
                <SuggestionMenu
                  onDismiss={() => dismiss(s)}
                  onMute={() => mute(s)}
                  title={v.title}
                />
              )}
            </li>
          );
        })}
      </ul>
      {undo && (
        <div className="toast" role="status">
          <span>{undo.label}</span>
          <button ref={undoRef} type="button" className="link-btn" onClick={undo.run}>
            {t('app.home.next.undo')}
          </button>
        </div>
      )}
    </div>
  );
}

/** «Descartar» (×) and a quiet overflow menu: «No mostrar sugerencias de este tipo». */
function SuggestionMenu({
  onDismiss,
  onMute,
  title,
}: {
  onDismiss: () => void;
  onMute: () => void;
  title: string;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  return (
    <span className="next__tools">
      <button
        type="button"
        className="icon-btn icon-btn--sm"
        aria-label={t('app.home.next.dismissAria', { title })}
        title={t('app.home.next.dismiss')}
        onClick={onDismiss}
      >
        <Icon name="x" size={14} />
      </button>
      <button
        ref={anchor}
        type="button"
        className="icon-btn icon-btn--sm"
        aria-label={t('app.home.next.more')}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <Icon name="more" size={14} strokeWidth={2.5} />
      </button>
      <Popover
        open={open}
        anchorRef={anchor}
        onClose={() => setOpen(false)}
        align="end"
        role="menu"
        ariaLabel={t('app.home.next.more')}
        className="menu"
      >
        <button
          type="button"
          role="menuitem"
          className="menu-row"
          onClick={() => {
            setOpen(false);
            onMute();
          }}
        >
          <Icon name="eye-off" size={15} />
          {t('app.home.next.muteKind')}
        </button>
      </Popover>
    </span>
  );
}
