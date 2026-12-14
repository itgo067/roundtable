import { useTranslation } from 'react-i18next';
import type { ToolCallRecord } from '../../types/chat';
import { errorOf } from '../../lib/human-error';
import { Icon } from '../ui/Icon';
import type { ToolCardComponent } from './types';
import { WebSearchCard } from './WebSearchCard';
import { PythonRunCard } from './PythonRunCard';
import { TodoListCard } from './TodoListCard';
import { GenericToolCard } from './GenericToolCard';
import { EmailCard, GoogleCalendarCard } from './GoogleCards';
import { LoadSkillCard } from './LoadSkillCard';
import { CreateFileCard } from './CreateFileCard';
import { McpToolCard } from './McpToolCard';
import { AssistantToolCard } from './AssistantToolCard';
import { AgendaEventCard, AgendaLineCard, TaskAddCard } from './AgendaCards';
import { ContactCard, NoteEditedCard } from './ContactCards';
import { BrowserCard } from './BrowserCards';

/**
 * Tool-card registry: maps a server tool name (the key the API's tool module
 * registers in `apps/api/src/tools/`) to the React card that renders its calls
 * on the assistant message. A tool without an entry falls back to
 * `GenericToolCard`. To add a card: write `./<Tool>Card.tsx` taking
 * `ToolCardProps` and add it here (see docs/agent-tools.md).
 */
export const TOOL_CARDS: Readonly<Record<string, ToolCardComponent>> = {
  web_search: WebSearchCard,
  run_python: PythonRunCard,
  list_calendar_events: GoogleCalendarCard,
  create_calendar_event: GoogleCalendarCard,
  read_email: EmailCard,
  load_skill: LoadSkillCard,
  create_file: CreateFileCard,
  todo_write: TodoListCard,
  create_reminder: AssistantToolCard,
  list_reminders: AssistantToolCard,
  cancel_reminder: AssistantToolCard,
  create_note: AssistantToolCard,
  list_notes: AssistantToolCard,
  delete_note: AssistantToolCard,
  // Native assistant (agenda, tasks, lists): see AgendaCards.tsx.
  agenda_create_event: AgendaEventCard,
  agenda_update_event: AgendaEventCard,
  task_add: TaskAddCard,
  agenda_list: AgendaLineCard,
  agenda_free_slots: AgendaLineCard,
  agenda_cancel_event: AgendaLineCard,
  task_list: AgendaLineCard,
  task_complete: AgendaLineCard,
  task_update: AgendaLineCard,
  update_reminder: AgendaLineCard,
  snooze_reminder: AgendaLineCard,
  // Phase 2: contacts and notes (ContactCards.tsx); finding / searching are lines.
  contact_upsert: ContactCard,
  update_note: NoteEditedCard,
  contact_find: AgendaLineCard,
  search_notes: AgendaLineCard,
  // The browser agent (BrowserCards.tsx); on the board turn-parts adds its
  // approval and result cards beside it.
  browse: BrowserCard,
};

/**
 * Cards for whole tool families, matched by name prefix when there is no
 * exact entry (e.g. every remote MCP tool is `mcp__<server>__<tool>`).
 */
export const TOOL_CARD_PREFIXES: ReadonlyArray<readonly [string, ToolCardComponent]> = [
  ['mcp__', McpToolCard],
];

export function getToolCard(toolName: string): ToolCardComponent {
  if (Object.prototype.hasOwnProperty.call(TOOL_CARDS, toolName)) return TOOL_CARDS[toolName]!;
  const family = TOOL_CARD_PREFIXES.find(([prefix]) => toolName.startsWith(prefix));
  return family ? family[1] : GenericToolCard;
}

/** Groups calls by tool name, preserving the order each tool first appeared. */
export function groupToolCalls(toolCalls: ToolCallRecord[]): Array<[string, ToolCallRecord[]]> {
  const groups = new Map<string, ToolCallRecord[]>();
  for (const call of toolCalls) {
    const list = groups.get(call.name);
    if (list) list.push(call);
    else groups.set(call.name, [call]);
  }
  return [...groups.entries()];
}

/**
 * Tools whose calls produce a finished RESULT (a reminder, a note, a document,
 * research with sources, an analysis, calendar or mail, a native agenda event
 * or the tasks / list it added, a saved contact, an edited note). Their cards land in
 * the results column beside the turn, like the landing's hero frame. Every
 * other call (the plan, approvals, skills, connectors, list / cancel lines)
 * stays inline in the turn.
 */
export const RESULT_TOOLS: ReadonlySet<string> = new Set([
  'create_reminder',
  'create_note',
  'create_file',
  'web_search',
  'run_python',
  'list_calendar_events',
  'create_calendar_event',
  'read_email',
  'agenda_create_event',
  'agenda_update_event',
  'task_add',
  'contact_upsert',
  'update_note',
  'browse',
]);

