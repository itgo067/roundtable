import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { assistantApi, type ReminderItem, type TaskItem } from '../../lib/assistant-api';
import { Icon } from '../ui/Icon';
import { whenLabel } from '../../lib/agenda-format';

/** Shared rows and states of the Pendientes panels (Hoy, Agenda, Tareas, Listas, Notas). */

export type ReminderGroup = 'overdue' | 'upcoming' | 'past';

/** Opens a new mesa with the composer prefilled. */
export function useDraft() {
  const navigate = useNavigate();
  return (text: string) => navigate('/', { state: { draft: text, draftAt: Date.now() } });
}

/** Status tone of a reminder in «Historial» (the other groups already say it). */
function reminderTone(status: string) {
  if (status === 'delivered') return 'ok';
  if (status === 'failed') return 'error';
  return 'off';
}

/**
 * A reminder in Hoy. Overdue: «Posponer 10 min» and «Hecho» (the bell's own
 * actions) plus «Cambiar en el chat»; upcoming: change in chat or cancel;
 * past: its outcome as a word. The time reads in words («Mañana · 16:00»).
 */
export function ReminderRow({
  r,
  group,
  onCancel,
  onEdit,
  onSnooze,
  onDone,
  repeat,
}: {
  r: ReminderItem;
  group: ReminderGroup;
  onCancel: (r: ReminderItem) => void;
  onEdit: (r: ReminderItem) => void;
  onSnooze?: (r: ReminderItem) => void;
  onDone?: (r: ReminderItem) => void;
  repeat?: string | null;
}) {
  const { t, i18n } = useTranslation();
  return (
    <li className="row task-row" data-group={group} data-status={r.status}>
      <div className="row__main">
        <p className="task-row__text">{r.text}</p>
        <p className="row__meta task-row__meta">
          <span className="tnum" data-overdue={group === 'overdue' || undefined}>
            {whenLabel(r.dueAtLocal, i18n.language, t as never)}
          </span>
          {repeat && (
            <span className="task-row__flag">
              <Icon name="refresh" size={13} />
              {repeat}
            </span>
          )}
          {group === 'past' && (
            <span className="status" data-tone={reminderTone(r.status)}>
              {t(`tasks.status.${r.status}`, { defaultValue: r.status })}
            </span>
          )}
        </p>
      </div>
      {r.status === 'pending' && (
        <div className="row__actions">
          {group === 'overdue' && onSnooze && onDone ? (
            <>
              <button
                type="button"
                className="btn-ghost btn-sm"
                aria-label={t('tasks.reminderActions.snoozeAria', { text: r.text })}
                onClick={() => onSnooze(r)}
              >
                {t('tasks.reminderActions.snooze')}
              </button>
              <button
                type="button"
                className="btn-secondary btn-sm"
                aria-label={t('tasks.reminderActions.doneAria', { text: r.text })}
                onClick={() => onDone(r)}
              >
                <Icon name="check" size={14} />
                {t('tasks.reminderActions.done')}
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                className="btn-ghost btn-sm"
                aria-label={t('tasks.actions.editAria', { text: r.text })}
                onClick={() => onEdit(r)}
              >
                {t('tasks.actions.edit')}
              </button>
              <button
                type="button"
                className="btn-secondary btn-sm"
                aria-label={t('tasks.actions.cancelAria', { text: r.text })}
                onClick={() => onCancel(r)}
              >
                {t('tasks.actions.cancel')}
              </button>
            </>
          )}
        </div>
      )}
    </li>
  );
}

export function ListSkeleton() {
  const { t } = useTranslation();
  return (
    <div className="panel rows" aria-busy="true" role="status" aria-label={t('tasks.loading')}>
      {[72, 54, 64].map((w) => (
        <div key={w} className="row">
          <div className="row__main">
            <div className="h-3.5 rounded animate-shimmer" style={{ width: `${w}%` }} />
            <div className="mt-2 h-3 rounded animate-shimmer" style={{ width: '28%' }} />
          </div>
        </div>
      ))}
    </div>
  );
}

export function EmptyState({
  title,
  hint,
  onAsk,
}: {
  title: string;
  hint: string;
  onAsk?: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="empty">
      <p className="empty__title">{title}</p>
      <p className="empty__body">{hint}</p>
      {onAsk && (
        <div className="empty__actions">
          <button type="button" className="btn-primary" onClick={onAsk}>
            {t('tasks.actions.askInChat')}
            <Icon name="arrow-right" size={16} />
          </button>
        </div>
      )}
    </div>
  );
}

