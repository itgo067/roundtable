import { useEffect, useState } from 'react';
import { Outlet, useNavigate, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { StreamingContext } from '../lib/streaming-context';
import { NEW_CHAT_EVENT } from '../lib/chat-page-helpers';
import { ConversationActionsContext } from '../lib/conversation-actions';
import { bindThemeToUser } from '../lib/theme';
import { repairTitles } from '../lib/mesa-titles';
import { useAuthSession } from '../hooks/useAuthSession';
import { useProfile } from '../hooks/useProfile';
import { useConversations } from '../hooks/useConversations';
import { useConversationFeed } from '../hooks/useConversationFeed';
import { useStreamingGuard } from '../hooks/useStreamingGuard';
import { ConfirmDeleteModal } from './ConfirmDeleteModal';
import { RenameModal } from './RenameModal';
import { KeyboardShortcutsController, SHORTCUT_SEARCH_EVENT } from './KeyboardShortcutsController';
import { ComposerFocusProvider } from '../lib/composer-focus';
import { TopBar } from './shell/TopBar';
import { MesasDialog } from './shell/MesasDialog';
import { onNotificationOpen } from '../lib/push';
import { OpenMesasProvider } from '../hooks/useOpenMesas';
import { MesasOverview } from './mesa/MesasOverview';

/**
 * App shell: no sidebar. A minimal top bar (logo; «Historial», one bell and
 * the avatar on the right) over a single canvas. The page (a conversation,
 * which is also the home, or Ajustes, Pendientes, Uso, Admin) renders in
 * <main>. «Tus mesas» opens as a centered dialog on demand («Historial» or ⌘K).
 */
export default function Layout() {
  const navigate = useNavigate();
  const params = useParams<{ conversationId?: string }>();
  const activeConversationId = params.conversationId ?? null;
  const { t } = useTranslation();

  const { token, userName, handleLogout } = useAuthSession();
  const { profile } = useProfile();
  const { streaming, setStreaming, confirmLeaveIfStreaming } = useStreamingGuard();
  const feed = useConversationFeed({ enabled: Boolean(token) });
  const [historyOpen, setHistoryOpen] = useState(false);
  const {
    pendingDelete,
    setPendingDelete,
    deleting,
    handleDeleteConfirmed,
    pendingRename,
    setPendingRename,
    renameValue,
    setRenameValue,
    renaming,
    regeneratingTitle,
    openRename,
    handleRenameConfirmed,
    handleRegenerateTitle,
  } = useConversations(activeConversationId);

  // A browser notification clicked while a tab is open: the service worker
  // focuses this tab and hands over the id (see lib/push.ts, public/sw.js).
  useEffect(
    () => onNotificationOpen((id) => navigate(`/tasks?n=${encodeURIComponent(id)}`)),
    [navigate]
  );

  // The theme choice belongs to the account, not the browser.
  const userKey = profile?.id ?? null;
  useEffect(() => {
    bindThemeToUser(userKey);
  }, [userKey]);

  // Mesas still titled with their raw first prompt get a real title.
  useEffect(() => {
    if (!token || feed.items.length === 0) return;
    void repairTitles(feed.items).then((changed) => {
      if (changed) void feed.refresh();
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, feed.items]);

  // ⌘K / Ctrl+K opens «Historial» with its search focused.
  useEffect(() => {
    const open = () => setHistoryOpen(true);
    window.addEventListener(SHORTCUT_SEARCH_EVENT, open);
    return () => window.removeEventListener(SHORTCUT_SEARCH_EVENT, open);
  }, []);

  /** Logo / «Nueva conversación»: a fresh canvas. */
  const newChat = () => {
    if (!confirmLeaveIfStreaming()) return;
    const newChatAt = Date.now();
    window.dispatchEvent(new CustomEvent(NEW_CHAT_EVENT, { detail: { newChatAt } }));
    navigate('/', { state: { newChatAt } });
  };

  return (
    <ComposerFocusProvider>
      <OpenMesasProvider
        userId={token ? userKey : null}
        activeId={activeConversationId}
        feed={feed.items}
        onNewMesa={newChat}
        confirmLeave={confirmLeaveIfStreaming}
      >
        <ConversationActionsContext.Provider
          value={{ rename: openRename, remove: (id, title) => setPendingDelete({ id, title }) }}
        >
          <div className="app-shell">
            <a href="#main" className="skip-link">
              {t('app.skipToContent')}
            </a>
            <KeyboardShortcutsController />
            {token && (
              <TopBar
                onHome={newChat}
                onOpenHistory={() => setHistoryOpen(true)}
                historyOpen={historyOpen}
                feedItems={feed.items}
                userName={userName}
                displayName={profile?.displayName ?? null}
                onLogout={handleLogout}
              />
            )}

            <main id="main" className="app-main" tabIndex={-1}>
              <StreamingContext.Provider value={{ streaming, setStreaming }}>
                <Outlet />
              </StreamingContext.Provider>
            </main>

            <MesasOverview feed={feed.items} />

            <MesasDialog
              open={historyOpen}
              onClose={() => setHistoryOpen(false)}
              feed={{
                ...feed,
                loadMore: () => void feed.loadMore(),
                refresh: () => void feed.refresh(),
              }}
              activeId={activeConversationId}
              onNewChat={newChat}
            />

            {pendingDelete && (
              <ConfirmDeleteModal
                title={pendingDelete.title}
                deleting={deleting}
                onCancel={() => setPendingDelete(null)}
                onConfirm={handleDeleteConfirmed}
              />
            )}
            {pendingRename && (
              <RenameModal
                renameValue={renameValue}
                renaming={renaming}
                regeneratingTitle={regeneratingTitle}
                onChange={setRenameValue}
                onCancel={() => setPendingRename(null)}
                onConfirm={handleRenameConfirmed}
                onRegenerateTitle={handleRegenerateTitle}
              />
            )}
          </div>
        </ConversationActionsContext.Provider>
      </OpenMesasProvider>
    </ComposerFocusProvider>
  );
}
