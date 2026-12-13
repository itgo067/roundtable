import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useMemory, type MemoryItem } from '../hooks/useMemory';
import { SectionHead } from './settings/SectionHead';
import { Icon } from './ui/Icon';

function parseTags(value: string): string[] {
  return value
    .split(',')
    .map((tag) => tag.trim())
    .filter(Boolean);
}

export function MemorySettingsSection({
  headingId = 'memory-settings-title',
}: {
  headingId?: string;
}) {
  const { t } = useTranslation();
  const {
    memories,
    loading,
    error,
    saving,
    deletingId,
    memoryEnabled,
    setMemoryEnabled,
    createMemory,
    updateMemory,
    deleteMemory,
    refetch,
  } = useMemory();
  const [editingId, setEditingId] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [content, setContent] = useState('');
  const [tags, setTags] = useState('');

  const openCreate = () => {
    setEditingId(null);
    setContent('');
    setTags('');
    setShowForm(true);
  };

  const openEdit = (memory: MemoryItem) => {
    setEditingId(memory.id);
    setContent(memory.content);
    setTags(memory.tags.join(', '));
    setShowForm(true);
  };

  const closeForm = () => {
    setShowForm(false);
    setEditingId(null);
    setContent('');
    setTags('');
  };

  const saveMemory = async () => {
    const cleanContent = content.trim();
    if (!cleanContent) return;

    try {
      if (editingId) {
        await updateMemory(editingId, cleanContent, parseTags(tags));
      } else {
        await createMemory(cleanContent, parseTags(tags));
      }
      closeForm();
    } catch {
      // The hook publishes the actionable error and the form remains open.
    }
  };

  return (
    <section aria-labelledby={headingId}>
      <SectionHead
        id={headingId}
        title={t('settings.tabs.memory')}
        description={t('settings.memory.sectionDesc')}
      />

      <div className="panel settings-block">
        <div className="row">
          <div className="row__main">
            <p className="row__title" id={`${headingId}-switch`}>
              {t('settings.memory.title')}
            </p>
            <p className="row__meta">{t('settings.memory.subtitle')}</p>
          </div>
          <button
            type="button"
            role="switch"
            aria-labelledby={`${headingId}-switch`}
            aria-checked={memoryEnabled}
            onClick={() => setMemoryEnabled(!memoryEnabled)}
            className="switch"
          />
        </div>
      </div>

      <SectionHead
        level={3}
        title={t('settings.memory.listTitle')}
        description={t('settings.memory.listSub')}
        actions={
          !showForm || editingId ? (
            <button type="button" onClick={openCreate} className="btn-secondary">
              <Icon name="plus" size={16} />
              {t('settings.memory.add')}
            </button>
          ) : null
        }
      />

      {showForm && (
        <form
          className="panel panel--pad settings-block settings-form"
          data-tone="accent"
          onSubmit={(event) => {
            event.preventDefault();
            void saveMemory();
          }}
        >
          <div className="field">
            <label htmlFor="memory-content" className="field__label">
              {t('settings.memory.content')}
            </label>
            <textarea
              id="memory-content"
              value={content}
              onChange={(event) => setContent(event.target.value)}
              rows={3}
              maxLength={2_000}
              className="input settings-textarea"
              autoFocus
            />
          </div>
          <div className="field">
            <label htmlFor="memory-tags" className="field__label">
              {t('settings.memory.tags')}
            </label>
            <input
              id="memory-tags"
              value={tags}
              onChange={(event) => setTags(event.target.value)}
              placeholder={t('settings.memory.tagsPlaceholder')}
              className="input"
            />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button type="submit" disabled={saving || !content.trim()} className="btn-primary">
              {saving
                ? t('settings.memory.saving')
                : editingId
                  ? t('settings.memory.saveChanges')
                  : t('settings.memory.save')}
            </button>
            <button type="button" disabled={saving} onClick={closeForm} className="btn-ghost">
              {t('settings.memory.cancel')}
            </button>
          </div>
        </form>
      )}

      {error && (
        <div role="alert" className="notice settings-block" data-tone="danger">
          <span>{error}</span>
          <button type="button" onClick={refetch} className="link-btn">
            {t('settings.memory.retry')}
          </button>
        </div>
      )}

      {loading ? (
        <p role="status" aria-live="polite" className="row__meta">
          {t('settings.memory.loading')}
        </p>
      ) : memories.length === 0 ? (
        <div className="empty">
          <p className="empty__title">{t('settings.memory.empty')}</p>
          <p className="empty__body">{t('settings.memory.emptySub')}</p>
        </div>
      ) : (
        <ul className="panel rows" aria-label={t('settings.memory.listTitle')}>
          {memories.map((memory) => (
            <li key={memory.id} className="row memory-row">
              <div className="row__main">
                <p className="memory-row__text">{memory.content}</p>
                {memory.tags.length > 0 && (
                  <div className="memory-row__tags">
                    {memory.tags.map((tag) => (
                      <span key={tag} className="chip">
                        {tag}
                      </span>
                    ))}
                  </div>
                )}
              </div>
              <div className="row__actions">
                <button
                  type="button"
                  aria-label={t('settings.memory.editAria')}
                  onClick={() => openEdit(memory)}
                  className="icon-btn"
                  title={t('settings.memory.edit')}
                >
                  <Icon name="pencil" size={16} />
                </button>
                <button
                  type="button"
                  aria-label={t('settings.memory.deleteAria')}
                  disabled={deletingId === memory.id}
                  onClick={() => void deleteMemory(memory.id).catch(() => undefined)}
                  className="icon-btn"
                  data-tone="danger"
                  title={
                    deletingId === memory.id
                      ? t('settings.memory.deleting')
                      : t('settings.memory.delete')
                  }
                >
                  <Icon name="trash" size={16} />
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
