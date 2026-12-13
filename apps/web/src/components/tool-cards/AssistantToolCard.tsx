import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import type { ToolCallRecord } from '../../types/chat';
import type { ToolCardProps } from './types';
import { AlertIcon, RunningMark, ToolIcon } from './icons';
import { ResultCard } from './ResultCard';
import { FailureCard } from './Failure';
import { cardWhen } from './card-format';
import { errorOf } from '../../lib/human-error';
import { useReminderStatus } from '../../lib/mesa';
import { telHref } from '../../lib/contacts-format';
import { Icon } from '../ui/Icon';
import { useState } from 'react';
import { assistantApi } from '../../lib/assistant-api';

/*
 * Results are read defensively: a call still running has no `result`, and a
 * failed one carries `status: 'error'` or `needs_clarification`.
 */

interface Outcome {
  tone: 'ok' | 'warn' | 'muted';
  text: string;
  detail?: string;
}

type Result = {
  status?: string;
  message?: string;
  error?: string;
  warning?: string;
  reminder?: {
    id?: string;
    text?: string;
    dueAt?: string;
    dueAtLocal?: string;
    timezone?: string;
    contact?: { id: string; name: string; phone: string | null; email: string | null } | null;
  };
  note?: { content?: string };
  items?: unknown[];
};

/** «1 encontrada» for notes, «1 encontrado» for reminders (ES gender agreement). */
const FOUND_KEY: Record<string, string> = {
  list_notes: 'foundNotes',
  list_reminders: 'foundReminders',
};

function describe(
  toolName: string,
  call: ToolCallRecord,
  t: (key: string, o?: Record<string, unknown>) => string
): Outcome {
  const res = call.result as Result | undefined;
  if (res === undefined) return { tone: 'muted', text: t('assistantTools.running') };
  if (res.status === 'error' || res.status === 'incomplete' || res.status === 'aborted')
    return { tone: 'warn', text: t('assistantTools.failed') };
  if (res.status === 'needs_clarification') {
    return { tone: 'warn', text: t('assistantTools.needsClarification'), detail: res.message };
  }
  if (res.status === 'not_found' || res.status === 'not_pending') {
    // Spanish agrees in gender: «nota» is feminine.
    const key = toolName.endsWith('_note') ? 'notFoundNote' : 'notFound';
    return { tone: 'warn', text: t(`assistantTools.${key}`), detail: res.message };
  }
  switch (toolName) {
    case 'create_reminder':
      return {
        tone: res.warning ? 'warn' : 'ok',
        text: t('assistantTools.create_reminder_one'),
        detail: [res.reminder?.text, res.reminder?.dueAtLocal].filter(Boolean).join(' - '),
      };
    case 'create_note':
      return {
        tone: 'ok',
        text: t('assistantTools.create_note_one'),
        detail: res.note?.content?.slice(0, 120),
      };
    case 'cancel_reminder':
      return { tone: 'ok', text: t('assistantTools.cancel_reminder_one') };
    case 'delete_note':
      return { tone: 'ok', text: t('assistantTools.delete_note_one') };
    default:
      return {
        tone: 'ok',
        text: t(`assistantTools.${toolName}_one`),
        detail: t(`assistantTools.${FOUND_KEY[toolName] ?? 'found'}`, {
          count: res.items?.length ?? 0,
        }),
      };
  }
}

/**
 * The reminder card (design system TarjetasDelAsistente): tag, what, when
 * (large), the notice line, and once it rang (or its time passed) the
 * actions «Posponer 10 min» and «Hecho», the same as in the bell.
 */
