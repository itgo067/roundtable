import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import { voiceOf } from '../lib/voices';
import { MarkdownContent } from './MarkdownContent';
import type { CouncilInfo, CouncilVote } from '../types/chat';
import { Clamp } from './ui/Clamp';
import { Icon } from './ui/Icon';
import { cleanModelName, prettyModelId, providerName } from '../lib/model-labels';
import { firstSentence } from '../lib/council-answer';
import { seatModelId, seatNames, seatNumber } from '../lib/seating';
import {
  RONDA_VIEW,
  SELF_VOTE_RADIUS,
  allTargetsKnown,
  rondaPhase,
  seatPositions,
  voteCounts,
  voteTargets,
  votePath,
} from '../lib/ronda';

/*
 * The Council as RESULT CARDS on the Mesa board (the «Columna + tarjetas»
 * rule: the question is the bubble and the synthesis is the agent's prose in
 * the spine; the per-model material is cards under it). In the landing's
 * quiet language (apps/landing Council.astro, `.co`):
 * - `CouncilRonda`: La Ronda (design system `Ronda`, 2 columns): the
 *   seats around the ring in their fixed voices, the votes as arcs, the
 *   proposals with their votes and «Elegida»; live it follows the
 *   Council's events (deliberan → se sientan → votan → gana);
 * - `CouncilTallyCard`: «Votación», one bar per proposal that got votes;
 * - `CouncilDeliberation`: collapsed «Ver cómo deliberó el consejo · paso a
 *   paso», a one-line stepper and one row per model, the chosen one marked
 *   with a small accent check and an accent hairline (never a filled row),
 *   risk / requested improvement as neutral labels clamped to two lines.
 */

/** A member's voice dot: the FIXED voice of its model family (lib/voices). */
function Dot({ color }: { color: string }) {
  return <span aria-hidden className="dot" style={{ background: color }} />;
}

type NameOf = (modelId: string) => string | undefined;

/** A display name for a member: the catalogue name, else its stored name
 *  unless that is only the raw id, else the prettified id; never a build
 *  suffix. `modelId` may be a SEAT id («gpt-4o#2», a model seated again):
 *  the name is its model's, numbered from its second seat («GPT-4o 2»). */
export function memberName(modelId: string, displayName?: string, nameOf?: NameOf): string {
  const model = seatModelId(modelId);
  const known = nameOf?.(model) ?? (model !== modelId ? nameOf?.(modelId) : undefined);
  const stored =
    displayName && displayName !== modelId && displayName !== model ? displayName : undefined;
  const name = cleanModelName(known ?? stored ?? prettyModelId(model));
  const n = seatNumber(modelId);
  return n > 1 ? `${name} ${n}` : name;
}

/**
 * Names for a Council's seats: a model seated more than once reads with its
 * angle («Claude Haiku · ángulo Crítico»), so its seats are told apart; any
 * other seat is its model's name.
 */
export function seatLabeler(
  council: Pick<CouncilInfo, 'members' | 'votes'>,
  t: (key: string, o?: Record<string, unknown>) => string,
  nameOf?: NameOf
): (seatId: string, displayName?: string) => string {
  const perModel = new Map<string, number>();
  for (const m of council.members) {
    const model = seatModelId(m.modelId);
    perModel.set(model, (perModel.get(model) ?? 0) + 1);
  }
  return (seatId, displayName) => {
    const member = council.members.find((m) => m.modelId === seatId);
    const shown = displayName ?? member?.displayName;
    const model = seatModelId(seatId);
    if ((perModel.get(model) ?? 0) < 2) return memberName(seatId, shown, nameOf);
    const angle = member?.angle ?? council.votes.find((v) => v.modelId === seatId)?.angle;
    const base = memberName(model, shown, nameOf);
    return angle
      ? t('chat.council.seatWithAngle', { name: base, angle: t(`chat.council.angle.${angle}`) })
      : memberName(seatId, shown, nameOf);
  };
}

type StepKey = 'proposals' | 'debate' | 'vote';

const STEP_INDEX: Record<NonNullable<CouncilInfo['currentRoundKind']>, number> = {
  proposals: 1,
  debate: 2,
  vote: 3,
  synthesis: 4,
};

const STEPS: Array<{ key: StepKey; n: number }> = [
  { key: 'proposals', n: 1 },
  { key: 'debate', n: 2 },
  { key: 'vote', n: 3 },
];

/** True when the member backed the chosen proposal. */
const backsWinner = (v: CouncilVote) => v.isWinner || v.vote === 'for' || v.vote === 'changed';

/* ── The cards: one per model and the vote ── */

