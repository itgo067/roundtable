import { useCallback, useEffect, useId, useRef, useState, type DragEvent } from 'react';
import { useTranslation } from 'react-i18next';
import type { UserProvider } from '@chat/sdk';
import type { ModelOption } from '../types/chat';
import { filterAllowedFiles, ACCEPT_ATTRIBUTE } from '../lib/file-types';
import type { ComposerMode } from '../lib/modes';
import { IncognitoExplainerModal } from './IncognitoExplainerModal';
import { IncognitoChip } from './IncognitoChip';
import { useComposerFocus } from '../lib/composer-focus';
import { useSkillOptions } from '../hooks/useSkills';
import { SkillSuggestions, useSkillAutocomplete } from './SkillAutocomplete';
import { Icon } from './ui/Icon';
import { Popover } from './ui/Popover';
import type { AgentQuestion } from './tool-cards/QuestionCard';
import type { Seating } from '../hooks/useSeating';
import { IMAGINE_TEAM_VOICES, voiceOf } from '../lib/voices';
import { ModeMenu } from './composer/ModeMenu';
import { ModelMenu, onListKey } from './composer/ModelMenu';
import { SeatingDialog } from './composer/SeatingDialog';
import { QuestionForm } from './composer/QuestionForm';

export interface ChatInputBarProps {
  inputText: string;
  setInputText: (v: string) => void;
  streaming: boolean;
  handleSubmit: (e: React.FormEvent) => void;
  stopStream: () => void;
  fileInputRef: React.RefObject<HTMLInputElement>;
  files: File[];
  setFiles: React.Dispatch<React.SetStateAction<File[]>>;
  selectedModel: string | null;
  setSelectedModel: (v: string | null) => void;
  models: ModelOption[];
  modelsLoading: boolean;
  mode: ComposerMode;
  setMode: (mode: ComposerMode) => void;
  incognito: boolean;
  setIncognito: (value: boolean) => void;
  /** Connected providers for the current user (drives the send gate). */
  userProviders: UserProvider[];
  textareaRef: React.RefObject<HTMLTextAreaElement>;
  /** `home`: a fresh conversation. `reply`: inside an existing conversation. */
  variant?: 'home' | 'reply';
  /** Who sits at the mesa in Mezcla / Consejo, and how to change it. */
  seating: Seating;
  /** A result brought from another mesa: «Trajiste <label> desde «<from>»». */
  carried?: { label: string; from: string } | null;
  /** Drops the brought result (and its draft). */
  onDropCarried?: () => void;
  /**
   * The agent's pending question. With options, the composer turns into a
   * selectable list (↑/↓/Enter, 1–9) whose last row is «Escribir otra
   * respuesta…»; the free text is sent as the answer, with the question shown.
   * With `questions` (several details at once) it shows ONE compact form and
   * sends every answer as one message.
   */
  question?: AgentQuestion | null;
  /** Sends an answer to the pending question. */
  onAnswer?: (text: string) => void;
  /** Rejected files (not an image or a PDF), for the parent to surface. */
  onRejectedFiles?: (rejected: File[]) => void;
  /**
   * Imagine: the team takes messages while it works, so the text stays
   * writable during the run (Enter queues it; «Detener» still stops).
   */
  canQueue?: boolean;
  /** A line under the composer (Imagine's honest limits). */
  below?: React.ReactNode;
}