/** A failure the user can recover from, with «Reintentar» when there is something to retry. */
export function LoadError({ message, onRetry }: { message: string; onRetry?: () => void }) {
  const { t } = useTranslation();
  return (
    <div role="alert" className="notice tasks__notice" data-tone="danger">
      <span>{message}</span>
      {onRetry && (
        <button type="button" className="link-btn" onClick={onRetry}>
          {t('tasks.retry')}
        </button>
      )}
    </div>
  );
}

const UNDO_MS = 6000;

/**
 * Delete with «Deshacer» (feedback-patterns: undo over confirm for a cheap,
 * frequent action). The item hides at once; the real DELETE runs after a few
 * seconds, when another item is deleted or when the panel unmounts. «Deshacer»
 * brings it back with nothing sent. A failed DELETE brings it back too, with
 * an alert. Returns the hidden ids, `remove` and the bar to render.
 */
export function useUndoableDelete<T extends { id: string }>({
  commit,
  onCommitted,
  label,
}: {
  commit: (item: T) => Promise<unknown>;
  onCommitted: (item: T) => void;
  label: (item: T) => string;
}): { hidden: ReadonlySet<string>; remove: (item: T) => void; bar: ReactNode } {
  const { t } = useTranslation();
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set());
  const [pending, setPending] = useState<T | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const timer = useRef<number | null>(null);
  const pendingRef = useRef<T | null>(null);
  const undoRef = useRef<HTMLButtonElement>(null);
  const fns = useRef({ commit, onCommitted, label });
  fns.current = { commit, onCommitted, label };

  const unhide = (id: string) =>
    setHidden((prev) => {
      const next = new Set(prev);
      next.delete(id);
      return next;
    });

  const flush = useCallback((item: T) => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = null;
    pendingRef.current = null;
    setPending((p) => (p?.id === item.id ? null : p));
    fns.current
      .commit(item)
      .then(() => fns.current.onCommitted(item))
      .catch(() => {
        unhide(item.id);
        setFailed(fns.current.label(item));
      });
  }, []);

  const remove = (item: T) => {
    if (pendingRef.current) flush(pendingRef.current);
    setFailed(null);
    setHidden((prev) => new Set(prev).add(item.id));
    pendingRef.current = item;
    setPending(item);
    timer.current = window.setTimeout(() => flush(item), UNDO_MS);
  };

  const undo = () => {
    const item = pendingRef.current;
    if (!item) return;
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = null;
    pendingRef.current = null;
    setPending(null);
    unhide(item.id);
  };

  // The row that had focus is gone: «Deshacer» takes it, so the keyboard can undo.
  useEffect(() => {
    if (!pending) return;
    const active = document.activeElement;
    if (!active || active === document.body) undoRef.current?.focus();
  }, [pending]);

  // Leaving the panel commits what is still pending.
  useEffect(
    () => () => {
      if (pendingRef.current) flush(pendingRef.current);
    },
    [flush]
  );

  const bar =
    pending || failed ? (
      <div className="ag-undo" data-tone={failed ? 'danger' : undefined}>
        {failed ? (
          <p role="alert" className="ag-undo__text">
            {t('undo.failed', { text: failed })}
          </p>
        ) : (
          <p role="status" className="ag-undo__text">
            {t('undo.deleted', { text: fns.current.label(pending!) })}
          </p>
        )}
        {pending && !failed && (
          <button ref={undoRef} type="button" className="btn-ghost btn-sm" onClick={undo}>
            <Icon name="refresh" size={14} />
            {t('undo.undo')}
          </button>
        )}
        {failed && (
          <button
            type="button"
            className="icon-btn icon-btn--sm"
            aria-label={t('common.close')}
            onClick={() => setFailed(null)}
          >
            <Icon name="x" size={14} />
          </button>
        )}
      </div>
    ) : null;

  return { hidden, remove, bar };
}

/** A short label for an item in a message: the first 60 characters. */
export const shortText = (text: string) => (text.length > 60 ? `${text.slice(0, 59)}…` : text);

/**
 * A task with its checkbox. Optimistic: the box flips at once and rolls
 * back (with an alert) when saving fails.
 */
