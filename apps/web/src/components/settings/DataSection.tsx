import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  assistantApi,
  type DataFormat,
  type DataKind,
  type ImportResult,
} from '../../lib/assistant-api';
import { Icon, type IconName } from '../ui/Icon';
import { SectionHead } from './SectionHead';

/**
 * Ajustes → Datos (native assistant phase 2): take the agenda (.ics),
 * contacts (.vcf), tasks and notes (Markdown / CSV) with you, or bring them
 * from another app. Imports add to what is there (repeats are skipped);
 * nothing is deleted. Everything is the signed-in user's own data.
 */

const KINDS: ReadonlyArray<{ kind: DataKind; icon: IconName; formats: DataFormat[] }> = [
  { kind: 'agenda', icon: 'calendar', formats: ['ics'] },
  { kind: 'contacts', icon: 'user', formats: ['vcf'] },
  { kind: 'tasks', icon: 'tasks', formats: ['md', 'csv'] },
  { kind: 'notes', icon: 'note', formats: ['md', 'csv'] },
];

/** Same cap as the API (5 MB of text). */
const MAX_BYTES = 5_000_000;

function save(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  try {
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.rel = 'noopener';
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    a.remove();
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 1_000);
  }
}

type Outcome =
  | { tone: 'ok'; result: ImportResult }
  | { tone: 'error'; text: string }
  | { tone: 'busy' };

function KindRow({ kind, icon, formats }: (typeof KINDS)[number]) {
  const { t, i18n } = useTranslation();
  const ids = useId();
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [downloading, setDownloading] = useState<DataFormat | null>(null);
  const name = t(`settings.data.kind.${kind}`);
  const extensions = formats.map((f) => `.${f}`).join(', ');
  const fileNames: Record<DataKind, { es: string; en: string }> = {
    agenda: { es: 'agenda', en: 'agenda' },
    contacts: { es: 'contactos', en: 'contacts' },
    tasks: { es: 'tareas', en: 'tasks' },
    notes: { es: 'notas', en: 'notes' },
  };

  const download = async (format: DataFormat) => {
    setDownloading(format);
    setOutcome(null);
    try {
      const blob = await assistantApi.exportFile(kind, format, i18n.language);
      const base = fileNames[kind][i18n.language.startsWith('en') ? 'en' : 'es'];
      save(blob, `${base}.${format}`);
    } catch {
      setOutcome({ tone: 'error', text: t('settings.data.failed') });
    } finally {
      setDownloading(null);
    }
  };

  const upload = async (file: File | undefined) => {
    if (!file) return;
    if (file.size > MAX_BYTES) {
      setOutcome({ tone: 'error', text: t('settings.data.tooBig') });
      return;
    }
    const ext = file.name.toLowerCase().split('.').pop() as DataFormat | undefined;
    const format = ext && formats.includes(ext) ? ext : formats[0];
    setOutcome({ tone: 'busy' });
    try {
      const content = await file.text();
      const result = await assistantApi.importFile(kind, content, format);
      setOutcome(
        result.status === 'empty'
          ? { tone: 'error', text: t('settings.data.empty', { name: file.name }) }
          : { tone: 'ok', result }
      );
    } catch (err) {
      const status = (err as { status?: unknown }).status;
      setOutcome({
        tone: 'error',
        text:
          status === 422
            ? t('settings.data.empty', { name: file.name })
            : status === 413
              ? t('settings.data.tooBig')
              : t('settings.data.failed'),
      });
    }
  };

  const summary = (r: ImportResult) =>
    [
      t('settings.data.done', { count: r.imported }),
      r.skipped > 0 ? t('settings.data.skipped', { count: r.skipped }) : null,
      r.warnings.length > 0
        ? t('settings.data.warnings', { count: r.warnings.length, first: r.warnings[0] })
        : null,
    ]
      .filter(Boolean)
      .join(' ');

  return (
    <li className="row dt-row" role="group" aria-labelledby={`${ids}-name`}>
      <span className="dt-row__icon" aria-hidden>
        <Icon name={icon} size={18} />
      </span>
      <div className="row__main">
        <h3 id={`${ids}-name`} className="row__title">
          {name}
        </h3>
        <p className="row__meta">{t(`settings.data.kindHint.${kind}`)}</p>
        {outcome?.tone === 'busy' && (
          <p className="row__meta" role="status">
            {t('settings.data.working')}
          </p>
        )}
        {outcome?.tone === 'ok' && (
          <p className="row__meta dt-row__ok" role="status">
            <Icon name="check" size={13} />
            {summary(outcome.result)}
          </p>
        )}
        {outcome?.tone === 'error' && (
          <p className="field__error" role="alert">
            {outcome.text}
          </p>
        )}
      </div>
      <div className="row__actions dt-row__actions">
        {formats.map((format) => (
          <button
            key={format}
            type="button"
            className="btn-secondary btn-sm"
            disabled={downloading !== null}
            aria-label={t('settings.data.downloadAria', { kind: name, format: `.${format}` })}
            onClick={() => void download(format)}
          >
            <Icon name="download" size={14} />
            {t('settings.data.download', { format: `.${format}` })}
          </button>
        ))}
        <label className="btn-ghost btn-sm dt-row__file">
          <Icon name="upload" size={14} />
          <span aria-hidden>{t('settings.data.choose')}</span>
          <input
            type="file"
            className="sr-only"
            accept={formats.map((f) => `.${f}`).join(',')}
            aria-label={t('settings.data.chooseAria', { kind: name, formats: extensions })}
            disabled={outcome?.tone === 'busy'}
            onChange={(e) => {
              void upload(e.target.files?.[0]);
              e.target.value = '';
            }}
          />
        </label>
      </div>
    </li>
  );
}

export function DataSection({ headingId }: { headingId: string }) {
  const { t } = useTranslation();
  return (
    <section aria-labelledby={headingId}>
      <SectionHead
        id={headingId}
        title={t('settings.tabs.data')}
        description={t('settings.data.desc')}
      />
      <p className="section__desc dt__note">
        {t('settings.data.exportHint')} {t('settings.data.importHint')}
      </p>
      <ul className="panel rows dt">
        {KINDS.map((k) => (
          <KindRow key={k.kind} {...k} />
        ))}
      </ul>
    </section>
  );
}