function formatSize(bytes: number): string {
  return bytes >= 1024 * 1024
    ? `${(bytes / (1024 * 1024)).toFixed(1)} MB`
    : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/**
 * The «+» menu at the left of the composer: attach an image or PDF, and the
 * incognito switch (a conversation that is never saved). Nothing loose.
 */
function PlusMenu({
  onAttach,
  incognito,
  setIncognito,
  onExplainIncognito,
  disabled,
}: {
  onAttach: () => void;
  incognito: boolean;
  setIncognito: (v: boolean) => void;
  onExplainIncognito: () => void;
  disabled: boolean;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const anchorRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    requestAnimationFrame(() =>
      listRef.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus()
    );
  }, [open]);

  return (
    <>
      <button
        ref={anchorRef}
        type="button"
        className="composer__plus"
        onClick={() => setOpen((v) => !v)}
        disabled={disabled}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={t('app.bar.more')}
        title={t('app.bar.more')}
        data-testid="plus-menu"
      >
        <Icon name="plus" size={18} />
      </button>
      <Popover
        open={open}
        anchorRef={anchorRef}
        onClose={() => setOpen(false)}
        preferredSide="top"
        align="start"
        role="menu"
        ariaLabel={t('app.bar.more')}
        className="menu plus-menu"
      >
        <div ref={listRef} onKeyDown={onListKey}>
          <button
            type="button"
            role="menuitem"
            className="menu-option"
            onClick={() => {
              setOpen(false);
              onAttach();
            }}
          >
            <span className="menu-option__icon" aria-hidden>
              <Icon name="paperclip" size={16} />
            </span>
            <span className="menu-option__text">
              <span className="menu-option__name">{t('app.bar.attach')}</span>
              <span className="menu-option__hint">{t('app.bar.attachHint')}</span>
            </span>
          </button>
          <button
            type="button"
            role="menuitemcheckbox"
            aria-checked={incognito}
            className="menu-option"
            onClick={() => {
              setIncognito(!incognito);
              setOpen(false);
            }}
          >
            <span className="menu-option__icon" aria-hidden>
              <Icon name="eye-off" size={16} />
            </span>
            <span className="menu-option__text">
              <span className="menu-option__name">{t('app.bar.incognito')}</span>
              <span className="menu-option__hint">{t('app.bar.incognitoHint')}</span>
            </span>
            <span className="switch-track" data-on={incognito ? 'true' : 'false'} aria-hidden />
          </button>
          <div className="plus-menu__foot">
            <button
              type="button"
              className="link-btn"
              onClick={() => {
                setOpen(false);
                onExplainIncognito();
              }}
            >
              {t('app.bar.aboutIncognito')}
            </button>
          </div>
        </div>
      </Popover>
    </>
  );
}

/**
 * The agent's question inside the composer: one row per option (numbered, so
 * 1–9 pick directly), ↑/↓ to move, Enter to pick; several can be picked when
 * the question allows it. The last row turns the composer back into a text
 * field for a free answer.
 */
function QuestionPicker({
  question,
  onAnswer,
  onWrite,
}: {
  question: AgentQuestion;
  onAnswer: (text: string) => void;
  onWrite: () => void;
}) {
  const { t } = useTranslation();
  const listId = useId();
  const [active, setActive] = useState(0);
  const [picked, setPicked] = useState<string[]>([]);
  const listRef = useRef<HTMLUListElement>(null);
  const rows = [...question.options, null];
  const writeIndex = rows.length - 1;

  useEffect(() => {
    listRef.current?.focus();
  }, [question.question]);

  const choose = (i: number) => {
    if (i === writeIndex) return onWrite();
    const opt = question.options[i]!;
    if (!question.multi) return onAnswer(opt);
    setPicked((p) => (p.includes(opt) ? p.filter((x) => x !== opt) : [...p, opt]));
  };

  return (
    <div className="qpick">
      <ul
        ref={listRef}
        id={listId}
        role="listbox"
        tabIndex={0}
        aria-label={question.question}
        aria-multiselectable={question.multi || undefined}
        aria-activedescendant={`${listId}-${active}`}
        className="qpick__list"
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            setActive((a) => (a + (e.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length);
          } else if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            choose(active);
          } else if (/^[1-9]$/.test(e.key)) {
            const i = Number(e.key) - 1;
            if (i < rows.length) {
              e.preventDefault();
              setActive(i);
              choose(i);
            }
          }
        }}
      >
        {rows.map((opt, i) => {
          const on = opt !== null && picked.includes(opt);
          return (
            <li
              key={opt ?? '__write'}
              id={`${listId}-${i}`}
              role="option"
              aria-selected={opt === null ? false : question.multi ? on : i === active}
              data-active={i === active || undefined}
              data-write={opt === null || undefined}
              className="qpick__row"
              onMouseEnter={() => setActive(i)}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => choose(i)}
            >
              <span className="qpick__n tnum" aria-hidden>
                {opt === null ? <Icon name="pencil" size={12} /> : i + 1}
              </span>
              <span className="qpick__text">{opt ?? t('app.ask.writeOther')}</span>
              {question.multi && opt !== null && (
                <span className="qpick__check" data-on={on || undefined} aria-hidden>
                  {on && <Icon name="check" size={12} strokeWidth={2.5} />}
                </span>
              )}
            </li>
          );
        })}
      </ul>
      {question.multi && picked.length > 0 && (
        <div className="qpick__foot">
          <button
            type="button"
            className="btn-primary btn-sm"
            onClick={() => onAnswer(picked.join(', '))}
          >
            {t('app.ask.sendPicked', { count: picked.length })}
          </button>
        </div>
      )}
    </div>
  );
}

