import { useCallback, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { questionOf } from '../tool-cards/QuestionCard';
import { SkillChips } from '../tool-cards/LoadSkillCard';
import { IncognitoChip } from '../IncognitoChip';
import { TurnActionsContext } from '../../lib/turn-actions';
import { TurnFailedContext, TurnRunningContext } from '../../lib/turn-running';
import { readCreateFileResult } from '../../lib/deliverables';
import { MesaStateContext, type MesaArtifacts } from '../../lib/mesa';
import type { ChatMessage, MultiInfo, ToolCallRecord } from '../../types/chat';
import { boardColumns } from './Board';
import {
  RunStatus,
  TurnFoot,
  resultBlocks,
  runCallsOf,
  viewExchange,
  type ExchangeView,
} from './turn-parts';
import { exchangeReceipt } from '../../lib/receipt';
import { ChatExchange } from './ChatExchange';
import { MesaStrip } from '../mesa/MesaStrip';
import { seatNames } from '../../lib/seating';
import { IMAGINE_TEAM_VOICES, voiceOf } from '../../lib/voices';
import { roleVoiceOf } from '../../lib/imagine-factory';
import type { ComposerMode } from '../../lib/modes';

interface Exchange {
  key: string;
  request?: ChatMessage;
  /** The agent's messages and the user's answers to its questions, in order. */
  replies: Array<{ msg: ChatMessage; index: number }>;
}

/** True when the agent message ends waiting for an answer (ask_user / needs_clarification). */
function asksQuestion(m: ChatMessage | undefined): boolean {
  return Boolean(
    m &&
    m.role === 'assistant' &&
    !m.isError &&
    (m.toolCalls ?? []).some((c) => questionOf(c) !== null)
  );
}

/** Groups the thread into exchanges: a request and the agent turns that answer it. */
export function groupExchanges(messages: readonly ChatMessage[]): Exchange[] {
  const out: Exchange[] = [];
  messages.forEach((msg, index) => {
    const current = out[out.length - 1];
    const previous = messages[index - 1];
    if (msg.role === 'user' && current && asksQuestion(previous)) {
      // An answer to the agent's question stays in the same exchange.
      current.replies.push({ msg, index });
    } else if (msg.role === 'user') {
      out.push({ key: msg.id || `x${index}`, request: msg, replies: [] });
    } else if (current) {
      current.replies.push({ msg, index });
    } else {
      out.push({ key: msg.id || `x${index}`, replies: [{ msg, index }] });
    }
  });
  return out;
}

/**
 * One file per name across the whole Mesa: when a later exchange rewrote a
 * file, the earlier versions move into that exchange's cards, so the file
 * shows ONCE (the latest) with «N versiones» (CreateFileCard counts them).
 */
export function collapseFileVersions(cardsPer: readonly ToolCallRecord[][]): ToolCallRecord[][] {
  const fileName = (c: ToolCallRecord) =>
    c.name === 'create_file' ? (readCreateFileResult(c.result)?.filename ?? null) : null;
  const lastAt = new Map<string, number>();
  cardsPer.forEach((cards, i) =>
    cards.forEach((c) => {
      const name = fileName(c);
      if (name) lastAt.set(name, i);
    })
  );
  const carried: ToolCallRecord[][] = cardsPer.map(() => []);
  const kept = cardsPer.map((cards, i) =>
    cards.filter((c) => {
      const name = fileName(c);
      const last = name ? lastAt.get(name)! : i;
      if (last === i) return true;
      carried[last]!.push(c);
      return false;
    })
  );
  return kept.map((cards, i) => [...carried[i]!, ...cards]);
}

/** DOM id of an exchange inside the Mesa (results jump back to it). */
export function exchangeDomId(key: string): string {
  return `mx-${key.replace(/[^a-zA-Z0-9_-]/g, '')}`;
}

function firstLine(text: string): string {
  return (
    text
      .split(/\n+/)
      .find((l) => l.trim())
      ?.trim() ?? ''
  );
}

/** The board's outer width, tracked as it resizes (0 until measured). */
function useBoardWidth(): [(el: HTMLElement | null) => void, number, number] {
  const [size, setSize] = useState<[number, number]>([0, 0]);
  const ro = useRef<ResizeObserver | null>(null);
  const bind = useCallback((el: HTMLElement | null) => {
    ro.current?.disconnect();
    ro.current = null;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const read = () => {
      const style = getComputedStyle(el);
      const pad = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight);
      const outer = el.offsetWidth;
      const inner = el.clientWidth - (Number.isFinite(pad) ? pad : 0);
      setSize((prev) => (prev[0] === outer && prev[1] === inner ? prev : [outer, inner]));
    };
    ro.current = new ResizeObserver(read);
    ro.current.observe(el);
    read();
  }, []);
  return [bind, size[0], size[1]];
}

/** Gap between cards on the board (px). */
const BOARD_GAP = 16;

