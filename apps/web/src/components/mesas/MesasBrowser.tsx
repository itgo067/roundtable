import { useEffect, useMemo, useState, type KeyboardEvent, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { searchConversations } from '../../lib/api-client';
import type { ActivityItem } from '../../lib/conversation-feed';
import { useConversationActions } from '../../lib/conversation-actions';
import { getShortcutLabel } from '../../lib/keyboard-helpers';
import { Icon } from '../ui/Icon';
import { MesaCard, mesaState } from './MesaCard';

export type MesaFilter = 'all' | 'files' | 'needs' | 'single' | 'mixin' | 'council';
const FILTERS: MesaFilter[] = ['all', 'files', 'needs', 'single', 'mixin', 'council'];

export interface MesasFeed {
  items: ActivityItem[];
  loading: boolean;
  error: boolean;
  hasMore: boolean;
  loadingMore: boolean;
  loadMore: () => void;
  refresh: () => void;
}

function matches(item: ActivityItem, f: MesaFilter): boolean {
  if (f === 'all') return true;
  if (f === 'files') return (item.counts?.files ?? 0) > 0;
  if (f === 'needs') return mesaState(item) === 'needs' || mesaState(item) === 'failed';
  return item.mode === f;
}

type Bucket = 'today' | 'yesterday' | 'week' | 'earlier';
const BUCKETS: Bucket[] = ['today', 'yesterday', 'week', 'earlier'];

/** Hoy / Ayer / Esta semana / Antes, by local day. */
export function bucketOf(iso: string, now: Date = new Date()): Bucket {
  const d = new Date(iso);
  const day0 = new Date(now);
  day0.setHours(0, 0, 0, 0);
  const diff = Math.floor((day0.getTime() - new Date(d).setHours(0, 0, 0, 0)) / 86_400_000);
  if (diff <= 0) return 'today';
  if (diff === 1) return 'yesterday';
  if (diff < 7) return 'week';
  return 'earlier';
}

/** Arrow keys move between cards in reading order; Up/Down jump a row. */
function onGridKey(e: KeyboardEvent<HTMLElement>) {
  const keys = ['ArrowRight', 'ArrowLeft', 'ArrowDown', 'ArrowUp', 'Home', 'End'];
  if (!keys.includes(e.key)) return;
  const root = e.currentTarget;
  const cards = Array.from(root.querySelectorAll<HTMLElement>('[data-mesa-card]'));
  const idx = cards.findIndex((el) => el === document.activeElement);
  if (idx === -1) return;
  const grid = (document.activeElement as HTMLElement).closest('.mesas-grid');
  const cols = grid
    ? getComputedStyle(grid).gridTemplateColumns.split(' ').filter(Boolean).length || 1
    : 1;
  const step =
    e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowDown' ? cols : -cols;
  const next =
    e.key === 'Home'
      ? 0
      : e.key === 'End'
        ? cards.length - 1
        : Math.min(Math.max(idx + step, 0), cards.length - 1);
  e.preventDefault();
  cards[next]?.focus();
}

/**
 * «Tus mesas»: search (⌘K), filter chips, and every mesa as a card in a
 * responsive grid grouped by Hoy / Ayer / Esta semana / Antes. Shared by the
 * centered dialog (⌘K, «Historial») and the /mesas page.
 */
export function MesasBrowser({
  feed,
  activeId = null,
  onOpen,
  searchRef,
}: {
  feed: MesasFeed;
  activeId?: string | null;
  onOpen?: () => void;
  searchRef?: RefObject<HTMLInputElement>;
}) {
  const { t } = useTranslation();
  const actions = useConversationActions();
  const [filter, setFilter] = useState<MesaFilter>('all');
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<Set<string> | null>(null);
  const [searching, setSearching] = useState(false);

  useEffect(() => {
    const q = query.trim();
    if (!q) {
      setHits(null);
      setSearching(false);
      return;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      setSearching(true);
      searchConversations(q, 50, controller.signal)
        .then((r) => setHits(new Set(r.results.map((x) => x.id))))
        .catch(() => {})
        .finally(() => setSearching(false));
    }, 200);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [query]);

  const groups = useMemo(() => {
    const now = new Date();
    const visible = feed.items.filter((i) => matches(i, filter) && (!hits || hits.has(i.id)));
    const by = new Map<Bucket, ActivityItem[]>();
    for (const item of visible) {
      const b = bucketOf(item.updatedAt, now);
      by.set(b, [...(by.get(b) ?? []), item]);
    }
    return BUCKETS.filter((b) => by.has(b)).map((b) => ({ bucket: b, items: by.get(b)! }));
  }, [feed.items, filter, hits]);

  const empty = groups.length === 0;

  return (
    <div className="mesas-browser">
      <div className="mesas-browser__tools">
        <label className="mesas__search">
          <Icon name="search" size={16} />
          <input
            ref={searchRef}
            type="search"
            role="searchbox"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t('search.placeholder')}
            aria-label={t('search.aria')}
            data-history-search=""
          />
          {searching ? (
            <span className="rt-spinner" aria-hidden />
          ) : (
            <kbd className="kbd" aria-hidden>
              {getShortcutLabel('search')}
            </kbd>
          )}
        </label>
        <div className="mesa-filters" role="radiogroup" aria-label={t('app.mesas.filters')}>
          {FILTERS.map((f) => (
            <button
              key={f}
              type="button"
              role="radio"
              aria-checked={filter === f}
              className="mesa-filter"
              onClick={() => setFilter(f)}
            >
              {f === 'single' || f === 'mixin' || f === 'council'
                ? t(`app.mode.${f}`)
                : t(`app.mesas.filter.${f}`)}
            </button>
          ))}
        </div>
      </div>

      <div className="mesas-browser__body" onKeyDown={onGridKey} aria-live="polite">
        {feed.loading && feed.items.length === 0 ? (
          <div className="mesas-grid" aria-busy="true">
            {[0, 1, 2, 3, 4, 5].map((i) => (
              <div key={i} className="mesa-card mesa-card--skeleton animate-shimmer" />
            ))}
          </div>
        ) : feed.error && feed.items.length === 0 ? (
          <div role="alert" className="mesas__empty">
            <p>{t('app.history.loadError')}</p>
            <button type="button" className="link-btn" onClick={feed.refresh}>
              {t('tasks.retry')}
            </button>
          </div>
        ) : empty ? (
          <p className="mesas__empty">
            {feed.items.length === 0 ? t('app.history.empty') : t('app.mesas.noMatch')}
          </p>
        ) : (
          groups.map((g) => (
            <section key={g.bucket} className="mesas-group" aria-labelledby={`mg-${g.bucket}`}>
              <h3 id={`mg-${g.bucket}`} className="mesas__h">
                {t(`app.mesas.when.${g.bucket}`)}
                <span className="mesa__n tnum">{g.items.length}</span>
              </h3>
              <ul className="mesas-grid">
                {g.items.map((item, i) => {
                  const title = item.title || t('shell.newChat');
                  return (
                    <li
                      key={item.id}
                      className="mesas-grid__cell"
                      style={{ ['--i' as string]: Math.min(i, 12) }}
                    >
                      <MesaCard item={item} current={item.id === activeId} onOpen={onOpen} />
                      <span className="mesa-card__actions">
                        <button
                          type="button"
                          className="icon-btn icon-btn--sm"
                          aria-label={t('shell.renameConversation', { title })}
                          title={t('app.thread.rename')}
                          onClick={() => {
                            onOpen?.();
                            actions.rename(item.id, title);
                          }}
                        >
                          <Icon name="pencil" size={14} />
                        </button>
                        <button
                          type="button"
                          className="icon-btn icon-btn--sm"
                          aria-label={t('shell.deleteConversation', { title })}
                          title={t('app.thread.delete')}
                          onClick={() => {
                            onOpen?.();
                            actions.remove(item.id, title);
                          }}
                        >
                          <Icon name="trash" size={14} />
                        </button>
                      </span>
                    </li>
                  );
                })}
              </ul>
            </section>
          ))
        )}
        {feed.hasMore && !empty && (
          <button
            type="button"
            className="btn-ghost mesas__more"
            onClick={feed.loadMore}
            disabled={feed.loadingMore}
          >
            {feed.loadingMore ? t('shell.loading') : t('app.history.loadMore')}
          </button>
        )}
      </div>
    </div>
  );
}
