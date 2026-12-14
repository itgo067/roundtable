import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { apiDelete, apiPatch, apiPost } from '../lib/api-client';

/**
 * Owns every mutation on a conversation: soft-delete, rename and AI re-title,
 * with their modal-pending state, so Layout only wires presentation. After a
 * change it dispatches `conversation:updated` (the history feed refetches).
 *
 * @param activeConversationId the open conversation, used to navigate home when
 *   the currently-open conversation is deleted.
 */
export function useConversations(activeConversationId: string | null) {
  const navigate = useNavigate();

  // Soft-delete confirmation: holds the conversation pending deletion (or null).
  const [pendingDelete, setPendingDelete] = useState<{ id: string; title: string } | null>(null);
  const [deleting, setDeleting] = useState(false);
  // Rename: holds the conversation being renamed (or null) + the draft title.
  const [pendingRename, setPendingRename] = useState<{ id: string; title: string } | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [renaming, setRenaming] = useState(false);
  const [regeneratingTitle, setRegeneratingTitle] = useState(false);

  // The history feed and the open conversation listen to this event.
  const notifyUpdated = () => window.dispatchEvent(new CustomEvent('conversation:updated'));

  const handleDeleteConfirmed = async () => {
    if (!pendingDelete) return;
    setDeleting(true);
    try {
      await apiDelete(`/conversations/${pendingDelete.id}`);
      notifyUpdated();
      // If the deleted conversation is open, leave it.
      if (activeConversationId === pendingDelete.id) navigate('/');
      setPendingDelete(null);
    } catch {
      // Keep the dialog open so the user can retry; deletion just didn't happen.
    } finally {
      setDeleting(false);
    }
  };

  const openRename = (id: string, title: string) => {
    setPendingRename({ id, title });
    setRenameValue(title);
  };

  const handleRenameConfirmed = async () => {
    if (!pendingRename) return;
    const title = renameValue.trim();
    if (!title || title === pendingRename.title) {
      setPendingRename(null);
      return;
    }
    setRenaming(true);
    try {
      await apiPatch(`/conversations/${pendingRename.id}`, { title });
      notifyUpdated();
      setPendingRename(null);
    } catch {
      // Keep the dialog open so the user can retry.
    } finally {
      setRenaming(false);
    }
  };

  // Ask the model to generate a fresh title for an existing conversation. Fills
  // the input so the user can still tweak/confirm it before saving. (P.3)
  const handleRegenerateTitle = async () => {
    if (!pendingRename || regeneratingTitle) return;
    setRegeneratingTitle(true);
    try {
      const { title } = await apiPost<{ title: string }>(
        `/conversations/${pendingRename.id}/retitle`,
        {}
      );
      setRenameValue(title);
      notifyUpdated();
    } catch {
      // Leave the field untouched so the user can rename manually instead.
    } finally {
      setRegeneratingTitle(false);
    }
  };

  return {
    // delete
    pendingDelete,
    setPendingDelete,
    deleting,
    handleDeleteConfirmed,
    // rename
    pendingRename,
    setPendingRename,
    renameValue,
    setRenameValue,
    renaming,
    regeneratingTitle,
    openRename,
    handleRenameConfirmed,
    handleRegenerateTitle,
  };
}
