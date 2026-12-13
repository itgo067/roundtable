import { useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { Icon } from '../ui/Icon';
import { apiUrl } from '../../lib/imagine';
import {
  budgetUse,
  compactNumber,
  roleVoiceOf,
  type FactoryApproval,
  type FactoryRole,
  type FactoryView,
  type MemberStatus,
} from '../../lib/imagine-factory';
import { useFactoryActions } from '../../lib/imagine-factory-actions';
import { plainTitle } from './plain-detail';

/*
 * The factory's cards on the board («Columna + tarjetas»; docs/imagine.md,
 * «Fábrica: la Mesa»): Equipo (the chosen roles and how they are doing, the
 * budget underneath), App en vivo (the app the team runs, in a sandboxed
 * frame), the approvals the run waits on, and «Presupuesto agotado». The
 * graph is FactoryGraph.tsx. Show, don't explain: one word of status
 * per role, the why only on hover or tap.
 */

export function roleLabel(t: (k: string) => string, role: FactoryRole): string {
  return t(`app.factory.role.${role}`);
}

/** The role's avatar: its initial in the voice of its stage. */
export function RoleAvatar({
  role,
  status,
  size = 28,
}: {
  role: FactoryRole;
  status?: MemberStatus;
  size?: number;
}) {
  const { t } = useTranslation();
  const name = roleLabel(t, role);
  return (
    <span
      className="fx-av"
      data-s={status}
      style={{ ['--v' as string]: roleVoiceOf(role), width: size, height: size }}
      aria-hidden
    >
      {name.charAt(0).toLocaleUpperCase()}
      {status === 'done' && (
        <i className="fx-av__badge">
          <Icon name="check" size={9} />
        </i>
      )}
      {status === 'failed' && (
        <i className="fx-av__badge">
          <Icon name="x" size={9} />
        </i>
      )}
      {status === 'blocked' && (
        <i className="fx-av__badge">
          <Icon name="lock" size={9} />
        </i>
      )}
    </span>
  );
}

// ─── Presupuesto ──────────────────────────────────────────────────────────────

function Meter({
  label,
  value,
  max,
  text,
}: {
  label: string;
  value: number;
  max: number;
  text: string;
}) {
  const f = max > 0 ? Math.min(1, value / max) : 0;
  const level = f >= 1 ? 'out' : f >= 0.8 ? 'high' : 'ok';
  return (
    <div className="fx-meter" data-level={level}>
      <span className="fx-meter__label">{label}</span>
      <span
        className="fx-meter__bar"
        role="meter"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={Math.round(max)}
        aria-valuenow={Math.round(Math.min(value, max))}
        aria-valuetext={text}
      >
        <i style={{ width: `${(f * 100).toFixed(1)}%` }} />
      </span>
      <span className="fx-meter__text tnum">{text}</span>
    </div>
  );
}

export function FactoryBudgetMeter({ state }: { state: FactoryView }) {
  const { t, i18n } = useTranslation();
  const u = budgetUse(state.budget);
  if (u.tokensMax <= 0 && u.minutesMax <= 0) return null;
  const lng = i18n.language;
  return (
    <div className="fx-budget" aria-label={t('app.factory.budget.label')} role="group">
      <Meter
        label={t('app.factory.budget.tokens')}
        value={u.tokens}
        max={u.tokensMax}
        text={t('app.factory.budget.of', {
          used: compactNumber(u.tokens, lng),
          max: compactNumber(u.tokensMax, lng),
        })}
      />
      <Meter
        label={t('app.factory.budget.time')}
        value={u.minutes}
        max={u.minutesMax}
        text={t('app.factory.budget.minutes', {
          used: Math.floor(u.minutes),
          max: Math.round(u.minutesMax),
        })}
      />
    </div>
  );
}

/** Pausar / Reanudar while the run works (the composer's «Detener» stops it). */
export function PauseToggle({ paused }: { paused: boolean }) {
  const { t } = useTranslation();
  const { control } = useFactoryActions();
  const [busy, setBusy] = useState(false);
  if (!control) return null;
  const label = t(paused ? 'app.factory.control.resume' : 'app.factory.control.pause');
  return (
    <button
      type="button"
      className="fx-pause"
      disabled={busy}
      onClick={() => {
        setBusy(true);
        void control(paused ? 'resume' : 'pause')
          .catch(() => {})
          .finally(() => setBusy(false));
      }}
    >
      <Icon name={paused ? 'arrow-right' : 'minus'} size={13} />
      <span>{label}</span>
    </button>
  );
}

// ─── Aprobaciones ────────────────────────────────────────────────────────────

export function FactoryApprovalCard({
  state,
  approval,
}: {
  state: FactoryView;
  approval: FactoryApproval;
}) {
  const { t } = useTranslation();
  const { decide } = useFactoryActions();
  const titleId = useId();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [decided, setDecided] = useState<'approved' | 'declined' | null>(
    approval.status === 'pending' ? null : approval.status
  );
  const task = state.tasks[approval.taskId];
  const act = async (yes: boolean) => {
    setBusy(true);
    setError(false);
    try {
      await decide!(approval.id, yes);
      setDecided(yes ? 'approved' : 'declined');
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div
      role="group"
      aria-labelledby={titleId}
      className="bcard ok fx-approve"
      data-outcome={decided ?? undefined}
    >
      <p id={titleId} className="ok__title">
        <Icon name={approval.kind === 'destructive' ? 'alert' : 'lock'} size={16} />
        <span>{t(`app.factory.approval.title.${approval.kind}`)}</span>
      </p>
      {task && (
        <p className="meta fx-approve__task">
          <RoleAvatar role={task.role} size={18} />
          <span>
            {roleLabel(t, task.role)} · {plainTitle(task.title)}
          </span>
        </p>
      )}
      {approval.summary && <p className="ok__wants">{approval.summary}</p>}
      {approval.command && <pre className="ok__call">{approval.command}</pre>}
      {decided ? (
        <span className="ok__outcome" data-outcome={decided === 'approved' ? 'allowed' : undefined}>
          <Icon name={decided === 'approved' ? 'check' : 'x'} size={14} />
          {t(`app.factory.approval.${decided}`)}
        </span>
      ) : (
        decide && (
          <div className="ok__actions">
            {error && (
              <span role="alert" className="ok__error">
                {t('app.factory.approval.error')}
              </span>
            )}
            <button
              type="button"
              className="btn-secondary btn-sm"
              disabled={busy}
              onClick={() => void act(false)}
            >
              {t('app.factory.approval.deny')}
            </button>
            <button
              type="button"
              className="btn-primary btn-sm"
              disabled={busy}
              onClick={() => void act(true)}
            >
              {t('app.factory.approval.allow')}
            </button>
          </div>
        )
      )}
    </div>
  );
}

// ─── Presupuesto agotado ─────────────────────────────────────────────────────

/** How much «Ampliar» adds to every limit. */
const RAISE = 1.5;

export function FactoryBudgetCard({ state }: { state: FactoryView }) {
  const { t, i18n } = useTranslation();
  const { raiseLimits } = useFactoryActions();
  const titleId = useId();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [raised, setRaised] = useState(false);
  const { limits } = state.budget;
  const next = {
    maxTokens: Math.round(limits.maxTokens * RAISE),
    maxMinutes: Math.round(limits.maxMinutes * RAISE),
  };
  const act = async () => {
    setBusy(true);
    setError(false);
    try {
      await raiseLimits!({ tokens: next.maxTokens, minutes: next.maxMinutes });
      setRaised(true);
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div role="group" aria-labelledby={titleId} className="bcard ok fx-spent">
      <p id={titleId} className="ok__title">
        <Icon name="clock" size={16} />
        <span>{t('app.factory.budget.spent')}</span>
      </p>
      {state.message && <p className="ok__wants">{state.message}</p>}
      <FactoryBudgetMeter state={state} />
      {raised ? (
        <span className="ok__outcome" data-outcome="allowed">
          <Icon name="check" size={14} />
          {t('app.factory.budget.raised')}
        </span>
      ) : (
        raiseLimits && (
          <div className="ok__actions">
            {error && (
              <span role="alert" className="ok__error">
                {t('app.factory.budget.error')}
              </span>
            )}
            <button
              type="button"
              className="btn-primary btn-sm"
              disabled={busy}
              onClick={() => void act()}
            >
              {t('app.factory.budget.raise', {
                tokens: compactNumber(next.maxTokens, i18n.language),
                minutes: next.maxMinutes,
              })}
            </button>
          </div>
        )
      )}
    </div>
  );
}

// ─── Sin computadora ─────────────────────────────────────────────────────────

/** The instance has no computer for this user: where to turn it on. */
export function FactoryNoComputer({ live = true }: { live?: boolean }) {
  const { t } = useTranslation();
  return (
    <div className="msg-error turn-error fx-nocomp" role={live ? 'alert' : 'note'}>
      <Icon name="monitor" size={16} className="mt-0.5 shrink-0" />
      <div className="turn-error__body">
        <p>{t('app.factory.noComputer.title')}</p>
        <div className="res__actions">
          <Link to="/settings?tab=computer" className="btn-secondary btn-sm">
            {t('app.factory.noComputer.go')}
          </Link>
        </div>
      </div>
    </div>
  );
}

// ─── App en vivo ─────────────────────────────────────────────────────────────

/** Ask for a fresh URL this long before the current one expires. */
const REFRESH_EARLY_MS = 2 * 60_000;

function useLivePath(slug: string | null, port: number | null) {
  const { livePreview } = useFactoryActions();
  const [live, setLive] = useState<{ path: string; expiresAt: number } | null>(null);
  const [failed, setFailed] = useState(false);
  const [round, setRound] = useState(0);
  useEffect(() => {
    if (!slug || !port) return;
    let off = false;
    livePreview(slug, port)
      .then((r) => {
        if (off) return;
        setLive({ path: r.path, expiresAt: Date.parse(r.expiresAt) || Date.now() + 60 * 60_000 });
        setFailed(false);
      })
      .catch(() => !off && setFailed(true));
    return () => {
      off = true;
    };
  }, [slug, port, round, livePreview]);
  useEffect(() => {
    if (!live) return;
    const wait = Math.max(10_000, live.expiresAt - Date.now() - REFRESH_EARLY_MS);
    const id = window.setTimeout(() => setRound((n) => n + 1), wait);
    return () => window.clearTimeout(id);
  }, [live]);
  return { src: live ? apiUrl(live.path) : null, failed };
}

export function FactoryPreviewCard({ state, live }: { state: FactoryView; live: boolean }) {
  const { t } = useTranslation();
  const port = state.preview?.port ?? null;
  const { src, failed } = useLivePath(state.slug, port);
  const [device, setDevice] = useState<'desktop' | 'mobile'>('desktop');
  const address = state.slug ? `${state.slug} · :${port}` : `:${port}`;
  return (
    <section className="bcard im-preview fx-preview" aria-label={t('app.factory.preview.label')}>
      <div className="tag im-preview__tag">
        <Icon name="monitor" size={14} />
        <span>{t('app.factory.preview.label')}</span>
        <span className="fx-device" role="group" aria-label={t('app.factory.preview.device')}>
          {(['desktop', 'mobile'] as const).map((d) => (
            <button
              key={d}
              type="button"
              aria-pressed={device === d}
              aria-label={t(`app.factory.preview.${d}`)}
              title={t(`app.factory.preview.${d}`)}
              onClick={() => setDevice(d)}
            >
              <Icon name={d === 'desktop' ? 'monitor' : 'smartphone'} size={14} />
            </button>
          ))}
        </span>
        {live && (
          <span className="im-live" data-live>
            <i aria-hidden />
            {t('app.factory.preview.live')}
          </span>
        )}
      </div>
      <div className="im-browser">
        <div className="im-browser__bar" aria-hidden>
          <i />
          <i />
          <i />
          <span>{address}</span>
        </div>
        <div className="im-browser__view fx-preview__view" data-device={device}>
          {src ? (
            <iframe
              key={src}
              src={src}
              title={t('app.factory.preview.frameTitle', { title: state.title || address })}
              sandbox="allow-scripts allow-forms allow-popups allow-modals allow-downloads"
              referrerPolicy="no-referrer"
            />
          ) : (
            <div className="im-browser__empty">
              {failed ? (
                <span className="meta">{t('app.factory.preview.failed')}</span>
              ) : (
                <span className="im-browser__shimmer animate-shimmer" />
              )}
            </div>
          )}
        </div>
      </div>
      {src && (
        <p className="meta im-preview__foot">
          <a href={src} target="_blank" rel="noopener noreferrer" className="link">
            {t('app.factory.preview.open')}
          </a>
        </p>
      )}
    </section>
  );
}
