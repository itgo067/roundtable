import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Icon } from '../ui/Icon';
import type { AgentQuestion, AgentQuestionItem } from '../tool-cards/QuestionCard';
import { answerText, formatFormAnswer, type FormAnswer } from '../../lib/ask-form';

/**
 * Several questions, one form, inside the composer (`ask_user` with
 * `questions`). One fieldset per question: its options as chips (one tab stop
 * per question; ←/→/↑/↓ move, Enter/Space pick, 1–9 pick directly) and a last
 * chip «Escribir otra respuesta…» that opens a small field; a question with no
 * options shows the field directly. Picking an option of a single-choice
 * question moves on to the next one. «Enviar respuestas» (or ⌘/Ctrl+Enter)
 * sends ONE message («Salida: Quito · Regreso: 18 nov»); a blank question
 * reads «sin preferencia».
 */
export function QuestionForm({
  question,
  onAnswer,
}: {
  question: AgentQuestion;
  onAnswer: (text: string) => void;
}) {
  const { t } = useTranslation();
  const items = question.questions ?? [];
  const baseId = useId();
  const [answers, setAnswers] = useState<Record<string, FormAnswer>>({});
  /** Questions whose «Escribir otra respuesta…» field is open. */
  const [writing, setWriting] = useState<Record<string, boolean>>({});
  /** The chip that holds the tab stop, per question. */
  const [active, setActive] = useState<Record<string, number>>({});
  const rootRef = useRef<HTMLDivElement>(null);
  const sendRef = useRef<HTMLButtonElement>(null);

  const key = items.map((q) => q.id + q.question).join('|');
  useEffect(() => {
    setAnswers({});
    setWriting({});
    setActive({});
    requestAnimationFrame(() =>
      rootRef.current
        ?.querySelector<HTMLElement>('[data-q-index="0"] [tabindex="0"], [data-q-index="0"] input')
        ?.focus()
    );
  }, [key]);

  const answered = items.filter((q) => answerText(answers[q.id]) !== '').length;
  const canSend = answered > 0;
  const send = () => {
    if (!canSend) return;
    onAnswer(formatFormAnswer(items, answers, t('app.ask.noPreference')));
  };

  /** Focus the next question's tab stop (or «Enviar respuestas» after the last). */
  // Synchronous: the next question is already on screen, and a fast typist's
  // next key must land there.
  const focusAfter = (index: number) => {
    const next = rootRef.current?.querySelector<HTMLElement>(
      `[data-q-index="${index + 1}"] [tabindex="0"], [data-q-index="${index + 1}"] input`
    );
    (next ?? sendRef.current)?.focus();
  };

  const update = (id: string, fn: (a: FormAnswer) => FormAnswer) =>
    setAnswers((all) => ({ ...all, [id]: fn(all[id] ?? { picked: [], other: '' }) }));

  const pick = (q: AgentQuestionItem, index: number, opt: string) => {
    const was = answers[q.id]?.picked.includes(opt) ?? false;
    if (q.multi) {
      update(q.id, (a) => ({
        ...a,
        picked: was ? a.picked.filter((x) => x !== opt) : [...a.picked, opt],
      }));
      return;
    }
    // Single choice: one option or the free text, not both.
    update(q.id, () => ({ picked: was ? [] : [opt], other: '' }));
    setWriting((w) => ({ ...w, [q.id]: false }));
    if (!was) focusAfter(index);
  };

  const openOther = (q: AgentQuestionItem) => {
    setWriting((w) => ({ ...w, [q.id]: true }));
    if (!q.multi) update(q.id, (a) => ({ ...a, picked: [] }));
    requestAnimationFrame(() => document.getElementById(`${baseId}-${q.id}-other`)?.focus());
  };

  const onFormKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      send();
    }
  };

  return (
    <div
      ref={rootRef}
      className="qform"
      role="group"
      aria-label={t('app.ask.formLabel', { count: items.length })}
      onKeyDown={onFormKey}
    >
      <div className="qform__body">
        {items.map((q, index) => {
          const a = answers[q.id];
          const textOnly = q.options.length === 0;
          const showField = textOnly || writing[q.id] === true;
          const chips = textOnly ? 0 : q.options.length + 1;
          const at = Math.min(active[q.id] ?? 0, Math.max(0, chips - 1));
          const legendId = `${baseId}-${q.id}-legend`;
          const fieldId = `${baseId}-${q.id}-other`;
          const move = (to: number) => {
            const i = (to + chips) % chips;
            setActive((m) => ({ ...m, [q.id]: i }));
            rootRef.current
              ?.querySelector<HTMLElement>(`[data-q-index="${index}"] [data-chip="${i}"]`)
              ?.focus();
          };
          const onChipKey = (e: KeyboardEvent<HTMLButtonElement>, i: number) => {
            if (e.metaKey || e.ctrlKey || e.altKey) return;
            if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
              e.preventDefault();
              move(i + 1);
            } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
              e.preventDefault();
              move(i - 1);
            } else if (e.key === 'Home') {
              e.preventDefault();
              move(0);
            } else if (e.key === 'End') {
              e.preventDefault();
              move(chips - 1);
            } else if (/^[1-9]$/.test(e.key)) {
              const n = Number(e.key) - 1;
              if (n < q.options.length) {
                e.preventDefault();
                setActive((m) => ({ ...m, [q.id]: n }));
                pick(q, index, q.options[n]!);
              }
            }
          };
          return (
            <fieldset
              key={q.id}
              className="qform__q"
              data-q-index={index}
              data-answered={answerText(a) !== '' || undefined}
            >
              <legend id={legendId} className="qform__legend">
                <span className="qform__n tnum" aria-hidden>
                  {index + 1}
                </span>
                <span className="qform__question">{q.question}</span>
              </legend>
              {!textOnly && (
                <div className="qform__chips">
                  {q.options.map((opt, i) => {
                    const on = a?.picked.includes(opt) ?? false;
                    return (
                      <button
                        key={opt}
                        type="button"
                        className="qform__chip"
                        data-chip={i}
                        aria-pressed={on}
                        tabIndex={i === at ? 0 : -1}
                        onFocus={() => setActive((m) => ({ ...m, [q.id]: i }))}
                        onKeyDown={(e) => onChipKey(e, i)}
                        onClick={() => pick(q, index, opt)}
                      >
                        {q.multi && (
                          <span className="qform__check" data-on={on || undefined} aria-hidden>
                            {on && <Icon name="check" size={10} strokeWidth={2.75} />}
                          </span>
                        )}
                        {opt}
                      </button>
                    );
                  })}
                  <button
                    type="button"
                    className="qform__chip"
                    data-chip={q.options.length}
                    data-write=""
                    aria-expanded={showField}
                    aria-controls={showField ? fieldId : undefined}
                    tabIndex={at === q.options.length ? 0 : -1}
                    onFocus={() => setActive((m) => ({ ...m, [q.id]: q.options.length }))}
                    onKeyDown={(e) => onChipKey(e, q.options.length)}
                    onClick={() =>
                      showField ? setWriting((w) => ({ ...w, [q.id]: false })) : openOther(q)
                    }
                  >
                    <Icon name="pencil" size={12} />
                    {t('app.ask.writeOther')}
                  </button>
                </div>
              )}
              {showField && (
                <input
                  id={fieldId}
                  type="text"
                  className="qform__field"
                  value={a?.other ?? ''}
                  placeholder={q.placeholder ?? (textOnly ? t('app.ask.typeAnswer') : undefined)}
                  aria-labelledby={legendId}
                  autoComplete="off"
                  enterKeyHint={index === items.length - 1 ? 'send' : 'next'}
                  onChange={(e) => {
                    const other = e.target.value;
                    update(q.id, (x) => ({ picked: q.multi ? x.picked : [], other }));
                  }}
                  onKeyDown={(e) => {
                    // Enter never submits the composer's own form.
                    if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
                    e.preventDefault();
                    if (e.metaKey || e.ctrlKey) return send();
                    if (index === items.length - 1) send();
                    else focusAfter(index);
                  }}
                />
              )}
            </fieldset>
          );
        })}
      </div>
      <div className="qform__foot">
        <span className="qform__hint meta" aria-live="polite">
          {t('app.ask.answeredOf', { done: answered, total: items.length })}
        </span>
        <button
          ref={sendRef}
          type="button"
          className="btn-primary btn-sm"
          disabled={!canSend}
          onClick={send}
        >
          {t('app.ask.sendAnswers')}
        </button>
      </div>
    </div>
  );
}