export function TaskRow({
  task,
  showList = false,
  gutter,
  hideDue = false,
  compact = false,
  onChange,
  onDelete,
}: {
  task: TaskItem;
  showList?: boolean;
  /** Text for the time column of the «Hoy» timeline. */
  gutter?: string;
  /** The due day is already the context (today's timeline, a day column). */
  hideDue?: boolean;
  /** One line, for narrow day columns. */
  compact?: boolean;
  onChange?: (task: TaskItem) => void;
  onDelete?: (task: TaskItem) => void;
}) {
  const { t, i18n } = useTranslation();
  const id = useId();
  const [done, setDone] = useState(task.status === 'done');
  const [failed, setFailed] = useState(false);
  const toggle = async () => {
    const next = !done;
    setDone(next);
    setFailed(false);
    try {
      const res = await assistantApi.setTaskDone(task.id, next);
      onChange?.(res.task);
    } catch {
      setDone(!next);
      setFailed(true);
    }
  };
  const due = hideDue || !task.dueLocal ? null : whenLabel(task.dueLocal, i18n.language, t as never);
  if (compact)
    return (
      <li className="chk ag-task" data-done={done || undefined}>
        <input
          id={id}
          type="checkbox"
          className="chk__box"
          checked={done}
          onChange={() => void toggle()}
          aria-label={t(done ? 'agenda.tasks.uncheck' : 'agenda.tasks.check', {
            title: task.title,
          })}
        />
        <label htmlFor={id} className="chk__text ag-task__title">
          {task.title}
        </label>
        {failed && (
          <p role="alert" className="field__error chk__error">
            {t('agenda.tasks.failed')}
          </p>
        )}
      </li>
    );
  return (
    <li
      className="row task-row ag-task"
      data-done={done || undefined}
      data-overdue={task.overdue || undefined}
    >
      {gutter !== undefined && <span className="ag-line__time tnum">{gutter}</span>}
      <input
        id={id}
        type="checkbox"
        className="chk__box"
        checked={done}
        onChange={() => void toggle()}
        aria-label={t(done ? 'agenda.tasks.uncheck' : 'agenda.tasks.check', { title: task.title })}
      />
      <div className="row__main">
        <label htmlFor={id} className="task-row__text ag-task__title">
          {task.title}
        </label>
        {(due || (showList && task.list)) && (
          <p className="row__meta task-row__meta">
            {due && (
              <span className="tnum" data-overdue={task.overdue || undefined}>
                {due}
              </span>
            )}
            {showList && task.list && (
              <span className="task-row__flag">
                <Icon name="tasks" size={13} />
                {task.list.name}
              </span>
            )}
          </p>
        )}
        {failed && (
          <p role="alert" className="field__error">
            {t('agenda.tasks.failed')}
          </p>
        )}
      </div>
      {onDelete && (
        <div className="row__actions">
          <button
            type="button"
            className="icon-btn icon-btn--sm"
            aria-label={t('agenda.tasks.delete', { title: task.title })}
            title={t('tasks.actions.delete')}
            onClick={() => onDelete(task)}
          >
            <Icon name="trash" size={15} />
          </button>
        </div>
      )}
    </li>
  );
}

/** One-line «add» form (title + optional due day). Keeps focus in the field after adding. */
export function QuickAdd({
  label,
  placeholder,
  onAdd,
  withDue = false,
  submitLabel,
}: {
  label: string;
  placeholder: string;
  onAdd: (title: string, due?: string) => Promise<void>;
  withDue?: boolean;
  /** Visible text of the button (defaults to «Agregar tarea»). */
  submitLabel?: string;
}) {
  const { t } = useTranslation();
  const ids = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [title, setTitle] = useState('');
  const [due, setDue] = useState('');
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const value = title.trim();
    if (!value || busy) return;
    setBusy(true);
    setFailed(false);
    try {
      await onAdd(value, due || undefined);
      setTitle('');
      setDue('');
      inputRef.current?.focus();
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="ag-add" onSubmit={(e) => void submit(e)} aria-label={label}>
      <label htmlFor={`${ids}-t`} className="sr-only">
        {label}
      </label>
      <input
        ref={inputRef}
        id={`${ids}-t`}
        className="input"
        value={title}
        placeholder={placeholder}
        maxLength={300}
        aria-invalid={failed || undefined}
        aria-describedby={failed ? `${ids}-e` : undefined}
        onChange={(e) => setTitle(e.target.value)}
      />
      {withDue && (
        <>
          <label htmlFor={`${ids}-d`} className="sr-only">
            {t('agenda.tasks.due')}
          </label>
          <input
            id={`${ids}-d`}
            type="date"
            className="input ag-add__date tnum"
            value={due}
            onChange={(e) => setDue(e.target.value)}
          />
        </>
      )}
      <button
        type="submit"
        className="btn-secondary"
        disabled={busy || !title.trim()}
        aria-busy={busy || undefined}
      >
        <Icon name="plus" size={16} />
        <span className="ag-add__label">{submitLabel ?? t('agenda.tasks.add')}</span>
      </button>
      {failed && (
        <p id={`${ids}-e`} role="alert" className="field__error ag-add__error">
          {t('agenda.tasks.failed')}
        </p>
      )}
    </form>
  );
}
