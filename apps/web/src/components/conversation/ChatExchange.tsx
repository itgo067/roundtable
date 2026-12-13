import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { MarkdownContent } from '../MarkdownContent';
import { TurnError } from '../tool-cards/Failure';
import { FactoryNoComputer } from '../imagine/FactoryCards';
import { Icon } from '../ui/Icon';
import { ActivityLine } from './ActivityLine';
import { FactoryThread } from '../imagine/FactoryThread';
import { Board, type BoardBlock } from './Board';
import { Recibo } from './Recibo';
import type { ExchangeReceipt } from '../../lib/receipt';
import { ImagineReceiptLine } from '../imagine/ImagineCards';
import { outcomeLabel, ROLE_KEY } from '../../lib/imagine';
import { FORM_SEPARATOR, labelOf, parseFormAnswer } from '../../lib/ask-form';
import {
  SummarizedDivider,
  YouBlock,
  askedFormIn,
  askedIn,
  modeLine,
  proseOf,
  type ExchangeView,
  type T,
} from './turn-parts';

/*
 * ONE exchange in «Columna + tarjetas» (the user's decision: every exchange
 * follows the same conversational spine; only results are cards):
 *
 * 1. the SPINE (`.spine`, the composer's column, centered): your message as
 *    a bubble on the right; then, in the order it happened, the agent's
 *    prose as plain text on the left at a reading measure (70ch), each
 *    question it asked as a compact line («↳ Te preguntó: … · Respondiste:
 *    …»), and the copy / regenerate / feedback actions under the final
 *    prose. A Council / Mixing reply opens with one quiet line («Consejo · 2
 *    modelos», «4 modelos en paralelo · Sintetizada por X») and its
 *    synthesis / combined answer IS the prose. A failed turn shows its
 *    `TurnError` note here.
 * 2. the RESULTS board (`Board`, the full width of the panel) directly under
 *    that prose, when the exchange produced anything (`resultBlocks`).
 * 3. while it runs, the activity line in the spine at the end; once it
 *    finished, the run's receipt (Recibo: one line that opens the table).
 *
 * The three parts keep their positions, so a running exchange that starts
 * calling tools just grows its board under the prose: nothing above moves,
 * nothing remounts.
 */
