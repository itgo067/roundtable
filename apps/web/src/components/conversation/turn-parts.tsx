import { hideFileRefs } from '../../lib/file-refs';
import { useCallback, useState, type CSSProperties, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { Attachment } from '@chat/sdk';
import { MarkdownContent } from '../MarkdownContent';
import {
  CouncilDeliberation,
  CouncilRonda,
  CouncilTallyCard,
  councilRoundLabel,
  memberName,
} from '../CouncilBlock';
import { Clamp } from '../ui/Clamp';
import { unwrapWholePresentationFence } from '../../lib/markdown';
import {
  ToolCardGroup,
  ToolCards,
  groupToolCalls,
  splitToolCalls,
  unrecoveredFailures,
} from '../tool-cards/registry';
import { McpToolCard } from '../tool-cards/McpToolCard';
import { questionOf, type AgentQuestionItem } from '../tool-cards/QuestionCard';
import { FORM_SEPARATOR, labelOf } from '../../lib/ask-form';
import { latestTodos } from '../tool-cards/TodoListCard';
import { Anillo, type AnilloState } from '../brand/Anillo';
import { Icon } from '../ui/Icon';
import { apiPut } from '../../lib/api-client';
import { TurnActionsContext, type TurnActions } from '../../lib/turn-actions';
import { modeFromProvider } from '../../lib/modes';
import { cleanModelName, prettyModelId, providerName } from '../../lib/model-labels';
import { voiceOf } from '../../lib/voices';
import { carryOfAnswer, carryOfCalls } from '../../lib/carry';
import { settleToolCalls } from '../../lib/tool-calls';
import { activityLabel, fileNamesById, waitsForApproval } from '../../lib/tool-labels';
import type { ChatMessage, MixinMember, MultiInfo, ToolCallRecord } from '../../types/chat';
import { spanOf, type BoardBlock } from './Board';
import {
  BrowserApprovalCard,
  BrowserCard,
  BrowserResultCard,
  browserBlocksOf,
} from '../tool-cards/BrowserCards';
import { CallPurposeContext } from '../../lib/call-purpose';
import { madeSomething, provenanceOf, type ExchangeReceipt } from '../../lib/receipt';
import { ReciboMini } from './Recibo';
import { imagineOutcome, outcomeLabel, type ImagineOutcome } from '../../lib/imagine';
import {
  ImagineFailureCard,
  ImagineGithubCard,
  ImaginePlanCard,
  ImaginePreviewCard,
  ImaginePublishCard,
  ImagineTeamCard,
  workingVerb,
} from '../imagine/ImagineCards';
import { ImagineAskCard, ImagineChecksCard, ImagineDecidedCard } from '../imagine/ImagineChecks';
import { FactoryGraph } from '../imagine/FactoryGraph';
import {
  factoryActivity,
  factoryNeedsYou,
  progress as factoryProgress,
} from '../../lib/imagine-factory';

/*
 * The pieces of one exchange (a request and the agent's work on it):
 * `viewExchange` reads it once; the conversation (bubble, prose, question
 * lines, activity) is drawn in the spine by ChatExchange.tsx, and
 * `resultBlocks` turns what the agent PRODUCED into cards for the board
 * under the prose, in the order of the story (Board.tsx).
 */

export type T = (key: string, o?: Record<string, unknown>) => string;

/** Cards inside a failed exchange: its error note owns the single retry. */
export const NO_ACTIONS: TurnActions = {};

/** Calls that never count as work (bookkeeping, not results). */
const QUIET_TOOLS = new Set(['todo_write', 'suggest_mode', 'load_skill']);

/** «Auto · Claude Sonnet 4.5», a mode name, or just the model: who answered. */
function whoAnswered(
  msg: ChatMessage,
  auto: boolean,
  t: T,
  modelName?: (id: string) => string | undefined
): string | null {
  const isCouncil = msg.provider === 'council' || msg.provider === 'consensus';
  const isMixin = msg.provider === 'mixin';
  // Never print the internal mode ids ("mixin", "council") as a model name.
  const realId =
    msg.model && modeFromProvider(msg.model) === 'single' && msg.model !== 'multi'
      ? msg.model
      : null;
  // Display names only, never the raw id nor build suffixes.
  const realModel = realId ? cleanModelName(modelName?.(realId) ?? prettyModelId(realId)) : null;
  if (isCouncil) return null;
  if (isMixin)
    return realModel ? t('app.result.mixinBy', { model: realModel }) : t('app.mode.mixin');
  if (!realModel || msg.provider === 'multi') return null;
  // Auto per reply when the reply knows it; else what the composer says.
  return (msg.routed ?? auto) ? t('app.turn.auto', { model: realModel }) : realModel;
}

/**
 * The questions an agent message asked (shown as «Te preguntó: …»). A form
 * (several questions at once) counts as one line: its short labels joined.
 */
export function askedIn(m: ChatMessage): string[] {
  const out: string[] = [];
  for (const c of m.toolCalls ?? []) {
    const q = questionOf(c);
    const line = q?.questions ? q.questions.map(labelOf).join(FORM_SEPARATOR) : q?.question;
    if (line && !out.includes(line)) out.push(line);
  }
  return out;
}

/** The form an agent message asked (`ask_user` with `questions`), if any. */
export function askedFormIn(m: ChatMessage): AgentQuestionItem[] | null {
  for (const c of [...(m.toolCalls ?? [])].reverse()) {
    const q = questionOf(c);
    if (q?.questions) return q.questions;
  }
  return null;
}

export type ExchangeKind = 'single' | 'council' | 'mix' | 'imagine';
export type RunState = 'running' | 'needs' | 'failed' | 'done';

/** Everything the frame needs to draw one exchange, computed once. */
export interface ExchangeView {
  key: string;
  request?: ChatMessage;
  /** Agent messages, in order. */
  replies: ChatMessage[];
  /** Agent messages and the user's short answers to its questions, in order. */
  items: ChatMessage[];
  main?: ChatMessage;
  kind: ExchangeKind;
  live: boolean;
  latest: boolean;
  state: RunState;
  /** «Listo en N pasos»: plan steps done, or the work calls it made. */
  steps: number;
  /**
   * Imagine, finished: what is still pending or unverified. Then the status
   * never reads a plain «Listo» («Listo con 1 pendiente», «No se pudo
   * verificar la autoprueba»).
   */
  outcome: ImagineOutcome | null;
  /**
   * Finished, but a result failed for good (a red card with «Reintentar»):
   * the status reads «Listo con 1 fallo», never a plain «Listo».
   */
  failures: number;
  /**
   * Finished with NO reply at all (the run failed before answering, or was
   * stopped before its first word): the spine says so and offers «Reintentar».
   */
  noReply: boolean;
  /** What it is doing now in plain words (the activity card), while live. */
  activity: string;
  who: string | null;
  error: boolean;
  plan: ToolCallRecord[];
  skills: ToolCallRecord[];
  inline: ToolCallRecord[];
  /** Result calls (cards). */
  cards: ToolCallRecord[];
  mcp: ToolCallRecord[];
  /** Which item (index in `items`) made each call: cards sit after it. */
  owner: Map<ToolCallRecord, number>;
  /** When each call was made within the exchange (0, 1, 2…): the story order. */
  order: Map<ToolCallRecord, number>;
}

/** Splits an exchange into what each part of the frame shows. */
export function viewExchange(
  ex: { key: string; request?: ChatMessage; items: ChatMessage[] },
  {
    running,
    latest,
    auto,
    t,
    modelName,
  }: {
    running: boolean;
    latest: boolean;
    auto: boolean;
    t: T;
    modelName?: (id: string) => string | undefined;
  }
): ExchangeView {
  const replies = ex.items.filter((m) => m.role === 'assistant');
  const main = replies[replies.length - 1];
  const kind: ExchangeKind =
    main?.provider === 'council' || main?.provider === 'consensus'
      ? 'council'
      : main?.provider === 'mixin'
        ? 'mix'
        : main?.provider === 'imagine'
          ? 'imagine'
          : 'single';
  const live = running && !main?.isError;
  const im = kind === 'imagine' ? main?.imagine : undefined;
  // Imagine's factory (its own state; the v1 fields stay empty).
  const fx = kind === 'imagine' ? main?.imagineFactory : undefined;
  // Calls the model was still writing (`tool.preparing`) only exist live.
  const made = ex.items.flatMap((m, i) =>
    m.role === 'assistant'
      ? (m.toolCalls ?? []).filter((c) => live || !c.preparing).map((c) => ({ c, i }))
      : []
  );
  const raw = made.map((x) => x.c);
  const calls = live ? raw : settleToolCalls(raw);
  const owner = new Map(calls.map((c, k) => [c, made[k]!.i] as const));
  const order = new Map(calls.map((c, k) => [c, k] as const));
  const { plan, skills, inline, results } = splitToolCalls(calls);
  const isQuestion = (c: ToolCallRecord) => questionOf(c) !== null || c.name === 'ask_user';
  const mcp = [...inline, ...results].filter((c) => c.name.startsWith('mcp__'));
  const todos = latestTodos(plan).todos;
  const workCalls = calls.filter((c) => !QUIET_TOOLS.has(c.name)).length;
  const steps = fx
    ? factoryProgress(fx).done
    : im
      ? im.plan.filter((p) => p.status === 'done').length
      : todos.length > 0
        ? todos.filter((x) => x.status === 'done').length
        : workCalls;
  const error =
    replies.some((m) => m.isError) ||
    (!live && (im?.phase === 'failed' || fx?.status === 'failed'));
  // Nothing came back: no reply, or an empty one (no words, calls, Council,
  // Mixing or Imagine). The API saves the reply up front, so a run that died
  // before its first word leaves exactly that.
  const noReply =
    !live &&
    !error &&
    (!main ||
      (!main.content.trim() &&
        (main.toolCalls ?? []).length === 0 &&
        !main.councilInfo &&
        !(main.mixinMembers ?? []).length &&
        !main.imagine &&
        !main.imagineFactory &&
        !(main.attachments ?? []).length));
  const outcome = !live && im?.phase === 'done' ? imagineOutcome(im) : null;
  const lastItem = ex.items[ex.items.length - 1];
  const asks =
    !live &&
    lastItem?.role === 'assistant' &&
    !lastItem.isError &&
    (lastItem.toolCalls ?? []).some((c) => questionOf(c) !== null);
  // A run paused on Permitir / Denegar (a connector or the native series
  // delete) needs the user even while its stream is open.
  // Once the run ended, an approval nobody answered expired (its card says
  // so): only a live run can still wait on Permitir / Denegar.
  const state: RunState = live
    ? raw.some(waitsForApproval) || Boolean(im?.question) || (fx && factoryNeedsYou(fx))
      ? 'needs'
      : 'running'
    : error || noReply
      ? 'failed'
      : latest && (asks || im?.publish?.status === 'pending' || (fx && factoryNeedsYou(fx)))
        ? 'needs'
        : 'done';
  const resultCalls = results.filter((c) => !isQuestion(c) && !c.name.startsWith('mcp__'));
  const failures = live || state === 'failed' ? 0 : unrecoveredFailures(resultCalls, calls);
  const activity = !live
    ? ''
    : kind === 'council'
      ? t('app.activity.council')
      : kind === 'mix'
        ? t('app.activity.mix')
        : kind === 'imagine'
          ? fx
            ? factoryActivity(fx, t)
            : im
              ? im.question
                ? t('app.imagine.ask.waiting')
                : workingVerb(im, t)
              : t('app.imagine.verb.plan')
          : activityLabel(main?.toolCalls ?? [], Boolean(main?.content), t, fileNamesById(raw));
  return {
    key: ex.key,
    request: ex.request,
    replies,
    items: ex.items,
    main,
    kind,
    live,
    latest,
    state,
    steps,
    outcome,
    failures,
    noReply,
    activity,
    who: main ? whoAnswered(main, auto, t, modelName) : null,
    error,
    plan,
    skills,
    inline: inline.filter((c) => !isQuestion(c) && !c.name.startsWith('mcp__')),
    cards: resultCalls,
    mcp,
    owner,
    order,
  };
}

/**
 * The status of a run: Trabajando / Listo en N pasos / Te necesita / No se
 * completó. While it runs the bar only says it is working: WHAT it is doing
 * lives in the activity card at the end of the exchange (which is also the
 * one polite live region; the bar is not).
 */
export function RunStatus({
  view,
  receipt,
}: {
  view: ExchangeView;
  /** The finished run's receipt: compact after «Listo en N pasos». */
  receipt?: ExchangeReceipt | null;
}) {
  const { t } = useTranslation();
  // With a plan, the brand ring (Anillo, 16px) fills by its real steps.
  const todos = latestTodos(view.plan).todos;
  const ring = (state: AnilloState) =>
    todos.length > 0 ? (
      <Anillo
        steps={todos.length}
        done={todos.filter((x) => x.status === 'done').length}
        state={state}
        size={16}
      />
    ) : null;
  if (view.state === 'running')
    return (
      <span className="turnf__status" data-state="running">
        {ring('running') ?? <span className="rt-pulse-dot" aria-hidden />}
        {t('app.turn.working')}
      </span>
    );
  if (view.state === 'failed')
    return (
      <span className="turnf__status" data-state="failed">
        {ring('failed') ?? <Icon name="alert" size={14} />}
        {t('app.turn.failed')}
      </span>
    );
  if (view.state === 'needs')
    return (
      <span className="turnf__status" data-state="needs">
        {ring('paused') ?? <Icon name="reply" size={14} />}
        {t('app.turn.needsYou')}
      </span>
    );
  const partial = view.outcome
    ? outcomeLabel(view.outcome, t)
    : view.failures > 0
      ? t('app.turn.doneFailed', { count: view.failures })
      : null;
  if (partial)
    return (
      <span className="turnf__status" data-state="partial">
        {ring('done') ?? <Icon name="alert" size={14} />}
        {partial}
        {receipt && <ReciboMini receipt={receipt} />}
      </span>
    );
  return (
    <span className="turnf__status" data-state="done">
      {ring('done') ?? <Icon name="check" size={14} />}
      {view.steps > 0 ? t('app.turn.doneInSteps', { count: view.steps }) : t('app.turn.done')}
      {receipt && <ReciboMini receipt={receipt} />}
    </span>
  );
}

/** Placeholder content the backend/composer uses when only files are sent. */
const ATTACH_PLACEHOLDER_KEY = 'chat.message.placeholder';

function attachmentSrc(a: Attachment): string {
  return a.base64 ?? a.url ?? '';
}

/** Divider above the first message the model still reads verbatim after
 *  context compaction summarized the earlier turns. */
export function SummarizedDivider() {
  const { t } = useTranslation();
  return (
    <div
      role="note"
      className="flex items-center gap-3 py-3"
      style={{ color: 'var(--text-3)', fontSize: 12 }}
      title={t('chat.message.contextSummarizedHint')}
    >
      <span
        aria-hidden
        className="flex-1"
        style={{ borderTop: '1px dashed var(--border-strong)' }}
      />
      <span>{t('chat.message.contextSummarized')}</span>
      <span
        aria-hidden
        className="flex-1"
        style={{ borderTop: '1px dashed var(--border-strong)' }}
      />
    </div>
  );
}

/** The request as the spine's compact bubble (its «Tú» only for screen
 *  readers; attachments inside). */
export function YouBlock({ msg }: { msg: ChatMessage }) {
  const { t } = useTranslation();
  const attachments = msg.attachments ?? [];
  const images = attachments.filter((a) => a.type === 'image');
  const files = attachments.filter((a) => a.type !== 'image');
  const showText = msg.content && msg.content !== t(ATTACH_PLACEHOLDER_KEY);
  return (
    <div className="you you--bubble">
      <span className="sr-only">{t('app.turn.you')}</span>
      {images.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {images.map((a, i) => (
            <a
              key={i}
              href={attachmentSrc(a)}
              target="_blank"
              rel="noopener noreferrer"
              className="you__img"
            >
              <img src={attachmentSrc(a)} alt={a.name ?? t('chat.message.imageAlt')} />
            </a>
          ))}
        </div>
      )}
      {files.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {files.map((a, i) => {
            const isPdf = a.type === 'pdf';
            const pages =
              isPdf && a.pageCount !== undefined
                ? `${a.pageCount} ${t('chat.message.pageCount', { count: a.pageCount })}`
                : null;
            return (
              <div key={i} className="attachment" style={{ paddingRight: 12 }}>
                <span className="attachment__icon" aria-hidden>
                  <Icon name="doc" size={18} />
                </span>
                <span className="min-w-0">
                  <span className="block truncate" style={{ fontSize: 13, fontWeight: 500 }}>
                    {a.name ??
                      (isPdf ? t('chat.message.pdfFallback') : t('chat.message.fileFallback'))}
                  </span>
                  {pages && (
                    <span className="block tnum" style={{ fontSize: 12, color: 'var(--text-3)' }}>
                      {pages}
                    </span>
                  )}
                </span>
              </div>
            );
          })}
        </div>
      )}
      {showText && <p className="you__text">{hideFileRefs(msg.content)}</p>}
    </div>
  );
}

