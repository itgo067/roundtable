import { useTranslation } from 'react-i18next';
import { latestVersions, readCreateFileResult } from '../../lib/deliverables';
import { errorOf } from '../../lib/human-error';
import type { ToolCardProps } from './types';
import { FileDownloadRow } from './FileDownloadRow';
import { FailureCard } from './Failure';
import { ResultCard } from './ResultCard';

/**
 * `create_file` as the landing's document cards: one card per file created
 * (type tile, name, type and size, Descargar). Failed attempts never pile up:
 * they collapse into ONE failure card with the reason and «Se intentó N veces»
 * when no file came out, or into a quiet note on the file card when a later
 * attempt worked.
 */
export function CreateFileCard({ calls }: ToolCardProps) {
  const { t } = useTranslation();
  const files = latestVersions(
    calls.map((c) => readCreateFileResult(c.result)).filter((f) => f !== null)
  );
  const running = calls.filter((c) => c.result === undefined);
  const failed = calls.filter((c) => c.result !== undefined && !readCreateFileResult(c.result));
  const lastError = failed.length ? errorOf(failed[failed.length - 1]!.result) : null;
  const name = (calls[0]?.args as { filename?: string } | undefined)?.filename;
  return (
    <>
      {files.map((file, i) => (
        <FileDownloadRow
          key={file.id}
          file={file}
          note={
            file.versions > 1
              ? t('app.file.versions', { count: file.versions })
              : i === 0 && failed.length > 0
                ? t('app.error.retriedOk', { count: failed.length })
                : undefined
          }
        />
      ))}
      {running.map((c, i) => {
        const args = (c.args ?? {}) as { filename?: string; format?: string };
        return (
          <ResultCard
            key={`r${i}`}
            kind="doc-pending"
            icon="doc"
            tag={t('app.card.document')}
            running
          >
            <p className="res__title" role="status" aria-live="polite">
              {/* While the model writes it (`tool.preparing`), the name shows
                  as soon as it is readable: «Redactando ensayo.pdf…»; a
                  hairline sweeps while it writes (design system: «con barrido»). */}
              {args.filename
                ? t('app.file.drafting', { name: args.filename })
                : t('chat.files.creating')}
            </p>
            <div className="rt-sweep-line doc__sweep" aria-hidden />
          </ResultCard>
        );
      })}
      {files.length === 0 && running.length === 0 && failed.length > 0 && (
        <FailureCard
          icon="doc"
          tag={t('app.card.document')}
          title={name}
          error={lastError}
          attempts={failed.length}
        />
      )}
    </>
  );
}