/**
 * The Mesa: ONE bordered panel per conversation (the landing hero frame). Its
 * header strip says it once («Auto · model», skills, the latest run's
 * status); below it, ONE board that scrolls inside the panel. Everything the
 * Mesa holds reads as ONE conversation in «Columna + tarjetas»: every
 * exchange is the same spine (your bubble right, the agent's prose left,
 * question lines, the activity line, in the composer's column) and only its
 * RESULTS are cards, on a board at the panel's full width directly under the
 * prose that explains them (ChatExchange.tsx; Board.tsx: 1 column on phones,
 * 2 ≥768px, 3 ≥1280px, 4 ≥1800px, each card as wide as its element). The
 * Council and Mixing follow the same rule (per-model cards under the
 * synthesis). `footer` («Ir al final») is a strip at the panel's bottom
 * edge, inside it.
 */
export function Exchanges({
  messages,
  streaming,
  newMessageIds,
  auto,
  onRegenerate,
  modelName,
  multiInfo,
  mesa,
  older = false,
  flowRef,
  footer,
  incognito = false,
  mesaId = null,
  fixedName,
  fixedVoice,
}: {
  messages: ChatMessage[];
  userName?: string;
  streaming: boolean;
  newMessageIds: Set<string>;
  /** The composer is on «Automático» (labels the model «Auto · model»). */
  auto: boolean;
  onRegenerate: (index: number) => void;
  /** Display name for a model id (never print raw ids). */
  modelName?: (id: string) => string | undefined;
  multiInfo?: MultiInfo | null;
  /** The Mesa's server state (current reminder status). */
  mesa?: MesaArtifacts;
  /** Every exchange is history (none is the latest): rendered settled. */
  older?: boolean;
  /** Binds the board's scroller (stick-to-bottom). */
  flowRef?: (el: HTMLElement | null) => void;
  /** A strip at the panel's bottom edge, below the board («Ir al final»). */
  footer?: ReactNode;
  /** An incognito Mesa: the header shows the same small chip, nothing else. */
  incognito?: boolean;
  /** The mesa's id (its tab); none for a new or incognito mesa. */
  mesaId?: string | null;
  /** Único with a fixed model: the strip reads just its name (never «Auto · …»). */
  fixedName?: string;
  fixedVoice?: string;
}) {
  const { t, i18n } = useTranslation();
  const [bindWidth, outer, inner] = useBoardWidth();
  const cols = outer > 0 ? boardColumns(outer, inner, BOARD_GAP) : 1;
  const bindBoard = useCallback(
    (el: HTMLElement | null) => {
      flowRef?.(el);
      bindWidth(el);
    },
    [flowRef, bindWidth]
  );
  const exchanges = groupExchanges(messages);
  const views: ExchangeView[] = exchanges.map((ex, i) => {
    const latest = i === exchanges.length - 1 && !older;
    return viewExchange(
      { key: ex.key, request: ex.request, items: ex.replies.map((r) => r.msg) },
      { running: streaming && latest, latest, auto, t: t as never, modelName }
    );
  });
  const cardsPer = collapseFileVersions(views.map((v) => v.cards));
  // The run's receipt (Recibo) of each finished exchange.
  const receipts = views.map((v) =>
    v.live || v.state === 'failed'
      ? null
      : exchangeReceipt(v.replies, v.steps, runCallsOf(v), t as never, modelName)
  );

  const last = views[views.length - 1];
  // Who is answering now: the latest exchange that names a model.
  const named = [...views]
    .reverse()
    .find((v) => v.who || v.kind === 'council' || v.kind === 'mix' || v.kind === 'imagine');
  // Mixing names the mode and how many models («Mezcla · 4 modelos»); who
  // synthesized it stays inside its combined card.
  const mixCount = (v: ExchangeView) =>
    Math.max(v.main?.mixinMembers?.length ?? 0, v.main?.mixinCount ?? 0);
  const members = named?.main?.councilInfo?.members ?? [];
  const factory = named?.kind === 'imagine' ? named.main?.imagineFactory : undefined;
  const chip =
    named?.kind === 'imagine'
      ? factory && factory.team.length > 0
        ? t('app.factory.modeLine', { count: factory.team.length })
        : t('app.imagine.modeLine')
      : last?.live && last.kind === 'single' && !last.who
        ? auto
          ? 'Auto'
          : (fixedName ?? null)
        : named?.kind === 'mix'
          ? mixCount(named) > 0
            ? t('app.frame.mixChip', { count: mixCount(named) })
            : t('app.mode.mixin')
          : named?.kind === 'council'
            ? members.length > 0
              ? `${t('app.mode.council')} · ${seatNames(
                  members.map((m) => ({
                    key: m.modelId,
                    id: m.modelId,
                    provider: m.provider,
                    name: m.displayName ?? m.modelId,
                    voice: '',
                  }))
                ).join(', ')}`
              : t('app.mode.council')
            : named
              ? named.who
              : fixedName && !auto
                ? fixedName
                : null;
  // The mode drawn in the strip, with the voices of who sits at the mesa.
  const stripMode: ComposerMode =
    named?.kind === 'council'
      ? 'council'
      : named?.kind === 'mix'
        ? 'mixin'
        : named?.kind === 'imagine'
          ? 'imagine'
          : 'single';
  const stripVoices: string[] | undefined =
    named?.kind === 'imagine'
      ? factory
        ? factory.team.map((m) => roleVoiceOf(m.role))
        : [...IMAGINE_TEAM_VOICES]
      : named?.kind === 'council'
        ? members.map((m) => voiceOf({ id: m.modelId, name: m.displayName, provider: m.provider }))
        : named?.kind === 'mix'
          ? (named.main?.mixinMembers ?? []).map((m) =>
              voiceOf({ id: m.modelId, name: m.name, provider: m.provider })
            )
          : named?.main?.model && named.main.provider !== 'multi'
            ? [voiceOf({ id: named.main.model, provider: named.main.provider })]
            : fixedVoice
              ? [fixedVoice]
              : undefined;
  // Why Auto picked the model (latest reply that carries a routing reason).
  const routeReason = auto
    ? [...messages].reverse().find((m) => m.routeReason)?.routeReason
    : undefined;
  const chipTitle = routeReason?.summary
    ? i18n.language?.startsWith('es')
      ? routeReason.summary.es
      : routeReason.summary.en
    : undefined;
  const skills = views.flatMap((v) => v.skills);
  const reminderStatus = new Map((mesa?.reminders ?? []).map((r) => [r.id, r.status]));

  const regenerate = (i: number) => {
    const ex = exchanges[i]!;
    const agent = ex.replies.filter((r) => r.msg.role === 'assistant');
    const lastReply = agent[agent.length - 1];
    if (lastReply) return () => onRegenerate(lastReply.index);
    // A request that got no reply (failed before answering, or stopped):
    // «Reintentar» sends it again from right after it.
    const at = ex.request ? messages.indexOf(ex.request) : -1;
    return at >= 0 ? () => onRegenerate(at + 1) : undefined;
  };
  const actions = views.map((v, i) => ({
    retry: v.latest && !streaming ? regenerate(i) : undefined,
  }));

  return (
    <MesaStateContext.Provider value={reminderStatus}>
      <article className="frame turnf mesaf" data-running={last?.live || undefined}>
        {/* The app's top bar already carries the brand: the strip holds the
            handle, who sits at the mesa, the skills, the latest run's
            status and the mesa's controls (FranjaDeMesa). */}
        <MesaStrip
          mesaId={mesaId}
          mode={stripMode}
          voices={stripVoices}
          label={chip}
          labelShort={
            named?.kind === 'council' && members.length > 0
              ? `${t('app.mode.council')} · ${t('app.frame.models', { count: members.length })}`
              : null
          }
          labelTitle={chipTitle}
          skills={skills.length > 0 ? <SkillChips calls={skills} /> : null}
          incognito={incognito ? <IncognitoChip /> : null}
          status={last ? <RunStatus view={last} receipt={receipts[receipts.length - 1]} /> : null}
        />
        <div className="mesaf__board" ref={bindBoard} data-cols={cols}>
          <div className="board">
            {views.map((v, i) => {
              const ex = exchanges[i]!;
              const isNew = newMessageIds.has((ex.request ?? ex.replies[0]?.msg)?.id ?? '');
              const foot = v.main && (
                <TurnFoot
                  msg={v.main}
                  running={v.live}
                  onRegenerate={regenerate(i)}
                  note={v.kind === 'single' && v.who && v.who !== chip ? v.who : null}
                />
              );
              const blocks = resultBlocks({
                view: v,
                cards: cardsPer[i]!,
                actions: actions[i]!,
                multiInfo: v.latest ? multiInfo : null,
                modelName,
                t: t as never,
                lng: i18n.language,
                receipt: receipts[i],
              });
              return (
                <section
                  key={v.key}
                  id={exchangeDomId(v.key)}
                  className={`mx ${isNew ? 'rt-resolve' : ''}`}
                  data-board={blocks.length > 0 || undefined}
                  data-settled={(!v.live && !v.latest) || undefined}
                  aria-label={v.request ? firstLine(v.request.content) : undefined}
                >
                  <TurnActionsContext.Provider value={actions[i]!}>
                    <TurnRunningContext.Provider value={v.live}>
                      <TurnFailedContext.Provider value={v.state === 'failed'}>
                        <ChatExchange
                          view={v}
                          foot={foot}
                          blocks={blocks}
                          cols={cols}
                          gap={BOARD_GAP}
                          receipt={receipts[i]}
                        />
                      </TurnFailedContext.Provider>
                    </TurnRunningContext.Provider>
                  </TurnActionsContext.Provider>
                </section>
              );
            })}
          </div>
        </div>
        {footer && <div className="mesaf__foot">{footer}</div>}
      </article>
    </MesaStateContext.Provider>
  );
}