/** The rows of a Mixing turn: each model's own answer (live or persisted);
 *  older replies from the multi route fall back to its contributors' tasks. */
export function mixRows(main: ChatMessage, multiInfo?: MultiInfo | null): MixinMember[] {
  if (main.mixinMembers && main.mixinMembers.length > 0) return main.mixinMembers;
  return (multiInfo?.contributors ?? []).map((c) => ({
    modelId: c.model,
    provider: c.provider,
    answer: c.task,
  }));
}

/** Where a card sits in the story of one request (sorted by phase, then time). */
const PHASE = {
  plan: 0,
  work: 1,
  deliverable: 2,
} as const;

/** Result tools whose cards are deliverables (they come after the work). */
const DELIVERABLES: ReadonlySet<string> = new Set(['create_file']);

/** The plan step that was running when `call` was made (its purpose), if any. */
function planStepAt(view: ExchangeView, call: ToolCallRecord): string | null {
  const at = view.order.get(call);
  if (at === undefined) return null;
  const before = view.plan.filter((p) => (view.order.get(p) ?? Infinity) < at);
  const todos = latestTodos(before).todos;
  return (
    todos.find((x) => x.status === 'in_progress')?.content ??
    // The plan was written just before the call and not marked yet: the
    // first step still pending is the one being worked on.
    todos.find((x) => x.status === 'pending')?.content ??
    null
  );
}

