import { useId, useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import type { ToolCallRecord } from '../../types/chat';
import { apiPost } from '../../lib/api-client';
import {
  assistantApi,
  type AgendaEventItem,
  type AgendaRange,
  type TaskItem,
} from '../../lib/assistant-api';
import { repeatLabel, timeOf } from '../../lib/agenda-format';
import { errorOf } from '../../lib/human-error';
import { toolLineLabel } from '../../lib/tool-labels';
import { Icon } from '../ui/Icon';
import type { ToolCardProps } from './types';
import { ResultCard } from './ResultCard';
import { FailureCard } from './Failure';
import { EventCard } from './GoogleCards';
import { approvalOf } from './McpApproval';
import { AlertIcon, CheckIcon, RunningMark, ToolIcon } from './icons';

/*
 * Cards for the native assistant tools (apps/api/src/tools/native-assistant.ts):
 * a created or moved event is the Mesa's «Evento» card (shared with Google's);
 * added tasks are a checkable «Tarea» / «Lista» card; reading the agenda,
 * free slots, cancelling and checking off are one quiet line each, with the
 * Permitir / Denegar prompt when the agent wants to delete a whole series.
 * Everything here is the user's own data, rendered as plain text.
 */

type Res = Record<string, unknown> & { status?: string; message?: string };
const resOf = (c: ToolCallRecord): Res | undefined =>
  c.result && typeof c.result === 'object' ? (c.result as Res) : undefined;

/** «Evento» card for `agenda_create_event` / `agenda_update_event`. */
export function AgendaEventCard({ toolName, calls }: ToolCardProps) {
  const { t, i18n } = useTranslation();
  const moving = toolName === 'agenda_update_event';
  const tag = moving ? t('agenda.card.eventMoved') : t('agenda.card.event');
  return (
    <>
      {calls.map((call, i) => {
        const res = resOf(call);
        const args = (call.args ?? {}) as { title?: string };
        if (!res)
          return (
            <ResultCard key={i} kind="event" icon="calendar" tag={tag} running>
              <p className="res__title">{args.title ?? t('app.card.scheduling')}</p>
            </ResultCard>
          );
        if (res.status === 'conflict') {
          const first = (res.conflicts as AgendaEventItem[] | undefined)?.[0];
          return (
            <ResultCard key={i} kind="event" icon="calendar" tag={tag} status="conflict">
              <p className="res__title">{args.title}</p>
              <p className="meta res__conflict">
                <AlertIcon />
                {first
                  ? t('agenda.card.conflict', {
                      title: first.title,
                      time: timeOf(first.startLocal) || first.day,
                    })
                  : t('agenda.card.conflictTitle')}
              </p>
            </ResultCard>
          );
        }
        const failure = errorOf(res);
        const event = res.event as AgendaEventItem | undefined;
        if (failure || !event)
          return (
            <FailureCard
              key={i}
              icon="calendar"
              tag={tag}
              title={args.title}
              error={res.message ?? failure ?? 'error'}
            />
          );
        const repeat = repeatLabel(event.repeat, t as never, i18n.language);
        return (
          <EventCard
            key={i}
            tag={tag}
            event={{
              id: event.id,
              summary: event.title,
              start: event.allDay ? event.day : event.start,
              end: event.end ?? event.start,
              allDay: event.allDay,
              location: event.location ?? undefined,
            }}
            extra={
              repeat || event.moved ? (
                <p className="meta res__repeat">
                  <Icon name={repeat ? 'refresh' : 'calendar'} size={13} />
                  {repeat ?? t('agenda.event.moved')}
                </p>
              ) : null
            }
          />
        );
      })}
    </>
  );
}

/** One checkable task inside the card. */
function CheckItem({ task }: { task: TaskItem }) {
  const { t } = useTranslation();
  const [done, setDone] = useState(task.status === 'done');
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const id = useId();
  const toggle = async () => {
    const next = !done;
    setDone(next);
    setBusy(true);
    setFailed(false);
    try {
      await assistantApi.setTaskDone(task.id, next);
    } catch {
      setDone(!next);
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <li className="chk" data-done={done || undefined}>
      <input
        id={id}
        type="checkbox"
        className="chk__box"
        checked={done}
        disabled={busy}
        onChange={() => void toggle()}
        aria-label={t(done ? 'agenda.tasks.uncheck' : 'agenda.tasks.check', { title: task.title })}
      />
      <label htmlFor={id} className="chk__text">
        {task.title}
      </label>
      {task.dueLocal && <span className="chk__due tnum">{task.dueLocal}</span>}
      {failed && (
        <span role="alert" className="chk__error">
          <AlertIcon />
        </span>
      )}
    </li>
  );
}

/** «Tarea» / «Lista · Compras» card for `task_add`, with items to check off. */
export function TaskAddCard({ calls }: ToolCardProps) {
  const { t } = useTranslation();
  return (
    <>
      {calls.map((call, i) => {
        const res = resOf(call);
        const args = (call.args ?? {}) as { items?: Array<{ title?: string }>; list?: string };
        const count = args.items?.length ?? 1;
        const list = res?.list as { name: string; created: boolean } | null | undefined;
        const tag = list
          ? t(list.created ? 'agenda.card.newList' : 'agenda.card.list', { name: list.name })
          : args.list
            ? t('agenda.card.list', { name: args.list })
            : t('agenda.card.task', { count });
        if (!res)
          return (
            <ResultCard key={i} kind="list" icon="tasks" tag={tag} running>
              <ul className="res__list">
                {(args.items ?? []).slice(0, 6).map((it, j) => (
                  <li key={j}>{it.title}</li>
                ))}
              </ul>
            </ResultCard>
          );
        const failure = errorOf(res);
        const tasks = res.tasks as TaskItem[] | undefined;
        if (failure || !tasks)
          return (
            <FailureCard key={i} icon="tasks" tag={tag} error={res.message ?? failure ?? 'error'} />
          );
        return (
          <ResultCard key={i} kind="list" icon="tasks" tag={tag}>
            <ul className="chk-list">
              {tasks.slice(0, 12).map((task) => (
                <CheckItem key={task.id} task={task} />
              ))}
            </ul>
            {tasks.length > 12 && (
              <p className="meta">{t('agenda.view.more', { count: tasks.length - 12 })}</p>
            )}
            <Link to="/tasks" className="link-btn w-fit text-xs">
              {t('agenda.card.openTasks')}
            </Link>
          </ResultCard>
        );
      })}
    </>
  );
}

type Outcome = 'allowed' | 'denied' | 'expired';

/**
 * Permitir / Denegar before the agent deletes a whole recurring series. Same
 * per-call approval as MCP tools: the decision goes to
 * `POST /mcp/approvals/:callId`, the turn continues on the server.
 */
function SeriesApproval({ call }: { call: ToolCallRecord }) {
  const { t } = useTranslation();
  const titleId = useId();
  const [sent, setSent] = useState(false);
  const [failed, setFailed] = useState(false);
  const approval = approvalOf(call);
  if (!approval) return null;
  const outcome: Outcome | undefined =
    approval.outcome ?? (call.result !== undefined ? 'expired' : undefined);
  const decide = async (approved: boolean) => {
    setSent(true);
    setFailed(false);
    try {
      await apiPost(`/mcp/approvals/${encodeURIComponent(approval.request.callId)}`, {
        approved,
        conversationId: approval.request.conversationId,
      });
    } catch {
      setSent(false);
      setFailed(true);
    }
  };
  return (
    <div role="group" aria-labelledby={titleId} className="ok rt-resolve" data-outcome={outcome}>
      <p id={titleId} className="ok__title">
        <Icon name="lock" size={16} />
        <span>{t('agenda.approval.title')}</span>
      </p>
      <p className="ok__wants">{t('agenda.approval.wants')}</p>
      {approval.request.argsSummary && <p className="meta">{approval.request.argsSummary}</p>}
      {outcome ? (
        <span className="ok__outcome" data-outcome={outcome} role="status">
          {outcome === 'allowed' ? <CheckIcon /> : <AlertIcon />}
          {t(`chat.message.toolCard.approval.${outcome}`)}
        </span>
      ) : sent ? (
        <span className="ok__outcome" role="status">
          <RunningMark />
          {t('chat.message.toolCard.approval.sending')}
        </span>
      ) : (
        <div className="ok__actions">
          {failed && (
            <span role="alert" className="ok__error">
              <AlertIcon />
              {t('chat.message.toolCard.approval.error')}
            </span>
          )}
          <button type="button" className="btn-secondary btn-sm" onClick={() => void decide(false)}>
            {t('chat.message.toolCard.approval.deny')}
          </button>
          <button type="button" className="btn-primary btn-sm" onClick={() => void decide(true)}>
            {t('chat.message.toolCard.approval.allow')}
          </button>
        </div>
      )}
      {!outcome && <p className="meta">{t('agenda.approval.note')}</p>}
    </div>
  );
}

/** Short detail for a quiet line (what came back), or null. */
function detailOf(toolName: string, call: ToolCallRecord, t: (k: string, o?: object) => string) {
  const res = resOf(call);
  if (!res) return null;
  if (toolName === 'agenda_list' && res.status === 'ok') {
    const days = (res as unknown as AgendaRange).days ?? [];
    const parts = (['events', 'tasks', 'reminders', 'birthdays'] as const)
      .map((k) => [k, days.reduce((n, d) => n + (d[k]?.length ?? 0), 0)] as const)
      .filter(([, n]) => n > 0)
      .map(([k, n]) => t(`agenda.tool.${k}`, { count: n }));
    return parts.length ? parts.join(', ') : t('agenda.tool.nothing');
  }
  if (toolName === 'agenda_free_slots' && res.status === 'ok') {
    const days = (res.days as Array<{ slots: unknown[] }> | undefined) ?? [];
    return t('agenda.tool.slots', { count: days.reduce((n, d) => n + d.slots.length, 0) });
  }
  if (toolName === 'agenda_cancel_event' && res.status === 'cancelled')
    return [res.title, res.occurrenceLocal].filter(Boolean).join(' · ');
  if (toolName === 'task_complete' && Array.isArray(res.tasks))
    return (res.tasks as TaskItem[]).map((x) => x.title).join(', ');
  if (toolName === 'task_update' && res.task) return (res.task as TaskItem).title;
  if (toolName === 'contact_find' && Array.isArray(res.contacts)) {
    const people = res.contacts as Array<{ name: string }>;
    if (people.length === 0) return t('agenda.tool.noContacts');
    const names = people.slice(0, 3).map((p) => p.name);
    const more = Number(res.total ?? people.length) - names.length;
    return more > 0
      ? `${names.join(', ')} · ${t('agenda.tool.contacts', { count: more })}`
      : names.join(', ');
  }
  if (toolName === 'search_notes' && Array.isArray(res.items))
    return res.items.length
      ? t('agenda.tool.notes', { count: res.items.length })
      : t('agenda.tool.noNotes');
  if ((toolName === 'update_reminder' || toolName === 'snooze_reminder') && res.reminder) {
    const r = res.reminder as { text?: string; dueAtLocal?: string };
    return [r.text, (res.untilLocal as string | undefined) ?? r.dueAtLocal]
      .filter(Boolean)
      .join(' · ');
  }
  return null;
}

/**
 * Quiet lines for the reading / housekeeping tools (agenda_list, free slots,
 * cancel, task list / complete / update, reminder edit / snooze, contact_find,
 * search_notes). A series
 * deletion shows its approval prompt first.
 */
export function AgendaLineCard({ toolName, calls }: ToolCardProps) {
  const { t } = useTranslation();
  const label = toolLineLabel(toolName, calls, t as never);
  return (
    <div className="tool-lines" data-testid={`agenda-card-${toolName}`}>
      {calls.map((call, i) => (
        <SeriesApproval key={`a${i}`} call={call} />
      ))}
      {calls.map((call, i) => {
        const res = resOf(call);
        // The approval card already tells what happened to a series deletion.
        if (approvalOf(call) && (res === undefined || res.status !== 'cancelled')) return null;
        const failed = res !== undefined && (errorOf(res) !== null || res.status === 'not_found');
        const denied = res?.status === 'denied';
        // Never a success verb for something that did not happen; API messages
        // are for the model (English), so the line uses its own words.
        const text = denied
          ? t('agenda.tool.denied')
          : failed
            ? t('agenda.tool.failed')
            : res === undefined
              ? t('agenda.tool.running')
              : label;
        const detail = failed || denied ? null : detailOf(toolName, call, t as never);
        const tone = res === undefined ? 'muted' : failed || denied ? 'warn' : 'ok';
        return (
          <div key={i} className="tool-line" data-tone={tone} role="status">
            <span className="tool-line__mark">
              {tone === 'muted' ? <RunningMark /> : tone === 'warn' ? <AlertIcon /> : <ToolIcon />}
            </span>
            <span className="tool-line__label">{text}</span>
            {detail && <span className="tool-line__detail">{detail}</span>}
          </div>
        );
      })}
    </div>
  );
}
