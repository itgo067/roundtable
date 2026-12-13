import { useCallback, useEffect, useRef, useState } from 'react';
import { fetchActivity, type ActivityItem } from '../lib/conversation-feed';

const POLL_RUNNING_MS = 4_000;
const POLL_IDLE_MS = 60_000;

/**
 * Loads the conversation feed (GET /conversations/activity) and keeps it fresh:
 * refetches on `conversation:updated`, on window focus, and polls faster
 * while any entry is running or waiting on the user.
 */
export function useConversationFeed({
  live = false,
  enabled = true,
}: { live?: boolean; enabled?: boolean } = {}) {
  const [items, setItems] = useState<ActivityItem[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState(false);
  const extraRef = useRef<ActivityItem[]>([]);

  const refresh = useCallback(async () => {
    try {
      const res = await fetchActivity();
      // Keep older pages the user already loaded; the first page replaces itself.
      const firstIds = new Set(res.items.map((i) => i.id));
      setItems([...res.items, ...extraRef.current.filter((i) => !firstIds.has(i.id))]);
      if (extraRef.current.length === 0) setCursor(res.nextCursor);
      setError(false);
    } catch {
      setError(true);
    } finally {
      setLoading(false);
    }
  }, []);

  const loadMore = useCallback(async () => {
    if (!cursor || loadingMore) return;
    setLoadingMore(true);
    try {
      const res = await fetchActivity(cursor);
      extraRef.current = [...extraRef.current, ...res.items];
      setItems((prev) => {
        const known = new Set(prev.map((i) => i.id));
        return [...prev, ...res.items.filter((i) => !known.has(i.id))];
      });
      setCursor(res.nextCursor);
    } catch {
      setError(true);
    } finally {
      setLoadingMore(false);
    }
  }, [cursor, loadingMore]);

  useEffect(() => {
    if (!enabled) return;
    void refresh();
    const onUpdate = () => void refresh();
    window.addEventListener('conversation:updated', onUpdate);
    window.addEventListener('focus', onUpdate);
    return () => {
      window.removeEventListener('conversation:updated', onUpdate);
      window.removeEventListener('focus', onUpdate);
    };
  }, [refresh, enabled]);

  const busy = live || items.some((i) => i.running || i.needs?.kind === 'approval');
  useEffect(() => {
    if (!enabled) return;
    const timer = window.setInterval(() => void refresh(), busy ? POLL_RUNNING_MS : POLL_IDLE_MS);
    return () => window.clearInterval(timer);
  }, [busy, refresh, enabled]);

  return { items, loading, loadingMore, error, hasMore: Boolean(cursor), refresh, loadMore };
}