/** One Mixing model as a result card: dot + pretty name, its answer clamped. */
function MixMemberCard({
  row,
  waiting = false,
  modelName,
}: {
  row?: MixinMember;
  waiting?: boolean;
  modelName?: (id: string) => string | undefined;
}) {
  const { t } = useTranslation();
  // The model's FIXED voice: its dot and the card's top border (Mezcla).
  const voice = row
    ? voiceOf({ id: row.modelId, name: row.name, provider: row.provider })
    : 'var(--control-line)';
  return (
    <div
      className="bcard mx-card"
      data-thinking={waiting || undefined}
      style={{ ['--voice' as string]: voice } as CSSProperties}
    >
      <p className="co__model">
        <span aria-hidden className="dot" style={{ background: row ? voice : 'var(--ink-meta)' }} />
        {row && <strong>{memberName(row.modelId, row.name, modelName)}</strong>}
        {row?.provider && <span className="meta">{providerName(row.provider)}</span>}
      </p>
      {waiting || !row ? (
        <span className="mxf__r meta">{t('app.frame.memberWaiting')}</span>
      ) : row.failed ? (
        <span className="mxf__r meta">{row.error ?? t('app.frame.memberFailed')}</span>
      ) : (
        <Clamp className="mxf__r" long={(row.answer ?? '').length > 140}>
          <MarkdownContent content={row.answer ?? ''} />
        </Clamp>
      )}
    </div>
  );
}

