import type { ConnectorLogoSource } from '../components/connectors/ConnectorLogo';
import type { DirectoryCategory } from '../components/connectors/directory-categories';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiGet, apiPost } from '../lib/api-client';
import { friendlyError } from '../lib/settings-errors';
import { storage } from '../lib/storage';

export type { DirectoryCategory };

export interface DirectoryEntryView {
  id: string;
  name: string;
  mark: string;
  /** Logo from the API (registry entries); curated ones resolve locally. */
  logo?: ConnectorLogoSource | null;
  category: DirectoryCategory;
  /** Registry entries only have English text (`es` empty): the UI falls back to it. */
  description: { es: string; en: string };
  url: string;
  docs: string;
  adminApproval: boolean;
  /** Hand-curated list or the official MCP Registry sync. */
  source?: 'curated' | 'registry';
  /** Registry entries: who runs the server (its domain). */
  publisher?: string;
  /** 'none' = no sign-in (connects without a popup). */
  auth?: 'oauth' | 'none';
  serverId: string | null;
  toolCount: number;
  enabledToolCount: number;
  lastError: string | null;
}

interface DirectoryResponse {
  entries: DirectoryEntryView[];
  total?: number;
  categories?: Record<string, number>;
  unlisted?: string[];
}

/** Entries per page («Mostrar más» loads the next one). */
export const DIRECTORY_PAGE = 48;
const SEARCH_DEBOUNCE_MS = 250;

/** What the OAuth popup posts back (apps/api/src/routes/mcp-oauth.ts#popupHtml). */
type PopupMessage =
  | { type: 'mcp-oauth'; ok: true; serverId: string; name: string }
  | { type: 'mcp-oauth'; ok: false; error: string };

export type ConnectTarget =
  | { catalogId: string }
  | { url: string; name: string }
  | { serverId: string };

/** `POST /mcp/oauth/start`: a popup URL, or `connected` for servers without sign-in. */
type StartResponse =
  | { authorizationUrl: string; connected?: undefined }
  | { connected: true; serverId: string; name: string };

const POPUP_FEATURES = 'width=560,height=720,scrollbars=yes,resizable=yes';
const POPUP_TIMEOUT_MS = 10 * 60_000;

function message(err: unknown, fallback: string): string {
  return friendlyError(err, fallback);
}

function directoryPath(query: string, category: string, offset: number, limit: number): string {
  const params = new URLSearchParams();
  if (query.trim()) params.set('q', query.trim());
  if (category) params.set('category', category);
  if (offset) params.set('offset', String(offset));
  params.set('limit', String(limit));
  return `/mcp/directory?${params.toString()}`;
}

/**
 * The connectors directory and «Conectar»: OAuth in a popup, no keys. The
 * popup is opened synchronously on the click (so browsers do not block it),
 * then pointed at the authorization URL the API returns. The result arrives
 * by postMessage from our own origin; closing the popup also refreshes.
 *
 * The directory can hold hundreds of entries (curated + MCP Registry), so
 * search, the category filter and paging happen on the API: `setQuery`
 * (debounced), `setCategory` and `loadMore`.
 */
