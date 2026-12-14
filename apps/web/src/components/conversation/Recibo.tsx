import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Icon } from '../ui/Icon';
import {
  formatCost,
  formatDuration,
  formatTokens,
  type ExchangeReceipt,
  type Provenance,
} from '../../lib/receipt';

/*
 * The run's receipt (design system `Recibo`): always the same fields, in
 * Onest with tabular figures. Compact in the Mesa strip (after «✓ Listo en N
 * pasos»), and at the end of each exchange as one quiet line that opens the
 * table: each model with its voice, tokens in / out and estimated cost, the
 * tools used, the steps and the time. And each result card's reverse,
 * «Cómo se hizo» (`HowItWasMade`).
 */

type T = (key: string, o?: Record<string, unknown>) => string;

/** «3 modelos · 2,1 k tokens · ≈ 0,004 US$ · 38 s» (the parts after the status). */
export function receiptParts(r: ExchangeReceipt, t: T, lng: string): string[] {
  const tokens = r.inputTokens + r.outputTokens;
  return [
    t('app.receipt.models', { count: r.modelCount }),
    ...(tokens > 0 ? [t('app.receipt.tokens', { n: formatTokens(tokens, lng) })] : []),
    formatCost(r.costUsd, lng, t, r.local),
    ...(r.durationMs > 0 ? [formatDuration(r.durationMs, t)] : []),
  ];
}

/** The strip's compact receipt, next to «✓ Listo en N pasos». */
export function ReciboMini({ receipt }: { receipt: ExchangeReceipt }) {
  const { t, i18n } = useTranslation();
  return (
    <span className="recibo-mini tnum">
      {receiptParts(receipt, t as T, i18n.language).map((p, i) => (
        <span key={i}>
          <span aria-hidden> · </span>
          {p}
        </span>
      ))}
    </span>
  );
}

/**
 * The receipt at the end of an exchange: one line that opens the table.
 * `status` replaces «Listo en N pasos» when the run left something pending
 * or unverified (Imagine), so the receipt never claims more than the checks.
 */
export function Recibo({
  receipt,
  status,
  waiting = false,
}: {
  receipt: ExchangeReceipt;
  status?: string | null;
  /** The run paused on the user (a question): «Te necesita», never «Listo». */
  waiting?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const lng = i18n.language;
  const [open, setOpen] = useState(false);
  const id = useId();
  const parts = receiptParts(receipt, t as T, lng);
  return (
    <section className="recibo" aria-label={t('app.receipt.aria')} data-open={open || undefined}>
      <button
        type="button"
        className="recibo__line tnum"
        aria-expanded={open}
        aria-controls={id}
        title={open ? t('app.receipt.hide') : t('app.receipt.show')}
        onClick={() => setOpen((v) => !v)}
      >
        <span
          className="recibo__ok"
          data-partial={(status && !waiting) || undefined}
          data-waiting={waiting || undefined}
        >
          <Icon name={waiting ? 'reply' : status ? 'alert' : 'check'} size={13} />
          {status ??
            (receipt.steps > 0
              ? t('app.turn.doneInSteps', { count: receipt.steps })
              : t('app.turn.done'))}
        </span>
        {parts.map((p, i) => (
          <span key={i} className="recibo__part">
            {p}
          </span>
        ))}
        <span className="recibo__chev" aria-hidden>
          <Icon name="chevron-down" size={14} />
        </span>
      </button>
      {open && (
        <div id={id} className="recibo__body rt-resolve">
          {receipt.models.length > 0 && (
            <div className="recibo__scroll">
              <table className="recibo__table tnum">
                <thead>
                  <tr>
                    <th scope="col">{t('app.receipt.model')}</th>
                    <th scope="col">{t('app.receipt.in')}</th>
                    <th scope="col">{t('app.receipt.out')}</th>
                    <th scope="col">{t('app.receipt.cost')}</th>
                  </tr>
                </thead>
                <tbody>
                  {receipt.models.map((m) => (
                    <tr key={m.key}>
                      <th scope="row">
                        <span aria-hidden className="dot" style={{ background: m.voice }} />
                        {m.name}
                      </th>
                      <td>{formatTokens(m.inputTokens, lng)}</td>
                      <td>{formatTokens(m.outputTokens, lng)}</td>
                      <td>{formatCost(m.costUsd, lng, t as T, m.local)}</td>
                    </tr>
                  ))}
                </tbody>
                {receipt.models.length > 1 && (
                  <tfoot>
                    <tr>
                      <th scope="row">{t('app.receipt.total')}</th>
                      <td>{formatTokens(receipt.inputTokens, lng)}</td>
                      <td>{formatTokens(receipt.outputTokens, lng)}</td>
                      <td>{formatCost(receipt.costUsd, lng, t as T, receipt.local)}</td>
                    </tr>
                  </tfoot>
                )}
              </table>
            </div>
          )}
          <dl className="recibo__facts">
            <dt>{t('app.receipt.tools')}</dt>
            <dd>
              {receipt.tools.length > 0 ? receipt.tools.join(' · ') : t('app.receipt.noTools')}
            </dd>
            <dt>{t('app.receipt.steps')}</dt>
            <dd className="tnum">{receipt.steps > 0 ? receipt.steps : '—'}</dd>
            <dt>{t('app.receipt.duration')}</dt>
            <dd className="tnum">
              {receipt.durationMs > 0 ? formatDuration(receipt.durationMs, t as T) : '—'}
            </dd>
          </dl>
          <p className="meta recibo__note">{t('app.receipt.note')}</p>
        </div>
      )}
    </section>
  );
}

/** A result card's reverse: «Cómo se hizo». */
export function HowItWasMade({ p }: { p: Provenance }) {
  const { t } = useTranslation();
  return (
    <dl className="how__facts">
      <dt>{p.models.length > 1 ? t('app.receipt.model') : t('app.receipt.howModel')}</dt>
      <dd>
        {p.models.length > 0
          ? p.models.map((m) => (
              <span key={m.name} className="how__model">
                <i aria-hidden className="dot" style={{ background: m.voice }} />
                {m.name}
              </span>
            ))
          : '—'}
      </dd>
      <dt>{t('app.receipt.howTool')}</dt>
      <dd>{p.tool}</dd>
      {p.sources.length > 0 && (
        <>
          <dt>{t('app.receipt.howSources')}</dt>
          <dd className="how__sources">{p.sources.join(' · ')}</dd>
        </>
      )}
      {p.ms !== null && (
        <>
          <dt>{t('app.receipt.howTime')}</dt>
          <dd className="tnum">
            {p.ms < 1000 ? t('app.receipt.underSecond') : formatDuration(p.ms, t as T)}
          </dd>
        </>
      )}
      {p.cost && (
        <>
          <dt>{t('app.receipt.howCostLabel')}</dt>
          <dd className="tnum">{p.cost}</dd>
        </>
      )}
    </dl>
  );
}