function ReminderResult({ call }: { call: ToolCallRecord }) {
  const { t, i18n } = useTranslation();
  const res = call.result as Result | undefined;
  const args = (call.args ?? {}) as { text?: string };
  // Its state now (from the Mesa): a later turn may have cancelled it.
  const status = useReminderStatus(res?.reminder?.id);
  // What the user did here: snoozed until a time, or marked it done.
  const [acted, setActed] = useState<{ until?: string; done?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [actFailed, setActFailed] = useState(false);
  const act = async (kind: 'snooze' | 'done') => {
    const id = res?.reminder?.id;
    if (!id) return;
    setBusy(true);
    setActFailed(false);
    try {
      if (kind === 'snooze') {
        const r = await assistantApi.snoozeReminder(id, 10);
        setActed({ until: r.until });
      } else {
        await assistantApi.reminderDone(id);
        setActed({ done: true });
      }
    } catch {
      setActFailed(true);
    } finally {
      setBusy(false);
    }
  };
  if (res === undefined) {
    return (
      <ResultCard kind="rem" icon="bell" tag={t('app.card.reminder')} running>
        <p className="res__title">{args.text ?? t('app.card.scheduling')}</p>
      </ResultCard>
    );
  }
  const failure = errorOf(res);
  if (failure) {
    return (
      <FailureCard
        icon="bell"
        tag={t('app.card.reminder')}
        title={args.text}
        error={res.message ?? failure}
      />
    );
  }
  const dueAt = acted?.until ?? res.reminder?.dueAt;
  const when =
    cardWhen(dueAt, i18n.language, {
      today: t('app.card.today'),
      tomorrow: t('app.card.tomorrow'),
    }) ?? res.reminder?.dueAtLocal;
  // It rang, or its time passed while it was still pending.
  const due =
    status === 'delivered' ||
    (status === 'pending' && Boolean(dueAt) && new Date(dueAt!).getTime() < Date.now());
  return (
    <ResultCard kind="rem" icon="bell" tag={t('app.card.reminder')} status={status}>
      <p className="res__title">{res.reminder?.text ?? args.text}</p>
      {when && <p className="res__when tnum">{when}</p>}
      {res.reminder?.contact &&
        (res.reminder.contact.phone ? (
          <a
            className="res__contact-link tnum"
            href={telHref(res.reminder.contact.phone)}
            aria-label={t('contacts.callAria', { name: res.reminder.contact.name })}
          >
            <Icon name="phone" size={13} />
            {res.reminder.contact.name} · {res.reminder.contact.phone}
          </a>
        ) : (
          <p className="meta res__repeat">
            <Icon name="user" size={13} />
            {res.reminder.contact.name}
          </p>
        ))}
      {acted?.done ? (
        <p className="meta">{t('app.card.reminderDone')}</p>
      ) : acted?.until ? (
        <p className="meta">{t('agenda.bell.snoozed')}</p>
      ) : status && status !== 'pending' ? (
        <p className="meta">{t(`tasks.status.${status}`, { defaultValue: status })}</p>
      ) : res.warning ? (
        <p className="meta" style={{ color: 'var(--warning)' }}>
          {t('assistantTools.noDelivery')}
        </p>
      ) : (
        <p className="meta">{t('app.card.reminderSet')}</p>
      )}
      {due && !acted && res.reminder?.id && (
        <div className="res__actions">
          <button
            type="button"
            className="btn-secondary btn-sm"
            disabled={busy}
            aria-label={t('agenda.bell.snoozeAria', { text: res.reminder.text ?? '' })}
            onClick={() => void act('snooze')}
          >
            {t('agenda.bell.snooze')}
          </button>
          <button
            type="button"
            className="btn-secondary btn-sm"
            disabled={busy}
            aria-label={t('agenda.bell.doneAria', { text: res.reminder.text ?? '' })}
            onClick={() => void act('done')}
          >
            <Icon name="check" size={14} />
            {t('agenda.bell.done')}
          </button>
        </div>
      )}
      {actFailed && (
        <p className="field__error" role="alert">
          {t('app.card.reminderActFailed')}
        </p>
      )}
    </ResultCard>
  );
}

/** The note card: tag, first line as the title, the rest as a short list. */
function NoteResult({ call }: { call: ToolCallRecord }) {
  const { t } = useTranslation();
  const res = call.result as Result | undefined;
  if (res === undefined) {
    return (
      <ResultCard kind="note" icon="note" tag={t('app.card.note')} running>
        <p className="res__title">{t('app.card.saving')}</p>
      </ResultCard>
    );
  }
  const failure = errorOf(res);
  if (failure) {
    return <FailureCard icon="note" tag={t('app.card.note')} error={res.message ?? failure} />;
  }
  const lines = (res.note?.content ?? '')
    .split(/\n+/)
    .map((l) => l.replace(/^\s*[-*•]\s*/, '').trim())
    .filter(Boolean);
  const [first, ...rest] = lines;
  return (
    <ResultCard kind="note" icon="note" tag={t('app.card.note')}>
      <p className="res__title">{first ?? t('assistantTools.create_note_one')}</p>
      {rest.length > 0 && (
        <ul className="res__list">
          {rest.slice(0, 6).map((l, i) => (
            <li key={i}>{l}</li>
          ))}
        </ul>
      )}
    </ResultCard>
  );
}

/**
 * The six notes/reminders tools. A created reminder or note is a result card
 * (it lands in the results column); a question the agent needs answered is
 * asked in the composer (see Turn / ChatInputBar); list / cancel / delete outcomes stay a quiet line in the
 * turn, with a link to Pendientes.
 */
export function AssistantToolCard({ toolName, calls }: ToolCardProps) {
  const { t } = useTranslation();
  const clarifying = calls.filter(
    (c) => (c.result as Result | undefined)?.status === 'needs_clarification'
  );
  const rest = calls.filter((c) => !clarifying.includes(c));
  if (toolName === 'create_reminder' || toolName === 'create_note') {
    return (
      <>
        {rest.map((c, i) =>
          toolName === 'create_reminder' ? (
            <ReminderResult key={i} call={c} />
          ) : (
            <NoteResult key={i} call={c} />
          )
        )}
      </>
    );
  }
  const noDelivery = calls.some(
    (c) => typeof (c.result as Result | undefined)?.warning === 'string'
  );
  return (
    <div className="tool-lines" data-testid={`assistant-card-${toolName}`}>
      {calls.map((call, i) => {
        const o = describe(toolName, call, t as never);
        const color =
          o.tone === 'warn'
            ? 'var(--warning)'
            : o.tone === 'ok'
              ? 'var(--text-2)'
              : 'var(--text-3)';
        return (
          <div
            key={i}
            className="flex min-w-0 items-center gap-1.5 py-0.5 text-xs"
            style={{ color }}
            role="status"
          >
            <span
              className="inline-flex shrink-0"
              style={{ color: o.tone === 'warn' ? 'var(--warning)' : 'var(--accent)' }}
            >
              {o.tone === 'muted' ? (
                <RunningMark />
              ) : o.tone === 'warn' ? (
                <AlertIcon />
              ) : (
                <ToolIcon />
              )}
            </span>
            <span className="shrink-0 font-medium">{o.text}</span>
            {o.detail ? (
              <span className="min-w-0 truncate" style={{ color: 'var(--text-3)', maxWidth: 360 }}>
                {o.detail}
              </span>
            ) : null}
          </div>
        );
      })}
      {noDelivery && (
        <span className="text-xs" style={{ color: 'var(--warning)' }}>
          {t('assistantTools.noDelivery')}
        </span>
      )}
      <Link to="/tasks" className="link-btn w-fit text-xs">
        {t('assistantTools.openTasks')}
      </Link>
    </div>
  );
}
