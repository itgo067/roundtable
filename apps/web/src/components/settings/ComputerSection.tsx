import { useState, type ReactNode } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { useComputer, type ComputerView } from '../../hooks/useComputer';
import type { ComputerKind } from '../../hooks/useCapabilities';
import { Icon } from '../ui/Icon';
import { ResendVerificationButton } from './EmailVerificationNotice';
import { SectionHead } from './SectionHead';

/** The public repository self-host instances run (AGPL-3.0). */
export const PUBLIC_REPO_URL = 'https://github.com/wonder-red/roundtable';
/** How an admin turns on per-user computers (public docs). */
export const COMPUTER_DOCS_URL = `${PUBLIC_REPO_URL}/blob/main/docs/computer.md#configuration`;

/** What the panel says about the computer right now. */
export type ComputerDisplayState =
  | 'off'
  | 'starting'
  | 'on'
  | 'pending_infra'
  | 'email_unverified'
  | 'exhausted'
  | 'unavailable';

export function displayState(view: ComputerView): ComputerDisplayState {
  if (!view.available) {
    if (view.reason === 'not_configured') return 'pending_infra';
    if (view.reason === 'email_unverified') return 'email_unverified';
    return 'unavailable';
  }
  if (view.state === 'awake') return 'on';
  if (view.state === 'creating') return 'starting';
  if (view.hours?.exhausted) return 'exhausted';
  return 'off';
}

const TONE: Partial<Record<ComputerDisplayState, string>> = {
  on: 'ok',
  starting: 'active',
  pending_infra: 'warn',
  email_unverified: 'warn',
  exhausted: 'warn',
};

function useFormat() {
  const { i18n } = useTranslation();
  const locale = i18n.language?.startsWith('en') ? 'en-US' : 'es';
  const n = (v: number) => new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(v);
  const date = (iso: string) =>
    new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'long', timeZone: 'UTC' }).format(
      new Date(iso)
    );
  const MiB = 1024 * 1024;
  const GiB = 1024 * MiB;
  const bytes = (b: number) =>
    b < GiB ? `${n(Math.round(b / MiB))} MB` : `${n(Math.round((b / GiB) * 10) / 10)} GB`;
  return { n, date, bytes };
}

function Meter({ value, max, label }: { value: number; max: number; label: string }) {
  const pct = Math.max(0, Math.min(100, Math.round((value / max) * 100)));
  return (
    <div
      className="ds-meter"
      role="meter"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={max}
      aria-valuenow={Math.min(value, max)}
    >
      <span style={{ width: `${pct}%` }} />
    </div>
  );
}

/** Live use while it is on: CPU (share of its vCPU), RAM and disk, a bar each. */
function LiveUsage({ usage }: { usage: NonNullable<ComputerView['usage']> }) {
  const { t } = useTranslation();
  const { n, bytes } = useFormat();
  const lines: Array<{ key: string; label: string; value: number; max: number }> = [];
  if (usage.cpuPercent !== null) {
    lines.push({
      key: 'cpu',
      label: t('settings.computer.usage.cpu', { value: n(Math.round(usage.cpuPercent)) }),
      value: usage.cpuPercent,
      max: 100,
    });
  }
  if (usage.memory?.limitBytes) {
    lines.push({
      key: 'ram',
      label: t('settings.computer.usage.ram', {
        used: bytes(usage.memory.usedBytes),
        total: bytes(usage.memory.limitBytes),
      }),
      value: usage.memory.usedBytes,
      max: usage.memory.limitBytes,
    });
  }
  if (usage.disk.usedBytes !== null && usage.disk.limitBytes) {
    lines.push({
      key: 'disk',
      label: t('settings.computer.usage.disk', {
        used: bytes(usage.disk.usedBytes),
        total: bytes(usage.disk.limitBytes),
      }),
      value: usage.disk.usedBytes,
      max: usage.disk.limitBytes,
    });
  }
  if (lines.length === 0) return null;
  return (
    <div className="computer__usage" role="group" aria-label={t('settings.computer.usage.title')}>
      {lines.map((line) => (
        <div key={line.key} className="computer__usage-line">
          <span className="meta tnum">{line.label}</span>
          <Meter value={line.value} max={line.max} label={line.label} />
        </div>
      ))}
      {usage.disk.overQuota && (
        <p className="meta" role="status">
          {t('settings.computer.usage.diskFull')}
        </p>
      )}
    </div>
  );
}

