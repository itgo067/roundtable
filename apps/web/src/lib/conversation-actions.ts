import { createContext, useContext } from 'react';

/**
 * Rename / delete for a conversation, provided by the app shell (which owns the
 * confirmation dialogs) to the thread header and activity entries.
 */
export interface ConversationActions {
  rename: (id: string, title: string) => void;
  remove: (id: string, title: string) => void;
}

export const ConversationActionsContext = createContext<ConversationActions>({
  rename: () => {},
  remove: () => {},
});

export function useConversationActions(): ConversationActions {
  return useContext(ConversationActionsContext);
}
