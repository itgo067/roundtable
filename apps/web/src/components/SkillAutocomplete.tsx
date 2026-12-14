import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type RefObject,
} from 'react';
import { useTranslation } from 'react-i18next';
import type { SkillOption } from '../hooks/useSkills';
import { SkillIcon } from './tool-cards/deliverable-icons';
import { Popover } from './ui/Popover';

const MAX_SUGGESTIONS = 8;
const SLASH_RE = /^\/([a-z0-9-]*)$/i;

/** Suggestions for what the user typed (`/dee` → deep-research…), best first. */
export function filterSkillOptions(options: SkillOption[], query: string): SkillOption[] {
  const q = query.toLowerCase();
  const prefix = options.filter((o) => o.name.startsWith(q));
  const contains = options.filter(
    (o) => !o.name.startsWith(q) && (o.name.includes(q) || o.title.toLowerCase().includes(q))
  );
  return [...prefix, ...contains].slice(0, MAX_SUGGESTIONS);
}

export interface SkillAutocomplete {
  open: boolean;
  items: SkillOption[];
  activeIndex: number;
  listboxId: string;
  optionId: (index: number) => string;
  select: (option: SkillOption) => void;
  setActiveIndex: (index: number) => void;
  /** Call first in the textarea's onKeyDown; returns true when it handled the key. */
  handleKeyDown: (e: KeyboardEvent<HTMLTextAreaElement>) => boolean;
  /** Close the list for the current input (Escape, outside press). */
  dismiss: () => void;
}

/**
 * `/skill` autocomplete for the composer. Opens while the whole input is a
 * slash command being typed (`/`, `/dee`); choosing an option replaces it
 * with `/<name> ` so the user keeps typing the request. The server-side
 * prompt tells the model to `load_skill` whatever `/name` starts the message.
 */
export function useSkillAutocomplete(
  inputText: string,
  setInputText: (v: string) => void,
  options: SkillOption[]
): SkillAutocomplete {
  const listboxId = useId();
  const [activeIndex, setActiveIndex] = useState(0);
  const [dismissedFor, setDismissedFor] = useState<string | null>(null);

  const match = SLASH_RE.exec(inputText);
  const query = match ? match[1]! : null;
  const items = useMemo(
    () => (query === null ? [] : filterSkillOptions(options, query)),
    [options, query]
  );
  const open = query !== null && items.length > 0 && dismissedFor !== inputText;

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  const select = useCallback(
    (option: SkillOption) => {
      setInputText(`/${option.name} `);
      setDismissedFor(null);
    },
    [setInputText]
  );

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>): boolean => {
    if (!open) return false;
    switch (e.key) {
      case 'ArrowDown':
        e.preventDefault();
        setActiveIndex((i) => (i + 1) % items.length);
        return true;
      case 'ArrowUp':
        e.preventDefault();
        setActiveIndex((i) => (i - 1 + items.length) % items.length);
        return true;
      case 'Enter':
      case 'Tab':
        if (e.shiftKey) return false;
        e.preventDefault();
        select(items[Math.min(activeIndex, items.length - 1)]!);
        return true;
      case 'Escape':
        e.preventDefault();
        setDismissedFor(inputText);
        return true;
      default:
        return false;
    }
  };

  return {
    open,
    items,
    activeIndex,
    listboxId,
    optionId: (i) => `${listboxId}-opt-${i}`,
    select,
    setActiveIndex,
    handleKeyDown,
    dismiss: () => setDismissedFor(inputText),
  };
}

/**
 * The suggestion list for the composer. It floats in a portal (never clipped
 * by the request bar) and opens below the bar, or above it when the bar sits
 * low in the viewport. Anchored to `anchorRef` when given, otherwise to the
 * element this component is rendered inside (the request bar).
 */
export function SkillSuggestions({
  ac,
  anchorRef,
}: {
  ac: SkillAutocomplete;
  anchorRef?: RefObject<HTMLElement>;
}) {
  const { t } = useTranslation();
  const markerRef = useRef<HTMLSpanElement>(null);
  const parentRef = useMemo<RefObject<HTMLElement>>(
    () => ({
      get current() {
        return markerRef.current?.parentElement ?? null;
      },
    }),
    []
  );
  return (
    <>
      <span ref={markerRef} hidden />
      <Popover
        open={ac.open}
        anchorRef={anchorRef ?? parentRef}
        onClose={ac.dismiss}
        closeOnEscape={false}
        matchAnchorWidth
        className="skill-ac"
      >
        <div className="skill-ac__title" id={`${ac.listboxId}-label`}>
          {t('chat.skills.suggestionsTitle')}
        </div>
        <ul id={ac.listboxId} role="listbox" aria-labelledby={`${ac.listboxId}-label`}>
          {ac.items.map((opt, i) => {
            const active = i === ac.activeIndex;
            return (
              <li
                key={opt.name}
                id={ac.optionId(i)}
                role="option"
                aria-selected={active}
                // Keep focus in the textarea while clicking an option.
                onMouseDown={(e) => e.preventDefault()}
                onMouseEnter={() => ac.setActiveIndex(i)}
                onClick={() => ac.select(opt)}
                className="skill-ac__option"
              >
                <span className="skill-ac__icon">
                  <SkillIcon />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex items-baseline gap-2 min-w-0">
                    {/* The human name first («Investigación profunda»); the
                        command it types stays beside it, quieter. */}
                    {opt.title && opt.title !== opt.name && (
                      <span className="skill-ac__label">{opt.title}</span>
                    )}
                    <span
                      className="skill-ac__name"
                      data-quiet={(opt.title && opt.title !== opt.name) || undefined}
                    >
                      /{opt.name}
                    </span>
                    {opt.source === 'user' && (
                      <span className="skill-ac__mine">{t('chat.skills.mine')}</span>
                    )}
                  </span>
                  <span className="skill-ac__desc">{opt.description}</span>
                </span>
              </li>
            );
          })}
        </ul>
      </Popover>
    </>
  );
}