/** What the Council is doing now (the quiet line in the spine while it runs). */
export function councilRoundLabel(council: CouncilInfo, t: (k: string) => string): string {
  return council.currentRoundKind === 'proposals'
    ? t('chat.council.proposalsCollecting')
    : council.currentRoundKind === 'debate'
      ? t('chat.council.debateInProgress')
      : council.currentRoundKind === 'vote'
        ? t('chat.council.votingInProgress')
        : t('chat.council.synthesizing');
}

/** A member's voice (fixed per model family, never by seat order). */
export function councilDotOf(council: CouncilInfo): (modelId: string) => string {
  return (modelId) => {
    const m = council.members.find((x) => x.modelId === modelId);
    return voiceOf({ id: modelId, name: m?.displayName, provider: m?.provider });
  };
}

/** The DOM event the Ronda's «Ver cómo deliberó el consejo» sends to its
 *  exchange's deliberation card (it opens and comes into view). */
export const OPEN_DELIBERATION = 'rt:council-deliberation';

/**
 * La Ronda (design system `Ronda`, 2 columns): the models seated around the
 * ring in their fixed voices, each vote an arc from the voter to the
 * proposal it backed, the chosen proposal marked; the proposals listed
 * beside it with their votes and «Elegida». Live it follows the Council's
 * own events: while they deliberate a cobalt arc turns and the seats sit as
 * their proposals arrive; the arcs draw as the votes are cast; on the
 * decision the winner's seat pulses and its proposal lights up. When the
 * turn ends it holds the final state; reduced motion paints it at once.
 */
