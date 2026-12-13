import { useCallback, useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { assistantApi, type NoteItem } from '../../lib/assistant-api';
import { Icon } from '../ui/Icon';
import {
  EmptyState,
  ListSkeleton,
  LoadError,
  shortText,
  useDraft,
  useUndoableDelete,
} from './shared';

function formatDay(iso: string, lang: string): string {
  try {
    return new Intl.DateTimeFormat(lang, { day: 'numeric', month: 'short' }).format(new Date(iso));
  } catch {
    return '';
  }
}

/** «oficina #casa, wifi» → ['oficina', 'casa', 'wifi'] (lower case, no «#», unique). */
export function parseTags(value: string): string[] {
  const out: string[] = [];
  for (const raw of value.split(/[\s,]+/)) {
    const tag = raw.replace(/^#+/, '').trim().toLowerCase().slice(0, 40);
    if (tag && !out.includes(tag)) out.push(tag);
  }
  return out.slice(0, 10);
}

/** «wifi #oficina» → words «wifi» and tag «oficina». */
function parseQuery(value: string): { q?: string; tag?: string } {
  const words: string[] = [];
  let tag: string | undefined;
  for (const raw of value.trim().split(/\s+/)) {
    if (raw.startsWith('#') && raw.length > 1 && !tag) tag = raw.slice(1).toLowerCase();
    else if (raw) words.push(raw);
  }
  return { q: words.join(' ') || undefined, tag };
}

function NoteEditor({
  note,
  onSaved,
  onClose,
}: {
  note: NoteItem;
  onSaved: (n: NoteItem) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const ids = useId();
  const [content, setContent] = useState(note.content);
  const [tags, setTags] = useState((note.tags ?? []).join(' '));
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!content.trim()) return;
    setBusy(true);
    setFailed(false);
    try {
      const res = await assistantApi.updateNote(note.id, {
        content: content.trim(),
        tags: parseTags(tags),
      });
      onSaved(res.note);
      onClose();
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <form
      className="nt-edit"
      onSubmit={(e) => void save(e)}
      onKeyDown={(e) => {
        // Escape leaves the editor without saving; ⌘/Ctrl+Enter saves.
        if (e.key === 'Escape') {
          e.stopPropagation();
          onClose();
        } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
          e.preventDefault();
          void save(e);
        }
      }}
    >
      <label htmlFor={`${ids}-c`} className="field__label">
        {t('notes.content')}
      </label>
      <textarea
        id={`${ids}-c`}
        className="input nt-edit__text"
        value={content}
        maxLength={4000}
        rows={Math.min(8, Math.max(3, content.split('\n').length + 1))}
        autoFocus
        onChange={(e) => setContent(e.target.value)}
      />
      <label htmlFor={`${ids}-t`} className="field__label">
        {t('notes.tags')}
      </label>
      <input
        id={`${ids}-t`}
        className="input"
        value={tags}
        placeholder={t('notes.tagsHint')}
        onChange={(e) => setTags(e.target.value)}
      />
      {failed && (
        <p role="alert" className="field__error">
          {t('notes.saveFailed')}
        </p>
      )}
      <div className="ag-form__foot">
        <button type="button" className="btn-ghost btn-sm" onClick={onClose}>
          {t('notes.cancel')}
        </button>
        <button type="submit" className="btn-primary btn-sm" disabled={busy || !content.trim()}>
          {t('notes.save')}
        </button>
      </div>
    </form>
  );
}

/**
 * «Notas»: the user's notes. Search by words or #tag, filter by a tag, edit
 * the text and tags in place, use one in chat or delete it.
 */
export function NotesPanel() {
  const { t, i18n } = useTranslation();
  const draft = useDraft();
  const ids = useId();
  const [notes, setNotes] = useState<NoteItem[] | null>(null);
  const [error, setError] = useState(false);
  const [query, setQuery] = useState('');
  const [tag, setTag] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);

  const load = useCallback(() => {
    setError(false);
    const parsed = parseQuery(query);
    const filter = { q: parsed.q, tag: tag ?? parsed.tag };
    const req = filter.q || filter.tag ? assistantApi.searchNotes(filter) : assistantApi.notes();
    req.then((n) => setNotes(n.items)).catch(() => setError(true));
  }, [query, tag]);
  useEffect(() => {
    const timer = setTimeout(load, query ? 200 : 0);
    return () => clearTimeout(timer);
  }, [load, query]);

  // Delete with «Deshacer» instead of losing a note to one click.
  const { hidden, remove: removeNote, bar } = useUndoableDelete<NoteItem>({
    commit: (n) => assistantApi.deleteNote(n.id),
    onCommitted: (n) => setNotes((prev) => (prev ? prev.filter((x) => x.id !== n.id) : prev)),
    label: (n) => shortText(n.content),
  });
  const shown = notes?.filter((n) => !hidden.has(n.id)) ?? null;

  const filtering = Boolean(query.trim() || tag);

  return (
    <div className="nt">
      <div className="ag-add nt__bar">
        <label htmlFor={`${ids}-q`} className="sr-only">
          {t('notes.search')}
        </label>
        <input
          id={`${ids}-q`}
          type="search"
          className="input"
          value={query}
          placeholder={t('notes.searchPlaceholder')}
          onChange={(e) => setQuery(e.target.value)}
        />
        {tag && (
          <button
            type="button"
            className="chip chip--tag nt__active"
            aria-label={t('notes.clearTag', { tag })}
            onClick={() => setTag(null)}
          >
            #{tag}
            <Icon name="x" size={12} />
          </button>
        )}
      </div>
      {error && <LoadError message={t('tasks.loadError')} onRetry={load} />}
      {shown === null ? (
        !error && <ListSkeleton />
      ) : shown.length === 0 ? (
        filtering ? (
          <div className="ag-nomatch">
            <p className="ag-day__empty">{t('notes.noMatch')}</p>
            <button
              type="button"
              className="link-btn"
              onClick={() => {
                setQuery('');
                setTag(null);
              }}
            >
              {t('app.mesas.clear')}
            </button>
          </div>
        ) : (
          <EmptyState
            title={t('tasks.empty.notesTitle')}
            hint={t('tasks.empty.notesHint')}
            onAsk={() => draft(t('tasks.empty.notesDraft'))}
          />
        )
      ) : (
        <ul className="panel rows">
          {shown.map((n) =>
            editing === n.id ? (
              <li key={n.id} className="row task-row nt-row--editing">
                <NoteEditor
                  note={n}
                  onSaved={(next) =>
                    setNotes((prev) => prev?.map((x) => (x.id === next.id ? next : x)) ?? prev)
                  }
                  onClose={() => {
                    setEditing(null);
                    // Back to the pencil of the same note, for the keyboard.
                    requestAnimationFrame(() =>
                      document
                        .querySelector<HTMLElement>(`[data-note-edit="${n.id.replace(/["\\]/g, '')}"]`)
                        ?.focus()
                    );
                  }}
                />
              </li>
            ) : (
              <li key={n.id} className="row task-row">
                <div className="row__main">
                  <p className="task-row__text task-row__text--note">{n.content}</p>
                  <p className="row__meta task-row__meta">
                    <span className="tnum">{formatDay(n.createdAt, i18n.language)}</span>
                    {n.updatedAt && n.updatedAt.slice(0, 16) !== n.createdAt.slice(0, 16) && (
                      <span>{t('notes.edited')}</span>
                    )}
                    {n.reminderId && (
                      <span className="task-row__flag">
                        <Icon name="clock" size={13} />
                        {t('tasks.withReminder')}
                      </span>
                    )}
                    {(n.tags ?? []).map((tg) => (
                      <button
                        key={tg}
                        type="button"
                        className="chip chip--tag"
                        aria-label={t('notes.filterTag', { tag: tg })}
                        aria-pressed={tag === tg}
                        onClick={() => setTag(tag === tg ? null : tg)}
                      >
                        #{tg}
                      </button>
                    ))}
                  </p>
                </div>
                <div className="row__actions">
                  <button
                    type="button"
                    className="icon-btn icon-btn--sm"
                    aria-label={t('notes.editAria', { text: n.content.slice(0, 40) })}
                    title={t('notes.edit')}
                    data-note-edit={n.id}
                    onClick={() => setEditing(n.id)}
                  >
                    <Icon name="pencil" size={15} />
                  </button>
                  <button
                    type="button"
                    className="btn-ghost btn-sm"
                    aria-label={t('tasks.actions.discussAria', { text: n.content.slice(0, 40) })}
                    onClick={() =>
                      draft(t('tasks.actions.noteDraft', { text: n.content.slice(0, 80) }))
                    }
                  >
                    {t('tasks.actions.discuss')}
                  </button>
                  <button
                    type="button"
                    className="icon-btn icon-btn--sm"
                    aria-label={t('notes.deleteAria', { text: n.content.slice(0, 40) })}
                    title={t('notes.delete')}
                    onClick={() => removeNote(n)}
                  >
                    <Icon name="trash" size={15} />
                  </button>
                </div>
              </li>
            )
          )}
        </ul>
      )}
      {bar}
    </div>
  );
}