export function useConnectorDirectory(onConnected?: () => void) {
  const { t } = useTranslation();
  const [entries, setEntries] = useState<DirectoryEntryView[]>([]);
  const [total, setTotal] = useState(0);
  const [categories, setCategories] = useState<Record<string, number>>({});
  const [unlisted, setUnlisted] = useState<string[]>([]);
  const [query, setQueryState] = useState('');
  const [category, setCategoryState] = useState('');
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ tone: 'ok' | 'danger'; text: string } | null>(null);
  const cleanupRef = useRef<(() => void) | null>(null);
  const onConnectedRef = useRef(onConnected);
  onConnectedRef.current = onConnected;
  const seqRef = useRef(0);
  const filtersRef = useRef({ query: '', category: '' });
  const countRef = useRef(0);
  countRef.current = entries.length;

  /** First page (or as many entries as are shown, after a connect) for the current filters. */
  const load = useCallback(
    (limit = DIRECTORY_PAGE) => {
      if (!storage.get('token')) {
        setLoading(false);
        return Promise.resolve();
      }
      const seq = ++seqRef.current;
      const { query: q, category: c } = filtersRef.current;
      setLoading(true);
      return apiGet<DirectoryResponse>(directoryPath(q, c, 0, Math.min(200, limit)))
        .then((data) => {
          if (seq !== seqRef.current) return;
          const list = Array.isArray(data?.entries) ? data.entries : [];
          setEntries(list);
          setTotal(typeof data?.total === 'number' ? data.total : list.length);
          if (data?.categories) setCategories(data.categories);
          setUnlisted(Array.isArray(data?.unlisted) ? data.unlisted : []);
          setError(null);
        })
        .catch((err) => {
          if (seq === seqRef.current) {
            setError(message(err, t('settings.connectors.directory.loadError')));
          }
        })
        .finally(() => {
          if (seq === seqRef.current) setLoading(false);
        });
    },
    [t]
  );

  const refetch = useCallback(() => load(Math.max(DIRECTORY_PAGE, countRef.current)), [load]);

  useEffect(() => {
    void load();
    return () => cleanupRef.current?.();
  }, [load]);

  const debounceRef = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (debounceRef.current) window.clearTimeout(debounceRef.current);
    },
    []
  );

  const setQuery = useCallback(
    (value: string) => {
      setQueryState(value);
      filtersRef.current = { ...filtersRef.current, query: value };
      if (debounceRef.current) window.clearTimeout(debounceRef.current);
      debounceRef.current = window.setTimeout(() => void load(), SEARCH_DEBOUNCE_MS);
    },
    [load]
  );

  const setCategory = useCallback(
    (value: string) => {
      setCategoryState(value);
      filtersRef.current = { ...filtersRef.current, category: value };
      void load();
    },
    [load]
  );

  const loadMore = useCallback(() => {
    if (!storage.get('token')) return Promise.resolve();
    const seq = seqRef.current;
    const { query: q, category: c } = filtersRef.current;
    setLoadingMore(true);
    return apiGet<DirectoryResponse>(directoryPath(q, c, countRef.current, DIRECTORY_PAGE))
      .then((data) => {
        if (seq !== seqRef.current) return;
        const more = Array.isArray(data?.entries) ? data.entries : [];
        setEntries((prev) => {
          const ids = new Set(prev.map((e) => e.id));
          return [...prev, ...more.filter((e) => !ids.has(e.id))];
        });
        if (typeof data?.total === 'number') setTotal(data.total);
      })
      .catch((err) => setError(message(err, t('settings.connectors.directory.loadError'))))
      .finally(() => setLoadingMore(false));
  }, [t]);

  const connect = useCallback(
    async (target: ConnectTarget, key: string) => {
      cleanupRef.current?.();
      setNotice(null);
      const popup = window.open('about:blank', 'r8e-connector', POPUP_FEATURES);
      if (!popup) {
        setNotice({ tone: 'danger', text: t('settings.connectors.directory.popupBlocked') });
        return;
      }
      setPending(key);
      let settled = false;
      const finish = (result: { tone: 'ok' | 'danger'; text: string } | null) => {
        if (settled) return;
        settled = true;
        cleanup();
        setPending(null);
        if (result) setNotice(result);
        void refetch();
        onConnectedRef.current?.();
      };
      const listener = (event: MessageEvent<unknown>) => {
        if (event.origin !== window.location.origin) return;
        const data = event.data as PopupMessage | undefined;
        if (!data || typeof data !== 'object' || data.type !== 'mcp-oauth') return;
        finish(
          data.ok
            ? {
                tone: 'ok',
                text: t('settings.connectors.directory.connected', { name: data.name }),
              }
            : {
                tone: 'danger',
                text: t('settings.connectors.directory.failed', { reason: data.error }),
              }
        );
      };
      const poll = window.setInterval(() => {
        if (popup.closed) finish(null);
      }, 600);
      const timeout = window.setTimeout(() => finish(null), POPUP_TIMEOUT_MS);
      const cleanup = () => {
        window.removeEventListener('message', listener);
        window.clearInterval(poll);
        window.clearTimeout(timeout);
        if (!popup.closed) popup.close();
        cleanupRef.current = null;
      };
      cleanupRef.current = cleanup;
      window.addEventListener('message', listener);
      try {
        const res = await apiPost<StartResponse>('/mcp/oauth/start', target);
        if (res.connected) {
          // No sign-in needed: the server is already saved.
          finish({
            tone: 'ok',
            text: t('settings.connectors.directory.connected', { name: res.name }),
          });
          return;
        }
        if (!/^https?:\/\//i.test(res.authorizationUrl)) throw new Error('Invalid URL');
        popup.location.href = res.authorizationUrl;
      } catch (err) {
        finish({
          tone: 'danger',
          text: message(err, t('settings.connectors.directory.startError')),
        });
      }
    },
    [refetch, t]
  );

  return {
    entries,
    total,
    categories,
    unlisted,
    query,
    category,
    setQuery,
    setCategory,
    loadMore,
    loadingMore,
    loading,
    error,
    pending,
    notice,
    dismissNotice: () => setNotice(null),
    refetch,
    connect,
  };
}

export type UseConnectorDirectory = ReturnType<typeof useConnectorDirectory>;