export function CouncilRonda({
  council,
  nameOf,
  exchangeKey,
}: {
  council: CouncilInfo;
  nameOf?: NameOf;
  /** The exchange it belongs to (its deliberation card listens for it). */
  exchangeKey?: string;
}) {
  const { t } = useTranslation();
  const phase = rondaPhase(council);
  const live = phase !== 'done';
  const voice = councilDotOf(council);
  const seats = seatPositions(council.members.length);
  const at = new Map(council.members.map((m, i) => [m.modelId, seats[i]!]));
  const byId = new Map(council.votes.map((v) => [v.modelId, v]));
  const label = seatLabeler(council, t, nameOf);
  const names = council.members.map((m) => label(m.modelId, m.displayName));
  const nameById = new Map(council.members.map((m, i) => [m.modelId, names[i]!]));
  const shorts = seatNames(
    council.members.map((m, i) => ({
      key: m.modelId,
      id: m.modelId,
      name: names[i]!,
      provider: m.provider,
      voice: '',
    }))
  );
  const winner = council.winnerModelId || council.votes.find((v) => v.isWinner)?.modelId || '';
  const targets = voteTargets(council);
  const counts = voteCounts(council);
  const known = allTargetsKnown(council);
  const drawn = new Set<string>();
  const arcs = [...targets.entries()].flatMap(([from, to], i) => {
    const a = at.get(from);
    const b = at.get(to);
    if (!a || !b) return [];
    const outward = drawn.has(`${to}>${from}`);
    drawn.add(`${from}>${to}`);
    return [{ from, to, d: from === to ? null : votePath(a, b, outward), at: a, i }];
  });
  const seated = (id: string) => {
    const v = byId.get(id);
    return Boolean(v && (v.proposalText || v.approachLabel));
  };
  const deliberating = phase === 'deliberate';
  const meta = live
    ? councilRoundLabel(council, t)
    : council.tally.total > 0
      ? t('app.council.rondaClosed', { for: council.tally.for, total: council.tally.total })
      : '';
  const rows = council.members.filter((m) => seated(m.modelId) || live);
  return (
    <article
      className="bcard ronda"
      data-phase={phase}
      aria-label={t('app.council.rondaAria')}
      aria-busy={live || undefined}
    >
      <header className="ronda__head">
        <p className="tag">
          <Icon name="council" size={14} />
          <span>
            {t('app.mode.council')} · {t('app.frame.models', { count: council.members.length })}
          </span>
        </p>
        {meta && <span className="meta tnum">{meta}</span>}
      </header>
      <div className="ronda__body">
        <svg
          viewBox={`0 0 ${RONDA_VIEW.w} ${RONDA_VIEW.h}`}
          className="ronda__scene"
          aria-hidden
          focusable="false"
        >
          <circle cx={RONDA_VIEW.cx} cy={RONDA_VIEW.cy} r={RONDA_VIEW.r} className="ronda__table" />
          {deliberating && (
            <circle
              cx={RONDA_VIEW.cx}
              cy={RONDA_VIEW.cy}
              r={RONDA_VIEW.r}
              className="ronda__think"
            />
          )}
          {arcs.map((a) =>
            a.d ? (
              <path
                key={`${a.from}>${a.to}`}
                d={a.d}
                className="ronda__vote"
                style={{ stroke: voice(a.from), ['--i' as string]: a.i } as CSSProperties}
              />
            ) : (
              // A vote for its own proposal: a halo in its voice around the seat.
              <circle
                key={`${a.from}>${a.to}`}
                cx={a.at.x}
                cy={a.at.y}
                r={SELF_VOTE_RADIUS}
                className="ronda__vote ronda__vote--self"
                style={{ stroke: voice(a.from), ['--i' as string]: a.i } as CSSProperties}
              />
            )
          )}
          {council.members.map((m, i) => {
            const p = seats[i]!;
            const isIn = seated(m.modelId);
            return (
              <g key={m.modelId}>
                <circle
                  cx={p.x}
                  cy={p.y}
                  r={13}
                  className="ronda__seat"
                  data-in={isIn || undefined}
                  data-win={m.modelId === winner || undefined}
                  style={
                    {
                      fill: isIn ? voice(m.modelId) : undefined,
                      ['--i' as string]: i,
                    } as CSSProperties
                  }
                />
                <text x={p.label.x} y={p.label.y} className="ronda__lbl">
                  {shorts[i]}
                </text>
              </g>
            );
          })}
        </svg>
        <ol className="ronda__props">
          {rows.map((m, i) => {
            const v = byId.get(m.modelId);
            const failed = v?.vote === 'against' && !v.proposalText;
            const title = v
              ? firstSentence(v.approachLabel || v.proposalText || '')
              : t('app.council.thinking');
            const n = counts.get(m.modelId) ?? 0;
            const chosen = m.modelId === winner;
            const showVotes = (known || chosen) && targets.size > 0;
            return (
              <li
                key={m.modelId}
                className="ronda__prop"
                data-chosen={chosen || undefined}
                data-waiting={!v || undefined}
                style={{ ['--i' as string]: i } as CSSProperties}
              >
                <i aria-hidden className="dot" style={{ background: voice(m.modelId) }} />
                <div>
                  <b>{failed ? t('app.council.rondaFailed') : title}</b>
                  <span className="meta tnum">
                    {nameById.get(m.modelId)}
                    {showVotes && <> · {t('app.council.votes', { count: n })}</>}
                    {chosen && (
                      <>
                        {' · '}
                        <em className="ronda__chosen">{t('app.frame.chosen')}</em>
                      </>
                    )}
                  </span>
                </div>
              </li>
            );
          })}
        </ol>
        {arcs.length > 0 && (
          <ul className="sr-only">
            {arcs.map((a) => (
              <li key={`${a.from}>${a.to}`}>
                {t('app.council.votedForSr', {
                  voter: nameById.get(a.from) ?? '',
                  author: nameById.get(a.to) ?? '',
                })}
              </li>
            ))}
          </ul>
        )}
      </div>
      {council.votes.length > 0 && exchangeKey && (
        <footer className="ronda__foot">
          <button
            type="button"
            className="link-btn"
            onClick={() =>
              window.dispatchEvent(new CustomEvent(OPEN_DELIBERATION, { detail: exchangeKey }))
            }
          >
            {t('app.council.seeDeliberation')}
          </button>
        </footer>
      )}
    </article>
  );
}

/**
 * «Votación»: one bar per proposal that got votes (its author's voice and
 * name, the winner first and in ink); older turns that only know the votes
 * for the winner read «Propuesta ganadora» / «Otras propuestas».
 */