/**
 * An exchange's RESULTS as cards for its board («Columna + tarjetas»: the
 * conversation lives in the spine, ChatExchange.tsx). In the order of the
 * STORY: the plan; the work in the order it happened (lines, connector
 * calls, research, Python, reminders, notes, events, contacts, lists,
 * approvals, failures); the deliverables (documents) last. A Council turn is
 * La Ronda (2 columns), the vote and the deliberation; a Mixing turn is one
 * card per model. Each card's width comes from `spanOf` (Board.tsx).
 */
export function resultBlocks({
  view,
  cards,
  actions,
  multiInfo,
  modelName,
  t,
  lng = 'es',
  receipt = null,
}: {
  view: ExchangeView;
  /** The result cards to show (file versions may have moved to a later exchange). */
  cards: ToolCallRecord[];
  actions: TurnActions;
  multiInfo?: MultiInfo | null;
  modelName?: (id: string) => string | undefined;
  /** Labels what a card becomes in another mesa («Mover a…»); none: no carry. */
  t?: T;
  /** The UI language (figures in «Cómo se hizo»). */
  lng?: string;
  /** The finished run's receipt (each card's «Cómo se hizo» quotes its cost). */
  receipt?: ExchangeReceipt | null;
}): BoardBlock[] {
  const k = view.key;
  const { main, live } = view;

  if (view.kind === 'council' && main) {
    const info = main.councilInfo;
    if (!info) return [];
    // La Ronda (2 columns): seats, votes as arcs, the chosen proposal. It
    // travels as the chosen proposal.
    const chosen = info.votes.find((v) => v.isWinner);
    const out: BoardBlock[] = [
      {
        key: `${k}:ronda`,
        kind: 'ronda',
        span: spanOf('ronda'),
        carry:
          t && chosen && !live
            ? carryOfAnswer(
                memberName(chosen.modelId, chosen.displayName, modelName),
                chosen.proposalText,
                t
              )
            : null,
        node: <CouncilRonda council={info} nameOf={modelName} exchangeKey={k} />,
      },
    ];
    if (info.tally.total > 0)
      out.push({
        key: `${k}:tally`,
        kind: 'tally',
        span: spanOf('tally'),
        node: <CouncilTallyCard council={info} nameOf={modelName} />,
      });
    if (info.votes.length > 0)
      out.push({
        key: `${k}:deliberation`,
        kind: 'deliberation',
        span: spanOf('deliberation'),
        node: <CouncilDeliberation council={info} nameOf={modelName} exchangeKey={k} />,
      });
    return out;
  }

  if (view.kind === 'imagine' && main?.imagineFactory) {
    // Imagine's factory (docs/imagine.md, «Fábrica: la Mesa»): the story
    // (team, checks, fixes, approvals, captures) is the thread
    // (FactoryThread in the spine); the board only holds results: the app
    // running live and, folded, the plan.
    const s = main.imagineFactory;
    // The living graph (FactoryGraph): the team at work, with the app live
    // (or a picked node's criteria) in its floating panel.
    if (s.order.length === 0) return [];
    return [
      {
        key: `${k}:fx-graph`,
        kind: 'fx-graph',
        span: spanOf('fx-graph'),
        node: <FactoryGraph state={s} live={live} />,
      },
    ];
  }

  if (view.kind === 'imagine' && main) {
    // Imagine (MesaAnatomia): Equipo + Vista previa (2 columns) + Plan; at
    // the end the publish approval / Publicado and GitHub (the receipt
    // closes the exchange in the spine).
    const s = main.imagine;
    if (!s) return [];
    const team: BoardBlock = {
      key: `${k}:im-team`,
      kind: 'im-team',
      span: spanOf('im-team'),
      node: <ImagineTeamCard state={s} live={live} />,
    };
    const preview: BoardBlock = {
      key: `${k}:im-preview`,
      kind: 'im-preview',
      span: spanOf('im-preview'),
      node: <ImaginePreviewCard state={s} live={live} />,
    };
    const plan: BoardBlock[] =
      s.plan.length > 0
        ? [
            {
              key: `${k}:im-plan`,
              kind: 'plan',
              span: spanOf('plan'),
              node: <ImaginePlanCard state={s} />,
            },
          ]
        : [];
    // Revisa's checklist, what the team decided for the user, «Solo preguntar».
    const checks: BoardBlock[] =
      s.checks.length > 0
        ? [
            {
              key: `${k}:im-checks`,
              kind: 'im-checks',
              span: spanOf('im-checks'),
              node: <ImagineChecksCard state={s} />,
            },
          ]
        : [];
    const decided: BoardBlock[] =
      s.decisions.length > 0
        ? [
            {
              key: `${k}:im-decided`,
              kind: 'im-decided',
              span: spanOf('im-decided'),
              node: <ImagineDecidedCard state={s} />,
            },
          ]
        : [];
    const ask: BoardBlock[] =
      !live && view.latest && s.version !== null
        ? [
            {
              key: `${k}:im-ask`,
              kind: 'im-ask',
              span: spanOf('im-ask'),
              node: <ImagineAskCard state={s} />,
            },
          ]
        : [];
    if (!live && s.phase === 'failed')
      return [
        team,
        {
          key: `${k}:im-fail`,
          kind: 'im-fail',
          span: spanOf('im-fail'),
          node: (
            <TurnActionsContext.Provider value={actions}>
              <ImagineFailureCard state={s} />
            </TurnActionsContext.Provider>
          ),
        },
        ...(s.version !== null ? [preview] : []),
        ...plan,
        ...checks,
        ...ask,
      ];
    if (live || s.version === null || s.phase !== 'done')
      return [team, preview, ...decided, ...plan, ...checks, ...ask];
    const asking = s.publish?.status === 'pending' && view.latest;
    const publish: BoardBlock = {
      key: `${k}:im-publish`,
      kind: asking ? 'approval' : 'im-published',
      span: spanOf('im-published'),
      node: (
        <ImaginePublishCard
          state={s}
          latest={view.latest}
          messageId={main.serverId ?? (UUID_RE.test(main.id) ? main.id : undefined)}
        />
      ),
    };
    const github: BoardBlock = {
      key: `${k}:im-github`,
      kind: 'im-github',
      span: spanOf('im-github'),
      node: <ImagineGithubCard state={s} />,
    };
    // Te necesita: the approval first, next to the app it would publish
    // (ImaginePublicado 1); once settled, Publicado and GitHub beside the
    // team, the app and the plan after them (ImaginePublicado 2).
    return asking
      ? [publish, preview, team, ...decided, ...plan, ...checks, github, ...ask]
      : [team, publish, github, preview, ...decided, ...plan, ...checks, ...ask];
  }

  if (view.kind === 'mix' && main) {
    const rows = mixRows(main, multiInfo);
    const waiting = live ? Math.max(0, (main.mixinCount ?? 0) - rows.length) : 0;
    return [
      ...rows.map((r, i) => ({
        key: `${k}:member:${r.modelId}:${i}`,
        kind: 'member',
        span: spanOf('member'),
        carry:
          t && !r.failed
            ? carryOfAnswer(memberName(r.modelId, r.name, modelName), r.answer, t)
            : null,
        node: <MixMemberCard row={r} modelName={modelName} />,
      })),
      ...Array.from({ length: waiting }, (_, i) => ({
        key: `${k}:member:waiting:${rows.length + i}`,
        kind: 'member',
        span: spanOf('member'),
        node: <MixMemberCard waiting />,
      })),
    ];
  }

  const story: Array<{ phase: number; at: number; block: BoardBlock }> = [];
  const add = (phase: number, at: number, block: BoardBlock) => story.push({ phase, at, block });

  // The plan is one card (later updates change it in place).
  if (view.plan.length > 0)
    add(PHASE.plan, 0, {
      key: `${k}:plan`,
      kind: 'plan',
      span: spanOf('plan'),
      node: (
        <div className="bcard">
          <ToolCards toolCalls={view.plan} />
        </div>
      ),
    });

  // «Cómo se hizo»: each finished result card can turn to its provenance.
  const runCalls = runCallsOf(view);
  const howOf = (name: string, calls: readonly ToolCallRecord[]) =>
    t && !live
      ? provenanceOf({
          name,
          calls,
          makers: [
            ...new Set(
              calls
                .map((c) => view.owner.get(c))
                .filter((i): i is number => i !== undefined)
                .map((i) => view.items[i]!)
            ),
          ],
          runCalls,
          receipt,
          t,
          lng,
          nameOf: modelName,
        })
      : null;

  const firstAt = (calls: readonly ToolCallRecord[]) =>
    Math.min(Infinity, ...calls.map((c) => view.order.get(c) ?? Infinity));
  const cardActions = view.error ? NO_ACTIONS : actions;

  // Lines (list / read / cancel / complete…): ONE card for the whole exchange
  // (the same file read in three turns is one line, not three cards), at the
  // first call. A line that asks Permitir / Denegar (a native series delete)
  // is its own approval card: same place in the story, same width.
  const asksApproval = (c: ToolCallRecord) =>
    (c.events ?? []).some((e) => e.name === 'approval.request');
  const approvals = view.inline.filter(asksApproval);
  const plainLines = view.inline.filter((c) => !asksApproval(c));
  for (const [kind, lines] of [
    ['lines', plainLines],
    ['approval', approvals],
  ] as const) {
    if (lines.length === 0) continue;
    add(PHASE.work, firstAt(lines), {
      key: `${k}:${kind}`,
      kind,
      span: spanOf(kind),
      node: (
        // An approval IS its own card (.ok): never a card inside a card.
        <div className={kind === 'approval' ? 'bcard__stack turn__inline' : 'bcard turn__inline'}>
          <TurnActionsContext.Provider value={cardActions}>
            <ToolCards toolCalls={[...lines]} />
          </TurnActionsContext.Provider>
        </div>
      ),
    });
  }
  // Connector calls: approval + result, one card per tool.
  for (const [name, calls] of groupToolCalls(view.mcp)) {
    const done = calls.filter((c) => c.result !== undefined);
    add(PHASE.work, firstAt(calls), {
      key: `${k}:mcp:${name}`,
      kind: 'connector',
      span: spanOf('connector'),
      provenance: madeSomething(done) ? howOf(name, done) : null,
      node: (
        <div className="bcard__stack">
          <McpToolCard toolName={name} calls={calls} part="approvals" />
          {done.length > 0 && <McpToolCard toolName={name} calls={done} part="result" />}
        </div>
      ),
    });
  }
  // Result cards: one per tool, at its first call; documents after the work.
  // Versions carried from an earlier exchange are not in `order`: they sit
  // with the rest of their group.
  for (const [name, calls] of groupToolCalls(cards)) {
    // The browser agent: «Navegador» (2 cols while it works, 1 when it ends),
    // its approval card and its result as a normal card (BrowserCards.tsx).
    if (name === 'browse') {
      const at = firstAt(calls);
      const b = browserBlocksOf(calls, live);
      add(PHASE.work, at, {
        key: `${k}:browse`,
        kind: 'browser',
        span: spanOf('browser', { wide: b.wide }),
        node: (
          <div className="bcard__stack">
            <BrowserCard toolName={name} calls={calls} />
          </div>
        ),
      });
      if (b.approval)
        add(PHASE.work, at, {
          key: `${k}:browse:approval`,
          kind: 'approval',
          span: spanOf('approval'),
          node: (
            <div className="bcard__stack">
              <BrowserApprovalCard approval={b.approval} />
            </div>
          ),
        });
      if (b.result)
        add(PHASE.work, at, {
          key: `${k}:browse:result`,
          kind: 'result',
          span: spanOf('browser-result', { wide: Boolean(b.result.table?.rows.length) }),
          provenance: madeSomething(calls) ? howOf(name, calls) : null,
          node: (
            <div className="bcard__stack">
              <BrowserResultCard result={b.result} host={b.view.host} />
            </div>
          ),
        });
      continue;
    }
    const deliverable = DELIVERABLES.has(name);
    const kind = deliverable ? 'deliverable' : 'result';
    add(deliverable ? PHASE.deliverable : PHASE.work, firstAt(calls), {
      key: `${k}:card:${name}`,
      kind,
      span: spanOf(kind, { tool: name, calls }),
      carry: t && !live ? carryOfCalls(name, calls, t) : null,
      provenance:
        calls.every((c) => c.result !== undefined) && madeSomething(calls)
          ? howOf(name, calls)
          : null,
      node: (
        <div className="bcard__stack">
          <TurnActionsContext.Provider value={cardActions}>
            <CallPurposeContext.Provider value={(c) => planStepAt(view, c)}>
              <ToolCardGroup name={name} calls={calls} all={cards} />
            </CallPurposeContext.Provider>
          </TurnActionsContext.Provider>
        </div>
      ),
    });
  }
  return story
    .map((s, i) => ({ ...s, i }))
    .sort((a, b) => a.phase - b.phase || a.at - b.at || a.i - b.i)
    .map((s) => s.block);
}