export function ChatExchange({
  view,
  foot,
  blocks,
  cols,
  gap,
  receipt,
}: {
  view: ExchangeView;
  /** The run's receipt, once it finished (Recibo). */
  receipt?: ExchangeReceipt | null;
  /** Copy / regenerate / feedback for the final prose. */
  foot?: ReactNode;
  /** The exchange's result cards (`resultBlocks`). */
  blocks: BoardBlock[];
  cols: number;
  gap: number;
}) {
  const { t } = useTranslation();
  const { main, live } = view;
  const framed = view.kind !== 'single';
  const parts: ReactNode[] = [];

  view.items.forEach((m, i) => {
    if (m.role === 'user') {
      // An answer to a question reads on the question's own line; one with
      // no question before it (older threads) gets its own line.
      const prev = view.items[i - 1];
      if (prev && askedIn(prev).length > 0) return;
      parts.push(
        <p key={`ans:${i}`} className="asked spine__ask" data-kind="ask">
          <Icon name="reply" size={13} />
          <span>
            <span className="answered__k">{t('app.ask.youAnswered')}</span> {m.content}
          </span>
        </p>
      );
      return;
    }
    const isMain = m === main;
    if (isMain && framed) {
      const line = modeLine(view, t as T);
      if (line)
        parts.push(
          <p key="mode" className="spine__mode meta" data-kind="mode">
            {line}
          </p>
        );
    }
    // Imagine's factory: its story is the thread (FactoryThread).
    if (isMain && m.imagineFactory) {
      parts.push(
        <div key={`fx:${i}`} className="spine__say" data-kind="factory">
          <FactoryThread state={m.imagineFactory} live={live} />
        </div>
      );
      return;
    }
    const asked = askedIn(m);
    const form = askedFormIn(m);
    const formLine = form ? form.map(labelOf).join(FORM_SEPARATOR) : null;
    const next = view.items[i + 1];
    const answer = asked.length > 0 && next?.role === 'user' ? next : null;
    const text = m.isError ? '' : proseOf(view, m);
    if (!m.isError && !text && asked.length === 0) return;
    parts.push(
      <div key={`say:${i}`} className="spine__say" data-kind={m.isError ? 'error' : 'answer'}>
        {m.isError ? (
          m.errorCode === 'IMAGINE_NO_COMPUTER' ? (
            <FactoryNoComputer live={view.latest} />
          ) : (
            <TurnError error={m.content} live={view.latest} />
          )
        ) : (
          text && (
            <div
              className="turnf__text spine__text"
              data-streaming={(live && isMain && asked.length === 0) || undefined}
            >
              {m.summarizedBefore && <SummarizedDivider />}
              <MarkdownContent content={text} />
            </div>
          )
        )}
        {asked.map((q, j) => {
          // A form: «Te preguntó: Salida · Regreso» and, once answered, one
          // compact row per question («Salida  Quito»).
          const pairs =
            form && q === formLine && answer && j === asked.length - 1
              ? parseFormAnswer(form, answer.content)
              : null;
          if (pairs)
            return (
              <div key={q} className="asked-form spine__ask" data-kind="ask">
                <p className="asked">
                  <Icon name="reply" size={13} />
                  <span>
                    <span className="asked__k">{t('app.ask.asked')}</span>{' '}
                    {t('app.ask.askedCount', { count: pairs.length })}
                    <span className="spine__sep" aria-hidden>
                      {' · '}
                    </span>
                    <span className="answered__k">{t('app.ask.youAnswered')}</span>
                  </span>
                </p>
                <dl className="asked-form__pairs" aria-label={t('app.ask.youAnswered')}>
                  {pairs.map((p) => (
                    <div key={p.label} className="asked-form__row">
                      <dt>{p.label}</dt>
                      <dd className="spine__answer">{p.answer}</dd>
                    </div>
                  ))}
                </dl>
              </div>
            );
          return (
            <p key={q} className="asked spine__ask" data-kind="ask">
              <Icon name="reply" size={13} />
              <span>
                <span className="asked__k">{t('app.ask.asked')}</span> {q}
                {answer && j === asked.length - 1 && (
                  <>
                    <span className="spine__sep" aria-hidden>
                      {' · '}
                    </span>
                    <span className="answered__k">{t('app.ask.youAnswered')}</span>{' '}
                    <span className="spine__answer">{answer.content}</span>
                  </>
                )}
              </span>
            </p>
          );
        })}
        {isMain && foot}
      </div>
    );
  });

  // Imagine: the team's questions as the same compact lines as any question
  // («↳ Te preguntó: … · Respondiste: …»); the one it waits on has no answer
  // yet (its options are in the composer).
  const im = view.kind === 'imagine' ? main?.imagine : undefined;
  const qa: Array<{ q: string; a: string | null }> = [
    ...(im?.answers ?? []).map((x) => ({
      q: x.question,
      a: x.defaulted ? t('app.imagine.ask.defaulted') : x.answer,
    })),
    ...(im?.question && live ? [{ q: im.question.text, a: null }] : []),
  ];
  qa.forEach((x, i) => {
    parts.push(
      <p key={`imq:${i}`} className="asked spine__ask" data-kind="ask">
        <Icon name="reply" size={13} />
        <span>
          <span className="asked__k">{t('app.ask.asked')}</span> {x.q}
          {x.a !== null && (
            <>
              <span className="spine__sep" aria-hidden>
                {' · '}
              </span>
              <span className="answered__k">{t('app.ask.youAnswered')}</span>{' '}
              <span className="spine__answer">{x.a}</span>
            </>
          )}
        </span>
      </p>
    );
  });

  // Imagine: what the user wrote while the team worked, as bubbles after
  // the prose, each with who took it («El equipo lo toma en el siguiente paso»).
  const followUps = view.kind === 'imagine' ? (main?.imagine?.followUps ?? []) : [];
  followUps.forEach((f, i) => {
    parts.push(
      <div key={`fu:${i}`} className="spine__you im-followup" data-kind="followup">
        <YouBlock msg={{ id: `fu-${i}`, role: 'user', content: f.text }} />
        <p className="meta im-followup__note">
          {f.takenBy
            ? t('app.imagine.followUp.taken', { role: t(ROLE_KEY[f.takenBy]) })
            : t('app.imagine.followUp.queued')}
        </p>
      </div>
    );
  });

  // Nothing came back for this request: say it once, with «Reintentar».
  if (view.noReply)
    parts.push(
      <div key="noreply" className="spine__say" data-kind="error">
        <TurnError error="" live={view.latest} message={t('app.error.noReply')} />
      </div>
    );

  return (
    <>
      <div className="spine">
        {view.request && (
          <div className="spine__you">
            <YouBlock msg={view.request} />
          </div>
        )}
        {parts}
      </div>
      {blocks.length > 0 && <Board blocks={blocks} cols={cols} gap={gap} />}
      {live && view.activity && (
        <div className="spine spine--tail">
          <ActivityLine label={view.activity} inline />
        </div>
      )}
      {!live && view.kind === 'imagine' && main?.imagine && main.imagine.phase === 'done' && (
        <div className="spine spine--receipt">
          <ImagineReceiptLine state={main.imagine} />
        </div>
      )}
      {!live && receipt && (
        <div className="spine spine--receipt">
          <Recibo
            receipt={receipt}
            waiting={view.state === 'needs'}
            status={
              view.state === 'needs'
                ? t('app.turn.needsYou')
                : view.outcome
                  ? outcomeLabel(view.outcome, t as T)
                  : view.failures > 0
                    ? t('app.turn.doneFailed', { count: view.failures })
                    : null
            }
          />
        </div>
      )}
    </>
  );
}