export function CouncilTallyCard({ council, nameOf }: { council: CouncilInfo; nameOf?: NameOf }) {
  const { t } = useTranslation();
  const { for: votesFor, total } = council.tally;
  if (total <= 0) return null;
  const voice = councilDotOf(council);
  const winnerId = council.winnerModelId || council.votes.find((v) => v.isWinner)?.modelId || '';
  const label = seatLabeler(council, t, nameOf);
  const nameFor = (id: string) => label(id);
  const counts = voteCounts(council);
  const rows: Array<{ key: string; label: string; n: number; win: boolean; dot?: string }> =
    allTargetsKnown(council) && counts.size > 0
      ? [...counts.entries()]
          .map(([id, n]) => ({
            key: id,
            label: nameFor(id),
            n,
            win: id === winnerId,
            dot: voice(id),
          }))
          .sort((a, b) => Number(b.win) - Number(a.win) || b.n - a.n)
      : [
          {
            key: 'win',
            label: winnerId ? nameFor(winnerId) : t('app.council.winner'),
            n: votesFor,
            win: true,
            dot: winnerId ? voice(winnerId) : undefined,
          },
          ...(total - votesFor > 0
            ? [{ key: 'rest', label: t('app.council.others'), n: total - votesFor, win: false }]
            : []),
        ];
  const sum = Math.max(
    1,
    total,
    rows.reduce((a, r) => a + r.n, 0)
  );
  return (
    <div className="bcard tally">
      <p className="meta">{t('app.council.voteLabel')}</p>
      {rows.map((r) => (
        <div key={r.key} className={`tally__row${r.win ? ' is-win' : ''}`}>
          <span className="tally__who">
            {r.dot && <Dot color={r.dot} />}
            <span className="truncate">{r.label}</span>
          </span>
          <span className="tally__bar">
            <span style={{ width: `${(r.n / sum) * 100}%` }} />
          </span>
          <span className="tnum">{t('app.council.votes', { count: r.n })}</span>
        </div>
      ))}
    </div>
  );
}

/* ── The deliberation, step by step (collapsed, its own card) ── */