/** Every call the run made (the plan aside): the receipt's tools. */
export function runCallsOf(view: ExchangeView): ToolCallRecord[] {
  return [...view.inline, ...view.cards, ...view.mcp].sort(
    (a, b) => (view.order.get(a) ?? 0) - (view.order.get(b) ?? 0)
  );
}

/**
 * The quiet line that opens a Council / Mixing reply in the spine: «Consejo
 * · 2 modelos» (the current round while it deliberates) or «4 modelos en
 * paralelo · Sintetizada por X».
 */
export function modeLine(view: ExchangeView, t: T): ReactNode {
  const { main } = view;
  if (!main) return null;
  if (view.kind === 'council') {
    const info = main.councilInfo;
    if (info && info.status === 'running')
      return (
        <>
          <span className="rt-pulse-dot" aria-hidden />
          {councilRoundLabel(info, t)}
        </>
      );
    const n = info?.members.length ?? 0;
    return n > 0
      ? `${t('app.mode.council')} · ${t('app.frame.models', { count: n })}`
      : t('app.mode.council');
  }
  if (view.kind === 'imagine')
    // The factory: the header strip already names it; the thread tells the rest.
    return view.main?.imagineFactory ? null : t('app.imagine.modeLine');
  if (view.kind === 'mix') {
    const count = Math.max(mixRows(main).length, main.mixinCount ?? 0);
    const parts = [count > 0 ? t('app.frame.parallel', { count }) : t('app.mode.mixin')];
    if (view.who && !view.live) parts.push(view.who);
    return parts.join(' · ');
  }
  // The browser agent: «Navegador · en la computadora en la nube».
  if (view.cards.some((c) => c.name === 'browse')) return t('app.browser.modeLine');
  return null;
}