/** Which computer runs the agent's work, in plain words (never a vendor). */
function HostCard({
  kind,
  pool,
  edition,
}: {
  kind: ComputerKind;
  pool: boolean;
  edition?: string;
}) {
  const { t } = useTranslation();
  const cores =
    kind === 'local' && typeof navigator !== 'undefined' && navigator.hardwareConcurrency > 0
      ? navigator.hardwareConcurrency
      : null;
  return (
    <div className="panel computer__host" data-kind={kind}>
      <span className="computer__icon" aria-hidden>
        <Icon name="monitor" size={20} />
      </span>
      <div className="computer__host-text">
        <p className="computer__eyebrow">{t('settings.computer.worksOn')}</p>
        <h3 className="computer__name">{t(`settings.computer.kind.${kind}.title`)}</h3>
        {kind === 'self' ? (
          <p className="computer__body">
            <Trans
              i18nKey="settings.computer.kind.self.body"
              components={{
                repo: (
                  <a
                    href={PUBLIC_REPO_URL}
                    target="_blank"
                    rel="noreferrer noopener"
                    className="link"
                  />
                ),
              }}
            />
          </p>
        ) : (
          <p className="computer__body">{t(`settings.computer.kind.${kind}.body`)}</p>
        )}
        {cores !== null && (
          <p className="meta tnum">{t('settings.computer.kind.local.cores', { count: cores })}</p>
        )}
        {kind === 'self' && pool && (
          <p className="meta">{t('settings.computer.kind.self.poolOn')}</p>
        )}
        {kind === 'self' && !pool && (
          <p className="meta">
            <Trans i18nKey="settings.computer.kind.self.poolOff" components={{ code: <code /> }} />{' '}
            <a href={COMPUTER_DOCS_URL} target="_blank" rel="noreferrer noopener" className="link">
              {t('settings.computer.kind.self.poolOffLink')}
            </a>
          </p>
        )}
      </div>
    </div>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="computer__fact">
      <dt className="computer__label">{label}</dt>
      <dd className="computer__value">{children}</dd>
    </div>
  );
}