function DeliberationRow({
  vote,
  step,
  name,
  winnerName,
  targetName,
  dotColor,
}: {
  vote: CouncilVote;
  step: StepKey;
  name: string;
  winnerName: string | null;
  /** Whose proposal it voted for, when known. */
  targetName?: string;
  dotColor: string;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const full = step === 'proposals' ? vote.proposalText?.trim() : undefined;
  return (
    <li className="cx__row" data-winner={vote.isWinner || undefined}>
      <p className="cx__who">
        <Dot color={dotColor} />
        <strong>{name}</strong>
        <span className="meta">{providerName(vote.provider)}</span>
        {vote.isWinner && (
          <span className="cx__chosen">
            <Icon name="check" size={12} />
            {t('app.frame.chosen')}
          </span>
        )}
      </p>
      {step === 'proposals' && (
        <>
          <p className="cx__text">{firstSentence(vote.approachLabel || vote.proposalText || '')}</p>
          {full && (
            <button
              type="button"
              className="co__more"
              aria-expanded={open}
              onClick={() => setOpen((v) => !v)}
            >
              {open ? t('app.frame.hideProposal') : t('app.frame.seeProposal')}
            </button>
          )}
          {open && full && (
            <div className="co__full rt-resolve">
              <MarkdownContent content={full} />
              {vote.sources && vote.sources.length > 0 && (
                <div className="cx__sources">
                  <p className="meta">{t('chat.council.sourcesLabel')}</p>
                  <ol>
                    {vote.sources.map((s, i) => (
                      <li key={i}>
                        <a href={s.url} target="_blank" rel="noreferrer">
                          {s.title}
                        </a>
                      </li>
                    ))}
                  </ol>
                </div>
              )}
            </div>
          )}
        </>
      )}
      {step === 'debate' && (
        <Clamp long={(vote.debateText ?? '').length > 160}>
          <p className="cx__text">
            {vote.debateText
              ? vote.debateText.replace(/[#*_`]+/g, '').trim()
              : t('chat.council.summary.debateMissing')}
          </p>
        </Clamp>
      )}
      {step === 'vote' && (
        <>
          <p className="cx__vote meta">
            {targetName
              ? t('app.frame.votedFor', { name: targetName })
              : winnerName && vote.vote !== 'pending'
                ? t('app.frame.votedFor', {
                    name: backsWinner(vote) ? winnerName : t('app.frame.otherProposal'),
                  })
                : t('chat.council.summary.voteMissing')}
            {vote.confidence && (
              <> · {t(`chat.council.confidence.${vote.confidence}`).toLowerCase()}</>
            )}
          </p>
          {vote.voteReason && <p className="cx__text">{vote.voteReason}</p>}
          {vote.risk && (
            <Clamp long={vote.risk.length > 160}>
              <p className="cx__note">
                <span className="cx__k">{t('app.frame.risk')}</span> {vote.risk}
              </p>
            </Clamp>
          )}
          {vote.voteImprovement && (
            <Clamp long={vote.voteImprovement.length > 160}>
              <p className="cx__note">
                <span className="cx__k">{t('app.frame.improvement')}</span> {vote.voteImprovement}
              </p>
            </Clamp>
          )}
        </>
      )}
    </li>
  );
}

/** «Ver cómo deliberó el consejo · paso a paso», collapsed, as its own card. */
export function CouncilDeliberation({
  council,
  nameOf,
  exchangeKey,
}: {
  council: CouncilInfo;
  nameOf?: NameOf;
  /** Its exchange: the Ronda's «Ver cómo deliberó el consejo» opens it. */
  exchangeKey?: string;
}) {
  const { t } = useTranslation();
  const rootRef = useRef<HTMLDivElement>(null);
  const isRunning = council.status === 'running';
  const dotOf = councilDotOf(council);
  const currentStep = isRunning ? STEP_INDEX[council.currentRoundKind ?? 'proposals'] : 4;
  const liveStep: StepKey =
    council.currentRoundKind === 'debate'
      ? 'debate'
      : council.currentRoundKind === 'vote'
        ? 'vote'
        : 'proposals';
  const [open, setOpen] = useState(false);
  const [step, setStep] = useState<StepKey>(isRunning ? liveStep : 'vote');
  const [touched, setTouched] = useState(false);
  useEffect(() => {
    if (isRunning && !touched) setStep(liveStep);
  }, [isRunning, touched, liveStep]);
  const select = useCallback((key: StepKey) => {
    setTouched(true);
    setStep(key);
  }, []);
  useEffect(() => {
    if (!exchangeKey) return;
    const onOpen = (e: Event) => {
      if ((e as CustomEvent<string>).detail !== exchangeKey) return;
      setOpen(true);
      const el = rootRef.current;
      el?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' });
      el?.querySelector<HTMLButtonElement>('.cx__toggle')?.focus({ preventScroll: true });
    };
    window.addEventListener(OPEN_DELIBERATION, onOpen);
    return () => window.removeEventListener(OPEN_DELIBERATION, onOpen);
  }, [exchangeKey]);

  const winner = council.votes.find((v) => v.isWinner);
  const seatName = seatLabeler(council, t, nameOf);
  const winnerName = winner ? seatName(winner.modelId, winner.displayName) : null;
  const rows = council.votes.filter((v) =>
    step === 'proposals'
      ? Boolean(v.proposalText || v.approachLabel)
      : step === 'debate'
        ? true
        : v.vote !== 'pending' || v.isWinner
  );
  const spoken = new Set(council.votes.map((v) => v.modelId));
  const pending =
    isRunning && currentStep === STEPS.find((s) => s.key === step)!.n
      ? council.members.filter((m) => !spoken.has(m.modelId))
      : [];

  return (
    <div className="bcard cx" ref={rootRef}>
      <button
        type="button"
        className="cx__toggle"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <span className="cx__chev" data-open={open || undefined} aria-hidden>
          <Icon name="chevron-right" size={14} />
        </span>
        {t('chat.council.explorerToggle')}
      </button>
      {open && (
        <div className="cx__body rt-resolve">
          <div className="cx__steps" role="tablist" aria-label={t('chat.council.explorerAria')}>
            {STEPS.map((s) => {
              const locked = isRunning && s.n > currentStep;
              const done = currentStep > s.n;
              return (
                <button
                  key={s.key}
                  type="button"
                  role="tab"
                  aria-selected={step === s.key}
                  disabled={locked}
                  title={locked ? t('chat.council.lockedHint') : t(`chat.council.tabHint.${s.key}`)}
                  onClick={() => select(s.key)}
                  className="cx__step"
                >
                  <span className="tnum cx__n" data-done={done || undefined} aria-hidden>
                    {done ? <Icon name="check" size={10} /> : s.n}
                  </span>
                  {t(`chat.council.tab.${s.key}`)}
                </button>
              );
            })}
          </div>
          <ol className="cx__rows" role="tabpanel">
            {rows.length === 0 && pending.length === 0 && (
              <li className="cx__empty meta">
                {step === 'debate'
                  ? t('chat.council.empty.debate')
                  : t('chat.council.empty.generic')}
              </li>
            )}
            {rows.map((v) => (
              <DeliberationRow
                key={v.modelId}
                vote={v}
                step={step}
                name={seatName(v.modelId, v.displayName)}
                winnerName={winnerName}
                targetName={v.targetModelId ? seatName(v.targetModelId) : undefined}
                dotColor={dotOf(v.modelId)}
              />
            ))}
            {pending.map((m) => (
              <li key={m.modelId} className="cx__row" data-thinking>
                <p className="cx__who">
                  <Dot color={dotOf(m.modelId)} />
                  <strong>{seatName(m.modelId, m.displayName)}</strong>
                  <span className="meta">{providerName(m.provider)}</span>
                </p>
                <p className="cx__text meta" role="status">
                  {t('chat.council.thinkingRow')}
                </p>
              </li>
            ))}
          </ol>
        </div>
      )}
    </div>
  );
}
