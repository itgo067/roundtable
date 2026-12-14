import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { assistantApi, type TaskItem } from '../../lib/assistant-api';
import { localDayKey } from '../../lib/agenda-format';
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
 * «Tareas»: every pending task grouped by when it is due (overdue, today,
 * upcoming, no date), checkable, plus a quick add and the recently done.
 */

type Group = 'overdue' | 'today' | 'upcoming' | 'someday';
const GROUPS: Group[] = ['overdue', 'today', 'upcoming', 'someday'];

export function groupTasks(tasks: readonly TaskItem[], today: string): Record<Group, TaskItem[]> {
  const out: Record<Group, TaskItem[]> = { overdue: [], today: [], upcoming: [], someday: [] };
  for (const task of tasks) {
    if (!task.dueLocal) out.someday.push(task);
    else if (task.overdue) out.overdue.push(task);
    else if (task.dueLocal.slice(0, 10) === today) out.today.push(task);
    else out.upcoming.push(task);
  }
  return out;
}

export function TasksPanel() {
  const { t } = useTranslation();
  const draft = useDraft();
  const [pending, setPending] = useState<TaskItem[] | null>(null);
  const [done, setDone] = useState<TaskItem[]>([]);
  const [error, setError] = useState(false);

  const load = useCallback(() => {
    setError(false);
    Promise.all([assistantApi.tasks(), assistantApi.tasks({ status: 'done' })])
      .then(([p, d]) => {
        setPending(p.items);
        setDone(d.items.slice(0, 20));
      })
      .catch(() => setError(true));
  }, []);
  useEffect(load, [load]);

  // Delete with «Deshacer»; a failed delete brings the task back with an alert.
  const { hidden, remove, bar } = useUndoableDelete<TaskItem>({
    commit: (task) => assistantApi.deleteTask(task.id),
    onCommitted: (task) => {
      setPending((prev) => prev?.filter((x) => x.id !== task.id) ?? prev);
      setDone((prev) => prev.filter((x) => x.id !== task.id));
    },
    label: (task) => task.title,
  });

  if (error) return <LoadError message={t('tasks.loadError')} onRetry={load} />;
  if (!pending) return <ListSkeleton />;
  const visible = pending.filter((x) => !hidden.has(x.id));
  const doneVisible = done.filter((x) => !hidden.has(x.id));
  const groups = groupTasks(visible, localDayKey());

  return (
    <div className="ag-tasks">
      <QuickAdd
        withDue
        label={t('agenda.tasks.addAria')}
        placeholder={t('agenda.tasks.addPlaceholder')}
        onAdd={async (title, due) => {
          await assistantApi.addTasks({ items: [{ title, ...(due ? { due } : {}) }] });
          load();
        }}
      />
      {visible.length === 0 ? (
        <EmptyState
          title={t('agenda.tasks.emptyTitle')}
          hint={t('agenda.tasks.emptyHint')}
          onAsk={() => draft(t('agenda.tasks.emptyDraft'))}
        />
      ) : (
        GROUPS.filter((g) => groups[g].length > 0).map((g) => (
          <section key={g} className="section" aria-labelledby={`ag-tasks-${g}`} data-group={g}>
            <h2 id={`ag-tasks-${g}`} className="group-label tasks__group">
              {t(`agenda.tasks.groups.${g}`)}
              <span className="tnum">{groups[g].length}</span>
            </h2>
            <ul className="panel rows">
              {groups[g].map((task) => (
                <TaskRow key={task.id} task={task} showList onDelete={remove} />
              ))}
            </ul>
          </section>
        ))
      )}
      {doneVisible.length > 0 && (
        <details className="section ag-done">
          <summary className="group-label tasks__group">
            <Icon name="chevron-right" size={14} className="ag-done__chev" />
            {t('agenda.tasks.groups.done')}
            <span className="tnum">{doneVisible.length}</span>
          </summary>
          <ul className="panel rows">
            {doneVisible.map((task) => (
              <TaskRow key={task.id} task={task} showList onDelete={remove} />
            ))}
          </ul>
        </details>
      )}
      {bar}
    </div>
  );
}
