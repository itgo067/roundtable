import { useTranslation } from 'react-i18next';
import type { ComposerMode } from '../../lib/modes';
import { Icon } from '../ui/Icon';
import { ModeGlyph } from '../mesa/ModeGlyph';

/**
 * The agent's mode suggestion as a one-tap chip («¿Lo llevo al Consejo?»)
 * with the suggested mode's mesa drawn at 16px.
 * Accepting re-runs the last request in that mode; nothing switches on its
 * own because multi-model modes cost more.
 */
export function ModeSuggestionChip({
  mode,
  reason,
  onAccept,
  disabled = false,
}: {
  mode: Exclude<ComposerMode, 'single'>;
  reason?: string;
  onAccept: () => void;
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  // Imagine's cost is its cloud time (the limits line under the composer).
  const cost = mode === 'imagine' ? t('app.mode.cost.imagine') : t('app.suggest.costNote');
  return (
    <div className="suggest" data-mode={mode}>
      <button
        type="button"
        className="suggest__btn relative z-[1]"
        onClick={onAccept}
        disabled={disabled}
        aria-label={`${t(`app.suggest.${mode}`)} ${t('app.suggest.aria', { mode: t(`app.mode.${mode}`) })}`}
        data-testid="mode-suggestion"
      >
        <ModeGlyph mode={mode} size={16} />
        <span>{t(`app.suggest.${mode}`)}</span>
        <Icon name="arrow-right" size={14} />
      </button>
      {reason ? (
        <span className="suggest__reason">
          {reason} · {cost}
        </span>
      ) : (
        <span className="suggest__reason">{cost}</span>
      )}
    </div>
  );
}