/**
 * The composer, docked at the bottom of the canvas: one place to ask for
 * anything. Multi-line input with image/PDF attachments (picker, drop,
 * paste), `/skill` autocomplete, the «+» menu (attach, incognito), the
 * «Modo» dropdown, the model dropdown and send / stop.
 */
export function ChatInputBar(props: ChatInputBarProps) {
  const { t } = useTranslation();
  const {
    inputText,
    setInputText,
    streaming,
    handleSubmit,
    stopStream,
    fileInputRef,
    files,
    setFiles,
    mode,
    setMode,
    incognito,
    setIncognito,
    userProviders,
    models,
    modelsLoading,
    textareaRef,
    variant = 'home',
    onRejectedFiles,
    question,
    onAnswer,
  } = props;
  const { seating, selectedModel, setSelectedModel } = props;
  const [seatingOpen, setSeatingOpen] = useState(false);
  const multi = mode === 'mixin' || mode === 'council';
  const seats = multi ? seating.seatsFor(mode) : [];
  const fixed = selectedModel
    ? models.find((m) => `${m.provider}:${m.id}` === selectedModel)
    : null;
  /** The voices each mode's drawn mesa shows (Único: the fixed model's; Automático: none). */
  const voicesFor = (m: ComposerMode): readonly string[] | undefined =>
    m === 'single'
      ? fixed
        ? [voiceOf(fixed)]
        : undefined
      : m === 'imagine'
        ? IMAGINE_TEAM_VOICES
        : seating.seatsFor(m).map((s) => s.voice);
  const unseat = async (key: string) => {
    if (!multi) return;
    await seating.seat(
      seats.filter((s) => s.key !== key).map((s) => s.key),
      mode
    );
  };
  const [writing, setWriting] = useState(false);
  // A new question opens on its options again.
  useEffect(() => setWriting(false), [question?.question]);
  // Imagine's team asks while its run stays open: its question is answered
  // during the stream (canQueue), any other one only once the turn ended.
  const answerable = !streaming || Boolean(props.canQueue);
  // Several questions at once: one form instead of the options list.
  const filling = Boolean(question?.questions && question.questions.length > 1 && answerable);
  const choosing =
    filling || Boolean(question && question.options.length > 0 && !writing && answerable);
  const replyingTo = question && answerable && !filling ? question.question : null;

  const [imagePreviews, setImagePreviews] = useState<Record<string, string>>({});
  const [isDragging, setIsDragging] = useState(false);
  const [explainerOpen, setExplainerOpen] = useState(false);
  const skillOptions = useSkillOptions();
  const skillAc = useSkillAutocomplete(inputText, setInputText, skillOptions);
  // Focus returns to the incognito chip when the explainer closes.
  const moreInfoRef = useRef<HTMLSpanElement>(null);

  // Register the textarea with the global "/" shortcut.
  const composerFocusRef = useComposerFocus();
  useEffect(() => {
    if (textareaRef.current && composerFocusRef) {
      (composerFocusRef as React.MutableRefObject<HTMLTextAreaElement | null>).current =
        textareaRef.current;
    }
  });

  const ingestFiles = useCallback(
    (incoming: File[]) => {
      const { allowed, rejected } = filterAllowedFiles(incoming);
      if (allowed.length > 0) setFiles((prev) => [...prev, ...allowed]);
      if (rejected.length > 0) onRejectedFiles?.(rejected);
    },
    [setFiles, onRejectedFiles]
  );

  useEffect(() => {
    const previews: Record<string, string> = {};
    files.forEach((f) => {
      if (f.type.startsWith('image/')) previews[f.name] = URL.createObjectURL(f);
    });
    setImagePreviews(previews);
    return () => Object.values(previews).forEach((url) => URL.revokeObjectURL(url));
  }, [files]);

  const placeholder = incognito
    ? t('app.bar.placeholderIncognito')
    : variant === 'reply'
      ? t('app.bar.placeholderReply')
      : t('app.bar.placeholder');

  // Send gate: without providers, or with no models loaded, sending would
  // only produce a cryptic 400. The Council no longer needs two providers
  // (one model may sit twice): the API explains
  // when a Council cannot be seated.
  const noProviders = userProviders.length === 0;
  const notEnoughForCouncil = mode === 'council' && models.length === 0;
  const noModelsLoaded = models.length === 0;
  const hasContent = inputText.trim().length > 0 || files.length > 0;
  const canSend = hasContent && !noProviders && !notEnoughForCouncil && !noModelsLoaded;
  const sendBlockedReason = noProviders
    ? t('chat.input.sendBlocked.noProviders')
    : notEnoughForCouncil
      ? t('chat.input.sendBlocked.councilNeeds2')
      : modelsLoading
        ? t('chat.input.sendBlocked.loading')
        : noModelsLoaded
          ? t('chat.input.sendBlocked.noModels')
          : null;

  const handleDragEnter = (e: DragEvent<HTMLFormElement>) => {
    if (streaming) return;
    e.preventDefault();
    if (!isDragging) setIsDragging(true);
  };
  const handleDragOver = (e: DragEvent<HTMLFormElement>) => {
    if (streaming) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  };
  const handleDragLeave = (e: DragEvent<HTMLFormElement>) => {
    if (streaming) return;
    const related = e.relatedTarget as Node | null;
    if (!related || !e.currentTarget.contains(related)) setIsDragging(false);
  };
  const handleDrop = (e: DragEvent<HTMLFormElement>) => {
    if (streaming) return;
    e.preventDefault();
    setIsDragging(false);
    const dropped = Array.from(e.dataTransfer.files ?? []);
    if (dropped.length > 0) ingestFiles(dropped);
  };

  return (
    <form
      onSubmit={handleSubmit}
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      data-dragging={isDragging ? 'true' : 'false'}
      className="relative"
      aria-label={t('app.bar.label')}
    >
      <div
        className="composer"
        data-incognito={incognito ? 'true' : 'false'}
        data-dragging={isDragging ? 'true' : 'false'}
        data-mode={mode}
        data-running={streaming ? 'true' : 'false'}
      >
        {isDragging && (
          <div className="absolute inset-0 z-10 grid place-items-center pointer-events-none">
            <span
              className="chip"
              style={{ height: 28, fontSize: 13, color: 'var(--accent-text)' }}
            >
              {t('chat.input.dropHint')}
            </span>
          </div>
        )}

        {files.length > 0 && (
          <ul className="composer__files" aria-label={t('app.bar.attach')}>
            {files.map((f, i) => (
              <li key={`${f.name}-${i}`} className="attachment">
                {imagePreviews[f.name] ? (
                  <img src={imagePreviews[f.name]} alt="" className="attachment__thumb" />
                ) : (
                  <span className="attachment__icon" aria-hidden>
                    <Icon name="doc" size={18} />
                  </span>
                )}
                <span className="min-w-0">
                  <span className="block truncate" style={{ fontSize: 13, fontWeight: 500 }}>
                    {f.name}
                  </span>
                  <span className="block tnum" style={{ fontSize: 12, color: 'var(--text-3)' }}>
                    {formatSize(f.size)}
                  </span>
                </span>
                <button
                  type="button"
                  className="icon-btn"
                  style={{ width: 28, height: 28 }}
                  onClick={() => setFiles(files.filter((_, idx) => idx !== i))}
                  aria-label={`${t('chat.input.removeFile')}: ${f.name}`}
                >
                  <Icon name="x" size={14} />
                </button>
              </li>
            ))}
          </ul>
        )}

        {props.carried && !choosing && (
          <p className="composer__replying composer__carried" id="composer-carried">
            <Icon name="move-to" size={13} />
            <span>
              {t('app.move.brought', { label: props.carried.label, from: props.carried.from })}
            </span>
            <button
              type="button"
              className="incog-chip__x"
              aria-label={t('app.move.dropBrought')}
              title={t('app.move.dropBrought')}
              onClick={props.onDropCarried}
            >
              <Icon name="x" size={12} />
            </button>
          </p>
        )}
        {replyingTo && (
          <p className="composer__replying" id="composer-replying">
            <Icon name="reply" size={13} />
            <span>{t('app.ask.replyingTo', { question: replyingTo })}</span>
            {writing && question!.options.length > 0 && (
              <button type="button" className="link-btn" onClick={() => setWriting(false)}>
                {t('app.ask.backToOptions')}
              </button>
            )}
          </p>
        )}
        {filling && <QuestionForm question={question!} onAnswer={(text) => onAnswer?.(text)} />}
        {choosing && !filling && (
          <QuestionPicker
            question={question!}
            onAnswer={(text) => onAnswer?.(text)}
            onWrite={() => {
              setWriting(true);
              requestAnimationFrame(() => textareaRef.current?.focus());
            }}
          />
        )}
        <SkillSuggestions ac={skillAc} />
        <textarea
          hidden={choosing}
          ref={textareaRef}
          value={inputText}
          onChange={(e) => setInputText(e.target.value)}
          onKeyDown={(e) => {
            if (skillAc.handleKeyDown(e)) return;
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              handleSubmit(e as unknown as React.FormEvent);
            }
          }}
          placeholder={placeholder}
          aria-label={t('app.bar.label')}
          aria-describedby={replyingTo ? 'composer-replying' : undefined}
          disabled={streaming && !props.canQueue}
          rows={1}
          className="composer__input"
          data-composer-input=""
        />

        <div className="composer__tools">
          <PlusMenu
            onAttach={() => fileInputRef.current?.click()}
            incognito={incognito}
            setIncognito={setIncognito}
            onExplainIncognito={() => setExplainerOpen(true)}
            disabled={streaming}
          />
          <ModeMenu
            mode={mode}
            onChange={setMode}
            disabled={streaming}
            voicesFor={voicesFor}
            countFor={(m) => seating.seatsFor(m).length}
            incognito={incognito}
          />
          {incognito && (
            <IncognitoChip
              onOff={streaming ? undefined : () => setIncognito(false)}
              chipRef={moreInfoRef}
            />
          )}
          <div className="ml-auto flex items-center gap-1 min-w-0">
            <ModelMenu
              mode={mode}
              selectedModel={selectedModel}
              setSelectedModel={setSelectedModel}
              models={models}
              modelsLoading={modelsLoading}
              seats={seats}
              chosen={multi && seating.chosenFor(mode)}
              onSeatMany={() => setSeatingOpen(true)}
              onUnseat={unseat}
              disabled={streaming || modelsLoading}
            />
            {streaming ? (
              <button
                type="button"
                onClick={stopStream}
                className="stop-btn"
                title={t('chat.input.stopTitle')}
                aria-label={t('chat.input.stopTitle')}
              >
                <span className="stop-btn__mark" aria-hidden>
                  <span className="stop-btn__ring" />
                  <Icon name="stop" size={10} strokeWidth={2.5} />
                </span>
                <span className="stop-btn__label">{t('app.turn.stop')}</span>
              </button>
            ) : (
              <button
                type="submit"
                className="send-btn"
                disabled={!canSend}
                title={sendBlockedReason ?? t('chat.input.sendTitle')}
                aria-label={t('chat.input.sendTitle')}
              >
                <Icon name="arrow-up" size={18} strokeWidth={2.25} />
              </button>
            )}
          </div>
        </div>
      </div>

      {props.below}
      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept={ACCEPT_ATTRIBUTE}
        className="fixed -top-96 left-0 w-0 h-0 opacity-0 pointer-events-none"
        tabIndex={-1}
        aria-hidden="true"
        onChange={(e) => {
          const picked = Array.from(e.target.files ?? []);
          if (picked.length > 0) ingestFiles(picked);
          e.target.value = '';
        }}
      />
      <SeatingDialog
        open={seatingOpen}
        onClose={() => setSeatingOpen(false)}
        models={models}
        initial={multi ? seats.map((s) => s.key) : selectedModel ? [selectedModel] : []}
        current={multi ? mode : null}
        onApply={seating.seat}
      />
      <IncognitoExplainerModal
        open={explainerOpen}
        onClose={() => setExplainerOpen(false)}
        triggerRef={moreInfoRef}
      />
    </form>
  );
}