/** State, resources, hours and the controls of a computer the API runs. */
function ComputerControls() {
  const { t } = useTranslation();
  const { n, date } = useFormat();
  const live = useComputer(true);
  const [confirming, setConfirming] = useState(false);
  const { view } = live;

  if (!view) {
    return live.loading ? (
      <p className="row__meta" role="status">
        {t('settings.computer.loading')}
      </p>
    ) : (
      <div role="alert" className="notice" data-tone="danger">
        <span>{live.error ?? t('settings.computer.errors.load')}</span>
        <button type="button" className="link-btn" onClick={() => void live.refresh()}>
          {t('settings.computer.retry')}
        </button>
      </div>
    );
  }

  const state = displayState(view);
  const res = view.resources;
  const hours = view.hours;
  const limit = hours?.limitSeconds ?? null;
  const exists = view.available && (view.state === 'awake' || view.state === 'asleep');
  const canWake = state === 'off' && live.busy === null;
  const hoursLabel =
    hours && limit !== null
      ? t('settings.computer.hours.of', {
          used: n(Math.floor(hours.usedSeconds / 360) / 10),
          limit: n(limit / 3600),
        })
      : null;

  return (
    <div className="panel computer__panel">
      <dl className="computer__facts">
        <Fact label={t('settings.computer.label.state')}>
          <span className="status" data-tone={TONE[state]} role="status">
            {t(`settings.computer.state.${state}`)}
          </span>
        </Fact>
        {res && state !== 'email_unverified' && (
          <Fact label={t('settings.computer.label.resources')}>
            <span className="tnum">
              {t(
                res.full
                  ? 'settings.computer.resourcesFull'
                  : res.persistent
                    ? 'settings.computer.resources'
                    : 'settings.computer.resourcesNoDisk',
                { vcpu: n(res.vcpu), ram: n(res.ramGb), disk: n(res.diskGb) }
              )}
            </span>
            {state === 'on' && view.usage && <LiveUsage usage={view.usage} />}
          </Fact>
        )}
        {hours && hoursLabel && (
          <Fact label={t('settings.computer.label.hours')}>
            <div className="computer__hours">
              <span className="tnum">{hoursLabel}</span>
              {limit! > 0 && <Meter value={hours.usedSeconds} max={limit!} label={hoursLabel} />}
              {hours.exhausted && (
                <span className="meta">
                  {t('settings.computer.hours.exhausted', { date: date(hours.resetsAt) })}
                </span>
              )}
            </div>
          </Fact>
        )}
        {res && view.available && (
          <Fact label={t('settings.computer.label.idle')}>
            {res.idleMinutes
              ? t('settings.computer.idle.after', { minutes: res.idleMinutes })
              : t('settings.computer.idle.default')}
          </Fact>
        )}
      </dl>

      {state === 'pending_infra' && (
        <p className="meta">{t('settings.computer.pendingInfra.self')}</p>
      )}
      {state === 'unavailable' && <p className="meta">{t('settings.computer.unavailable')}</p>}
      {state === 'email_unverified' && (
        <div role="note" className="notice computer__notice" data-tone="warning">
          <div>
            <p>{t('settings.computer.verifyEmail')}</p>
            <ResendVerificationButton />
          </div>
        </div>
      )}
      {view.available && view.state === 'absent' && (
        <p className="meta">{t('settings.computer.firstWake')}</p>
      )}
      {live.error && (
        <div role="alert" className="notice computer__notice" data-tone="danger">
          <span>{live.error}</span>
        </div>
      )}

      {view.available && (
        <div className="computer__actions">
          {state === 'on' ? (
            <button
              type="button"
              className="btn-secondary btn-sm"
              disabled={live.busy !== null}
              aria-busy={live.busy === 'sleep' || undefined}
              onClick={() => void live.sleep()}
            >
              {t('settings.computer.sleep')}
            </button>
          ) : (
            <button
              type="button"
              className="btn-primary btn-sm"
              disabled={!canWake}
              aria-busy={live.busy === 'wake' || state === 'starting' || undefined}
              onClick={() => void live.wake()}
            >
              {t('settings.computer.wake')}
            </button>
          )}
          {exists && !confirming && (
            <button
              type="button"
              className="link-btn"
              data-tone="danger"
              disabled={live.busy !== null}
              onClick={() => setConfirming(true)}
            >
              {t('settings.computer.deleteFiles')}
            </button>
          )}
        </div>
      )}
      {exists && confirming && (
        <div
          role="alertdialog"
          aria-label={t('settings.computer.deleteFiles')}
          className="computer__confirm"
        >
          <p className="meta">{t('settings.computer.deleteConfirm')}</p>
          <div className="computer__actions">
            <button
              type="button"
              className="btn-danger btn-sm"
              disabled={live.busy !== null}
              aria-busy={live.busy === 'delete' || undefined}
              onClick={() => {
                void live.remove().then(() => setConfirming(false));
              }}
            >
              {t('settings.computer.deleteYes')}
            </button>
            <button type="button" className="btn-ghost btn-sm" onClick={() => setConfirming(false)}>
              {t('settings.computer.cancel')}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * Ajustes → Computadora (every edition; docs/computer.md). Says which
 * computer runs the agent's work: «Tu computadora» on the desktop (this
 * device) and on self-host (the server running the open-source code). Where
 * the API runs a computer for the user (the admin's pool) it shows the
 * state, resources, this month's hours and «Encender» / «Apagar» / «Borrar
 * archivos».
 */
export function ComputerSection({
  headingId,
  kind,
  edition,
  pool,
  ready = true,
}: {
  headingId: string;
  kind: ComputerKind;
  /** The edition (a self-host may run its computers in a cloud provider). */
  edition?: string;
  /** Self-host: the admin turned on per-user computers. */
  pool: boolean;
  /** The capabilities answered (avoids flashing the wrong edition). */
  ready?: boolean;
}) {
  const { t } = useTranslation();
  const controlled = kind === 'self' && pool;
  return (
    <section aria-labelledby={headingId} className="computer">
      <SectionHead
        id={headingId}
        title={t('settings.tabs.computer')}
        description={t('settings.computer.desc')}
      />
      {!ready ? (
        <p className="row__meta" role="status">
          {t('settings.computer.loading')}
        </p>
      ) : (
        <div className="computer__stack">
          <HostCard kind={kind} pool={pool} edition={edition} />
          {controlled && <ComputerControls />}
        </div>
      )}
    </section>
  );
}

export default ComputerSection;