/** The agent's prose for the spine: a Council reply reads its consensus
 *  answer (historical whole-answer ```text fences unwrapped). */
export function proseOf(view: ExchangeView, m: ChatMessage): string {
  if (view.kind === 'council' && m === view.main && m.councilInfo?.answer)
    return unwrapWholePresentationFence(m.councilInfo.answer).trim();
  if (view.kind === 'council' || view.kind === 'mix')
    return unwrapWholePresentationFence(m.content ?? '').trim();
  return m.content ?? '';
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Quiet actions under a finished answer: copy, regenerate, feedback (persisted). */
export function TurnFoot({
  msg,
  running,
  onRegenerate,
  note,
}: {
  msg: ChatMessage;
  running: boolean;
  onRegenerate?: () => void;
  /** Who answered, when it differs from the frame's header. */
  note?: string | null;
}) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  const [feedback, setFeedback] = useState<'helpful' | 'unhelpful' | null>(
    msg.feedback === 'up' ? 'helpful' : msg.feedback === 'down' ? 'unhelpful' : null
  );
  // Persisted replies carry their DB id (hydrated `id`, or `serverId` from the
  // live stream); incognito/local ones only keep the local state.
  const persistedId = msg.serverId ?? (UUID_RE.test(msg.id) ? msg.id : undefined);
  const toggleFeedback = (v: 'helpful' | 'unhelpful') => {
    const next = feedback === v ? null : v;
    setFeedback(next);
    if (!persistedId) return;
    void apiPut(`/conversations/messages/${encodeURIComponent(persistedId)}/feedback`, {
      value: next === 'helpful' ? 'up' : next === 'unhelpful' ? 'down' : null,
    }).catch(() => {});
  };
  const handleCopy = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(msg.content || '');
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard unavailable: nothing to do.
    }
  }, [msg.content]);
  if (running || msg.isError) return null;
  return (
    <div className="msg-actions turnf__foot">
      <button
        type="button"
        onClick={handleCopy}
        className="msg-action"
        aria-label={copied ? t('chat.message.copied') : t('chat.message.copyButton')}
        title={copied ? t('chat.message.copiedShort') : t('chat.message.copyButton')}
      >
        <Icon name={copied ? 'check' : 'copy'} size={14} />
      </button>
      <button
        type="button"
        onClick={() => onRegenerate?.()}
        className="msg-action"
        aria-label={t('chat.message.regenerateAria')}
        title={t('chat.message.regenerateAria')}
      >
        <Icon name="refresh" size={14} />
      </button>
      {(['helpful', 'unhelpful'] as const).map((v) => (
        <button
          key={v}
          type="button"
          onClick={() => toggleFeedback(v)}
          className="msg-action"
          aria-pressed={feedback === v}
          style={{
            color:
              feedback === v ? (v === 'helpful' ? 'var(--success)' : 'var(--danger)') : undefined,
          }}
          aria-label={t(v === 'helpful' ? 'chat.message.thumbsUp' : 'chat.message.thumbsDown')}
          title={t(v === 'helpful' ? 'chat.message.thumbsUpTitle' : 'chat.message.thumbsDownTitle')}
        >
          <svg
            width="14"
            height="14"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth={1.75}
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden
          >
            <path
              d={
                v === 'helpful'
                  ? 'M7 11v9H4v-9zM7 11l4-8a2.5 2.5 0 0 1 2.5 2.5V9h5.2a2 2 0 0 1 2 2.3l-1.2 7A2 2 0 0 1 17.5 20H7'
                  : 'M17 13V4h3v9zM17 13l-4 8a2.5 2.5 0 0 1-2.5-2.5V15H5.3a2 2 0 0 1-2-2.3l1.2-7A2 2 0 0 1 6.5 4H17'
              }
            />
          </svg>
        </button>
      ))}
      {note && <span className="meta turnf__by">{note}</span>}
    </div>
  );
}