/** Results that render their own landing card; the rest get a card frame. */
const OWN_CARD: ReadonlySet<string> = new Set([
  'create_reminder',
  'create_note',
  'create_file',
  'web_search',
  'run_python',
  'create_calendar_event',
  'agenda_create_event',
  'agenda_update_event',
  'task_add',
  'contact_upsert',
  'update_note',
  'browse',
]);

/**
 * Splits a turn's calls into the plan (todo_write), the skills it loaded
 * (chips in the turn header), inline calls and result calls. A result tool that came back asking for a detail
 * (`needs_clarification`) is a question for the user, so it stays inline.
 * `suggest_mode` is never a card (the composer shows the suggestion chip).
 */
export function splitToolCalls(toolCalls: readonly ToolCallRecord[]): {
  plan: ToolCallRecord[];
  skills: ToolCallRecord[];
  inline: ToolCallRecord[];
  results: ToolCallRecord[];
} {
  const plan: ToolCallRecord[] = [];
  const skills: ToolCallRecord[] = [];
  const inline: ToolCallRecord[] = [];
  const results: ToolCallRecord[] = [];
  for (const call of toolCalls) {
    if (call.name === 'suggest_mode') continue;
    if (call.name === 'todo_write') plan.push(call);
    else if (call.name === 'load_skill') skills.push(call);
    else if (
      RESULT_TOOLS.has(call.name) &&
      (call.result as { status?: unknown } | undefined)?.status !== 'needs_clarification'
    )
      results.push(call);
    else inline.push(call);
  }
  return { plan, skills, inline, results };
}

const failedCall = (c: ToolCallRecord) => c.result !== undefined && errorOf(c.result) !== null;
const okCall = (c: ToolCallRecord) => c.result !== undefined && errorOf(c.result) === null;

/**
 * A result tool whose every call failed, but the turn moved on and a LATER
 * result call worked: the agent already took another route, so the failure is
 * history, not something the user must act on. It renders as one quiet line
 * (raw error behind «Detalles»), never a red card with «Reintentar».
 */
export function isRecoveredFailure(
  calls: readonly ToolCallRecord[],
  all: readonly ToolCallRecord[]
): boolean {
  if (!calls.length || !calls.every(failedCall)) return false;
  const last = all.lastIndexOf(calls[calls.length - 1]!);
  return all.slice(last + 1).some((c) => RESULT_TOOLS.has(c.name) && okCall(c));
}

/**
 * How many result tools of a finished turn failed for good (every call
 * failed and the turn did not recover): each one is a red card with
 * «Reintentar», so the run's status never reads a plain «Listo» over it.
 */
export function unrecoveredFailures(
  results: readonly ToolCallRecord[],
  all: readonly ToolCallRecord[]
): number {
  const names = [...new Set(results.filter((c) => RESULT_TOOLS.has(c.name)).map((c) => c.name))];
  return names.filter((name) => {
    const calls = results.filter((c) => c.name === name);
    return calls.every(failedCall) && !isRecoveredFailure(calls, all);
  }).length;
}

function RecoveredLine({
  calls,
  messageKey = 'app.error.recovered',
}: {
  calls: readonly ToolCallRecord[];
  messageKey?: string;
}) {
  const { t } = useTranslation();
  const raw = errorOf(calls[calls.length - 1]!.result);
  return (
    <div className="res-recovered" data-state="recovered" role="note">
      <Icon name="alert" size={13} />
      <span>{t(messageKey)}</span>
      {raw && (
        <details className="res__detail">
          <summary>{t('app.error.detail')}</summary>
          <p className="meta res__raw">{raw}</p>
        </details>
      )}
    </div>
  );
}

/**
 * The card for ONE tool's calls (a group from `groupToolCalls`). `all` is the
 * whole turn's calls, so a failure the turn later recovered from reads as a
 * quiet line. The Mesa board places each group as its own card.
 */
export function ToolCardGroup({
  name,
  calls,
  all,
}: {
  name: string;
  calls: ToolCallRecord[];
  all: readonly ToolCallRecord[];
}) {
  if (RESULT_TOOLS.has(name) && isRecoveredFailure(calls, all))
    return <RecoveredLine calls={calls} />;
  // A web search that came back empty-handed is never an alarm: the agent
  // keeps going and answers with what it knows. One quiet line, no Reintentar.
  if (name === 'web_search' && calls.length > 0 && calls.every(failedCall))
    return <RecoveredLine calls={calls} messageKey="app.error.searchUnavailable" />;
  const Card = getToolCard(name);
  if (RESULT_TOOLS.has(name) && !OWN_CARD.has(name)) {
    return (
      <article className="res res--tool rt-resolve">
        <Card toolName={name} calls={calls} />
      </article>
    );
  }
  return <Card toolName={name} calls={calls} />;
}

/** Renders one card per tool used in the message, through the registry. */
export function ToolCards({ toolCalls }: { toolCalls: ToolCallRecord[] }) {
  return (
    <>
      {groupToolCalls(toolCalls).map(([name, calls]) => (
        <ToolCardGroup key={name} name={name} calls={calls} all={toolCalls} />
      ))}
    </>
  );
}
