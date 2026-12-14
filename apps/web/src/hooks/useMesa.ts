import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  EMPTY_MESA,
  fetchMesa,
  mergeMesa,
  mesaFromMessages,
  type MesaArtifacts,
} from '../lib/mesa';
import type { ChatMessage } from '../types/chat';

/**
 * The Mesa panel's data: the server's view of the conversation's artifacts
 * (refetched when a turn finishes or anything updates the conversation)
 * merged with what the current messages just produced, so the panel fills in
 * live. Incognito never fetches (nothing is persisted).
 */
export function useMesa(
  conversationId: string | null,
  messages: readonly ChatMessage[],
  { incognito, streaming }: { incognito: boolean; streaming: boolean }
): MesaArtifacts {
  const [server, setServer] = useState<MesaArtifacts>(EMPTY_MESA);

  const load = useCallback(() => {
    if (!conversationId || incognito) {
      setServer(EMPTY_MESA);
      return;
    }
    fetchMesa(conversationId)
      .then(setServer)
      .catch(() => {
        /* the live view still shows what this session produced */
      });
  }, [conversationId, incognito]);

  useEffect(() => {
    load();
    window.addEventListener('conversation:updated', load);
    return () => window.removeEventListener('conversation:updated', load);
  }, [load]);

  // A turn just finished: its artifacts are persisted now.
  useEffect(() => {
    if (!streaming) load();
  }, [streaming, load]);

  const live = useMemo(() => mesaFromMessages(messages), [messages]);
  return useMemo(() => mergeMesa(server, live), [server, live]);
}
