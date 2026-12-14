import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { downloadDeliverable, formatBytes, type DeliverableFile } from '../../lib/deliverables';
import { Icon } from '../ui/Icon';
import { RunningMark } from './icons';

/**
 * One generated file as the landing's document card: a paper icon, the kind
 * («Documento»), the file name, type + size, and Download.
 */
export function FileDownloadRow({
  file,
  note,
  compact = false,
}: {
  file: DeliverableFile;
  /** Quiet line under the meta (e.g. «Salió al 3.er intento»). */
  note?: string;
  /** Mini form for the Mesa panel. */
  compact?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const [state, setState] = useState<'idle' | 'loading' | 'error'>('idle');

  const download = async () => {
    setState('loading');
    try {
      await downloadDeliverable(file.id, file.filename);
      setState('idle');
    } catch {
      setState('error');
    }
  };

  const meta = [file.format.toUpperCase(), formatBytes(file.size, i18n.language)]
    .filter(Boolean)
    .join(' · ');

  return (
    <article
      className={`res res--doc rt-resolve${compact ? ' res--mini' : ''}`}
      aria-label={file.filename}
    >
      <span className="doc__icon" aria-hidden data-format={file.format}>
        <Icon name="doc" size={compact ? 16 : 20} />
        <span className="doc__type">{file.format.toUpperCase()}</span>
      </span>
      <div className="doc__text">
        <p className="tag">
          <span>{t('app.card.document')}</span>
        </p>
        <p className="res__title doc__name" title={file.filename}>
          {file.filename}
        </p>
        <p className="meta tnum">
          {meta}
          {state === 'error' && (
            <span role="alert" style={{ color: 'var(--danger)' }}>
              {' · '}
              {t('chat.files.downloadFailed')}
            </span>
          )}
        </p>
        {note && <p className="meta">{note}</p>}
      </div>
      <button
        type="button"
        onClick={() => void download()}
        disabled={state === 'loading'}
        aria-label={t('chat.files.downloadAria', { name: file.filename })}
        className={compact ? 'icon-btn icon-btn--sm doc__dl' : 'btn-secondary btn-sm doc__dl'}
      >
        {state === 'loading' ? <RunningMark /> : <Icon name="download" size={16} />}
        {!compact && (
          <span>
            {state === 'loading' ? t('chat.files.downloading') : t('chat.files.download')}
          </span>
        )}
      </button>
    </article>
  );
}
