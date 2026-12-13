import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { assistantApi, type TaskItem, type TaskListItem } from '../../lib/assistant-api';
import { Icon } from '../ui/Icon';
import {
  EmptyState,
  ListSkeleton,
  LoadError,
  QuickAdd,
  TaskRow,
  useDraft,
  useUndoableDelete,
} from './shared';

/**
 * «Listas»: named lists («Compras», «Lecturas»…). Each list opens to its
 * items (checkable) with an «add item» field; lists can be created and
 * deleted (with a confirmation).
 */

function ListCard({ list, onChanged }: { list: TaskListItem; onChanged: () => void }) {
  const { t } = useTranslation();
  const ids = useId();
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<TaskItem[] | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const deleteRef = useRef<HTMLButtonElement>(null);
  const keepRef = useRef<HTMLButtonElement>(null);

  const loadItems = useCallback(() => {
    setFailed(null);
    assistantApi
      .tasks({ listId: list.id, status: 'all' })
      .then((r) => setItems(r.items))
      .catch(() => setFailed('load'));
  }, [list.id]);

  const { hidden, remove: removeItem, bar } = useUndoableDelete<TaskItem>({
    commit: (x) => assistantApi.deleteTask(x.id),
    onCommitted: (x) => {
      setItems((prev) => prev?.filter((y) => y.id !== x.id) ?? prev);
      onChanged();
    },
    label: (x) => x.title,
  });

  // The confirmation takes focus (its safe choice); closing it returns focus to the trash button.
  useEffect(() => {
    if (confirm) keepRef.current?.focus();
  }, [confirm]);
  useEffect(() => {
    if (open && items === null) loadItems();
  }, [open, items, loadItems]);

  const remove = async () => {
    setFailed(null);
    try {
      await assistantApi.deleteList(list.id);
      onChanged();
    } catch {
      setConfirm(false);
      setFailed('delete');
    }
  };
  const keep = () => {
    setConfirm(false);
    deleteRef.current?.focus();
  };

  return (
    <li className="panel ag-list" data-open={open || undefined}>
      <div className="ag-list__head">
        <button
          type="button"
          className="ag-list__toggle"
          aria-expanded={open}
          aria-controls={`${ids}-items`}
          aria-label={t('agenda.lists.open', { name: list.name })}
          onClick={() => setOpen(!open)}
        >
          <Icon name={open ? 'chevron-down' : 'chevron-right'} size={16} />
          <span className="ag-list__name">{list.name}</span>
          <span className="ag-list__count tnum">
            {t('agenda.tasks.count', { count: list.pending })}
            {list.done > 0 && ` · ${t('agenda.lists.doneCount', { count: list.done })}`}
          </span>
        </button>
        <button
          ref={deleteRef}
          type="button"
          className="icon-btn icon-btn--sm"
          aria-expanded={confirm}
          aria-label={t('agenda.lists.deleteAria', { name: list.name })}
          title={t('agenda.lists.delete')}
          onClick={() => setConfirm(true)}
        >
          <Icon name="trash" size={15} />
        </button>
      </div>
      {confirm && (
        <div
          role="alertdialog"
          aria-labelledby={`${ids}-q`}
          className="ag-confirm"
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.stopPropagation();
              keep();
            }
          }}
        >
          <p id={`${ids}-q`}>{t('agenda.lists.confirmDelete', { name: list.name })}</p>
          <div className="ag-confirm__row">
            <button ref={keepRef} type="button" className="btn-ghost btn-sm" onClick={keep}>
              {t('agenda.keep')}
            </button>
            <button type="button" className="btn-danger btn-sm" onClick={() => void remove()}>
              {t('agenda.lists.confirmYes')}
            </button>
          </div>
        </div>
      )}
      {failed && (
        <p role="alert" className="field__error ag-list__error">
          {failed === 'delete'
            ? t('agenda.lists.deleteFailed')
            : t('tasks.loadError')}
          {failed === 'load' && (
            <button type="button" className="link-btn" onClick={loadItems}>
              {t('tasks.retry')}
            </button>
          )}
        </p>
      )}
      {open && (
        <div id={`${ids}-items`} className="ag-list__body">
          {items === null ? (
            failed === 'load' ? null : <ListSkeleton />
          ) : items.filter((x) => !hidden.has(x.id)).length === 0 ? (
            <p className="ag-day__empty">{t('agenda.lists.emptyList')}</p>
          ) : (
            <ul className="rows">
              {items
                .filter((x) => !hidden.has(x.id))
                .map((task) => (
                  <TaskRow
                    key={task.id}
                    task={task}
                    onChange={() => onChanged()}
                    onDelete={removeItem}
                  />
                ))}
            </ul>
          )}
          {bar}
          <QuickAdd
            label={t('agenda.lists.addItem', { name: list.name })}
            placeholder={t('agenda.lists.addItemPlaceholder')}
            submitLabel={t('agenda.tasks.addShort')}
            onAdd={async (title) => {
              await assistantApi.addTasks({ items: [{ title }], list: list.name });
              loadItems();
              onChanged();
            }}
          />
        </div>
      )}
    </li>
  );
}

export function ListsPanel() {
  const { t } = useTranslation();
  const draft = useDraft();
  const ids = useId();
  const [lists, setLists] = useState<TaskListItem[] | null>(null);
  const [error, setError] = useState(false);
  const [createFailed, setCreateFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState('');

  const load = useCallback(() => {
    setError(false);
    assistantApi
      .lists()
      .then((r) => setLists(r.lists))
      .catch(() => setError(true));
  }, []);
  useEffect(load, [load]);

  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || busy) return;
    setBusy(true);
    setCreateFailed(false);
    try {
      await assistantApi.createList(name.trim());
      setName('');
      load();
    } catch {
      setCreateFailed(true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="ag-lists">
      <form className="ag-add" onSubmit={(e) => void create(e)} aria-labelledby={`${ids}-l`}>
        <label id={`${ids}-l`} htmlFor={`${ids}-n`} className="sr-only">
          {t('agenda.lists.new')}
        </label>
        <input
          id={`${ids}-n`}
          className="input"
          value={name}
          maxLength={80}
          placeholder={t('agenda.lists.newPlaceholder')}
          aria-invalid={createFailed || undefined}
          aria-describedby={createFailed ? `${ids}-e` : undefined}
          onChange={(e) => setName(e.target.value)}
        />
        <button
          type="submit"
          className="btn-secondary"
          disabled={!name.trim() || busy}
          aria-busy={busy || undefined}
        >
          <Icon name="plus" size={16} />
          <span className="ag-add__label">{t('agenda.lists.create')}</span>
        </button>
        {createFailed && (
          <p id={`${ids}-e`} role="alert" className="field__error ag-add__error">
            {t('agenda.lists.createFailed')}
          </p>
        )}
      </form>
      {error ? (
        <LoadError message={t('tasks.loadError')} onRetry={load} />
      ) : lists === null ? (
        <ListSkeleton />
      ) : lists.length === 0 ? (
        <EmptyState
          title={t('agenda.lists.emptyTitle')}
          hint={t('agenda.lists.emptyHint')}
          onAsk={() => draft(t('agenda.lists.emptyDraft'))}
        />
      ) : (
        <ul className="ag-lists__grid">
          {lists.map((list) => (
            <ListCard key={list.id} list={list} onChanged={load} />
          ))}
        </ul>
      )}
    </div>
  );
}
