import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { mesaSeats, type ActivityItem } from '../../lib/conversation-feed';
import { FirmaDeMesa } from '../brand/FirmaDeMesa';
import { relativeTime } from '../../lib/relative-time';
import { cardWhen } from '../tool-cards/card-format';
import { Icon, type IconName } from '../ui/Icon';

interface Chip {
  key: string;
  icon: IconName;
  label: string;
  tile?: string;
}

const obj = (v: unknown): Record<string, unknown> =>
  typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : {};

/** The artifacts strip of a mesa: tiny landing-style chips from its results and counts. */
export function mesaChips(
  item: ActivityItem,
  t: (k: string, o?: Record<string, unknown>) => string,
  lang: string
): Chip[] {
  const chips: Chip[] = [];
  const words = { today: t('app.card.today'), tomorrow: t('app.card.tomorrow') };
  const urls = new Set<string>();
  let files = 0;
  let reminders = 0;
  for (const c of item.results ?? []) {
    const r = obj(c.result);
    if (c.name === 'create_reminder' && r.reminder) {
      const rem = obj(r.reminder);
      const when = cardWhen(typeof rem.dueAt === 'string' ? rem.dueAt : undefined, lang, words);
      reminders++;
      chips.push({ key: `r${chips.length}`, icon: 'bell', label: when ?? t('app.card.reminder') });
    } else if (c.name === 'create_file' && typeof r.filename === 'string') {
      files++;
      chips.push({
        key: `f${chips.length}`,
        icon: 'doc',
        label: r.filename,
        tile: typeof r.format === 'string' ? r.format.toUpperCase() : undefined,
      });
    } else if (c.name === 'web_search' && Array.isArray(r.results)) {
      for (const x of r.results) {
        const u = obj(x).url;
        if (typeof u === 'string') urls.add(u);
      }
    } else if (c.name === 'run_python' && c.result !== undefined && !r.error) {
      if (!chips.some((x) => x.icon === 'code'))
        chips.push({ key: 'py', icon: 'code', label: t('app.card.python') });
    } else if (c.name === 'create_calendar_event' && r.status === 'created') {
      chips.push({ key: `e${chips.length}`, icon: 'calendar', label: t('app.card.event') });
    }
  }
  if (urls.size > 0)
    chips.push({
      key: 'src',
      icon: 'search',
      label: t('chat.message.webSearch.sources', { count: urls.size }),
    });
  const extraFiles = (item.counts?.files ?? 0) - files;
  if (extraFiles > 0)
    chips.push({ key: 'fx', icon: 'doc', label: t('app.history.files', { count: extraFiles }) });
  const extraRem = (item.counts?.reminders ?? 0) - reminders;
  if (extraRem > 0)
    chips.push({ key: 'rx', icon: 'bell', label: t('app.history.reminders', { count: extraRem }) });
  return chips;
}

export type MesaState = 'running' | 'needs' | 'failed' | 'done';
export function mesaState(item: ActivityItem): MesaState {
  if (item.status === 'running' || (item.running && item.status !== 'needs_you')) return 'running';
  if (item.status === 'needs_you') return 'needs';
  if (item.status === 'failed') return 'failed';
  return 'done';
}

/**
 * A Mesa as a landing-style card: its signature (FirmaDeMesa: one arc per
 * model that sat at it, the cobalt stake; recognised by shape), its title, a strip of what it holds (reminder time, document tile,
 * «24 fuentes», Python, calendar), the mode when it is not Único and a
 * relative time. The state (trabajando / te necesita / no se
 * completó) is always a word in the foot, never only the shape. Mesas that
 * produced nothing are quieter.
 */
export function MesaCard({
  item,
  current = false,
  onOpen,
  onKeyDown,
}: {
  item: ActivityItem;
  current?: boolean;
  onOpen?: () => void;
  onKeyDown?: React.KeyboardEventHandler<HTMLAnchorElement>;
}) {
  const { t, i18n } = useTranslation();
  const chips = mesaChips(item, t as never, i18n.language);
  const state = mesaState(item);
  const title = item.title || t('shell.newChat');
  return (
    <Link
      to={`/c/${item.id}`}
      className="mesa-card"
      data-state={state}
      data-quiet={chips.length === 0 || undefined}
      aria-current={current ? 'page' : undefined}
      onClick={onOpen}
      onKeyDown={onKeyDown}
      data-mesa-card=""
      aria-label={`${title}. ${t(`app.mesas.state.${state}`)}${chips.length ? `. ${chips.map((c) => c.label).join(', ')}` : ''}`}
    >
      <FirmaDeMesa seed={item.id} seats={mesaSeats(item)} size={28} className="mesa-card__firma" />
      <span className="mesa-card__head">
        <span className="mesa-card__title">{title}</span>
      </span>
      {chips.length > 0 ? (
        <span className="mesa-card__strip">
          {chips.slice(0, 4).map((c) => (
            <span key={c.key} className="mesa-chip">
              {c.tile ? (
                <span className="mesa-chip__tile">{c.tile}</span>
              ) : (
                <Icon name={c.icon} size={12} />
              )}
              <span className="mesa-chip__label">{c.label}</span>
            </span>
          ))}
        </span>
      ) : (
        <span className="mesa-card__strip mesa-card__strip--empty">
          {t('app.mesas.nothingYet')}
        </span>
      )}
      <span className="mesa-card__meta">
        {state !== 'done' && (
          <span className="mesa-card__state" data-state={state}>
            {state === 'running' && <span className="rt-pulse-dot" aria-hidden />}
            {t(`app.mesas.state.${state}`)}
          </span>
        )}
        {item.mode !== 'single' && <span className="hrow__mode">{t(`app.mode.${item.mode}`)}</span>}
        <time className="tnum" dateTime={item.updatedAt}>
          {relativeTime(item.updatedAt, i18n.language)}
        </time>
      </span>
    </Link>
  );
}
