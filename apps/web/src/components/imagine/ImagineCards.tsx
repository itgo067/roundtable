import { useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Icon } from '../ui/Icon';
import { ToolCards } from '../tool-cards/registry';
import { useTurnActions } from '../../lib/turn-actions';
import { useImagineActions } from '../../lib/imagine-actions';
import { IMAGINE_ROLES } from '../../lib/voices';
import {
  RING,
  ROLE_KEY,
  activeSeat,
  apiUrl,
  arcDash,
  declinePublish,
  exportProject,
  fetchProject,
  formatElapsed,
  publishProject,
  publishedHref,
  publishedLabel,
  roleVoice,
  saveProject,
  seatPoint,
  teamView,
  unpublishProject,
  type ImagineProjectView,
  type ImagineRunState,
} from '../../lib/imagine';
import type { ToolCallRecord } from '../../types/chat';
import { relativeTime } from '../../lib/relative-time';
import { ImagineAssumptions, useRunReports } from './ImagineChecks';

/*
 * Imagine's cards on the board («Columna + tarjetas»; design system
 * ImagineEquipo / ImagineConstruyendo / ImaginePublicado):
 *   Equipo (1 col): the Anillo with one seat per agent in its fixed voice
 *   Vista previa (2 cols): the real app in a sandboxed browser frame
 *   Plan (1 col): the same Plan card as every run
 *   Publicar (approval) → Publicado (1 col), GitHub (1 col)
 * The generated app always sits inside a browser frame so it never reads as
 * Roundtable's own interface.
 */

/** Re-renders every second while `on` (elapsed time, «hace 4 s»). */
export function useTick(on: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [on]);
  return now;
}

/** Elapsed run time: the server's figure, then ticking locally while live. */
export function useElapsed(state: ImagineRunState, live: boolean): number {
  const [seen, setSeen] = useState(() => ({ d: state.durationMs, at: Date.now() }));
  if (seen.d !== state.durationMs) setSeen({ d: state.durationMs, at: Date.now() });
  const now = useTick(live);
  return live ? state.durationMs + Math.max(0, now - seen.at) : state.durationMs;
}

function useProject(projectId: string, version: number | null, refreshKey = 0) {
  const [project, setProject] = useState<ImagineProjectView | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let off = false;
    fetchProject(projectId, version)
      .then((p) => !off && (setProject(p), setFailed(false)))
      .catch(() => !off && setFailed(true));
    return () => {
      off = true;
    };
  }, [projectId, version, refreshKey]);
  return { project, setProject, failed };
}

/** The «verb» of the seat working now: Planificando, Construyendo… */
export function workingVerb(state: ImagineRunState, t: (k: string) => string): string {
  const seat = activeSeat(state);
  if (state.reviewRounds > 0 && seat?.role === 'build') return t('app.imagine.verb.fixing');
  return t(`app.imagine.verb.${seat?.role ?? (state.phase === 'done' ? 'publish' : 'plan')}`);
}

// ─── Equipo ──────────────────────────────────────────────────────────────────

export function ImagineTeamCard({ state, live }: { state: ImagineRunState; live: boolean }) {
  const { t, i18n } = useTranslation();
  const view = teamView(state, live);
  const elapsed = useElapsed(state, live);
  const seat = activeSeat(state);
  const failedSeat = state.team.find((s) => s.status === 'fail');
  const at = seat ? IMAGINE_ROLES.indexOf(seat.role) + 1 : 0;
  const time = formatElapsed(elapsed, i18n.language);
  const [title, meta] =
    view === 'done'
      ? [t('app.imagine.team.done'), t('app.imagine.team.doneMeta', { time })]
      : view === 'failed'
        ? [
            t('app.imagine.team.failed'),
            t('app.imagine.team.failedMeta', {
              role: t(ROLE_KEY[failedSeat?.role ?? 'build']),
            }),
          ]
        : view === 'stopped'
          ? [t('app.imagine.team.stopped'), time]
          : view === 'asking'
            ? [
                t('app.imagine.team.asking'),
                t('app.imagine.team.askingMeta', {
                  role: t(ROLE_KEY[state.question?.role ?? 'plan']),
                }),
              ]
            : view === 'review'
              ? [
                  t('app.imagine.verb.fixing'),
                  t('app.imagine.team.round', {
                    n: state.reviewRounds + 1,
                    total: state.reviewRounds + 2,
                  }),
                ]
              : [workingVerb(state, t), t('app.imagine.team.progress', { at, time })];
  const statusKey = (
    s: ImagineRunState['team'][number]['status'],
    role?: ImagineRunState['team'][number]['role']
  ) =>
    s === 'run'
      ? live
        ? view === 'asking' && role === state.question?.role
          ? 'ask'
          : 'run'
        : 'wait'
      : s === 'fail'
        ? 'fail'
        : s === 'done'
          ? 'done'
          : 'wait';
  const review = IMAGINE_ROLES.indexOf('review');
  const build = IMAGINE_ROLES.indexOf('build');
  const rp = seatPoint(review);
  const bp = seatPoint(build);
  return (
    <section className="bcard im-team" data-view={view} aria-label={t('app.imagine.team.label')}>
      <p className="tag">
        <Icon name="team" size={14} />
        <span>{t('app.imagine.team.label')}</span>
      </p>
      <div className="im-team__top">
        <div className="im-team__ring">
          <svg
            viewBox={`0 0 ${RING.size} ${RING.size}`}
            width={RING.size}
            height={RING.size}
            aria-hidden="true"
            className="im-ring"
          >
            {state.team.map((s, i) => {
              const d = arcDash(i);
              const k = view === 'done' ? 'done' : statusKey(s.status, s.role);
              return (
                <circle
                  key={`arc-${s.role}`}
                  cx={RING.c}
                  cy={RING.c}
                  r={RING.r}
                  className={`im-arc im-arc--${k}`}
                  strokeDasharray={d.dasharray}
                  strokeDashoffset={d.dashoffset}
                  transform={`rotate(-90 ${RING.c} ${RING.c})`}
                />
              );
            })}
            {view === 'review' && (
              <path
                d={`M${rp.x.toFixed(1)} ${rp.y.toFixed(1)} Q${RING.c} ${RING.c} ${bp.x.toFixed(1)} ${bp.y.toFixed(1)}`}
                className="im-loop"
              />
            )}
            {state.team.map((s, i) => {
              const p = seatPoint(i);
              const k = view === 'done' ? 'done' : statusKey(s.status, s.role);
              return (
                <g key={`seat-${s.role}`}>
                  <circle
                    cx={p.x}
                    cy={p.y}
                    r={RING.seat}
                    className={`im-seat im-seat--${k}`}
                    style={{ fill: roleVoice(s.role) }}
                  />
                  {(k === 'run' || k === 'ask') && (
                    <circle cx={p.x} cy={p.y} r={RING.halo} className="im-halo" />
                  )}
                </g>
              );
            })}
          </svg>
          <div className="im-team__c">
            <b>{title}</b>
            <span className="meta tnum">{meta}</span>
          </div>
        </div>
        <ol className="im-ags">
          {state.team.map((s) => {
            const k = view === 'done' ? 'done' : statusKey(s.status, s.role);
            // The running seat says what it does and for how long («… · 42 s»).
            // The time sits next to the status so a long line never hides it.
            const took =
              k === 'run' && typeof s.since === 'number'
                ? formatElapsed(elapsed - s.since, i18n.language)
                : null;
            return (
              <li key={s.role} className="im-ag" data-s={k}>
                <i style={{ background: roleVoice(s.role) }} aria-hidden />
                <b>{t(ROLE_KEY[s.role])}</b>
                <span className="meta" title={took ? `${s.line} · ${took}` : s.line}>
                  {s.line}
                </span>
                <em className="tnum">
                  {t(`app.imagine.seat.${k}`)}
                  {took ? ` · ${took}` : ''}
                </em>
              </li>
            );
          })}
        </ol>
      </div>
      {view === 'review' && (
        <p className="meta im-loopnote">
          {t('app.imagine.team.returned', { count: state.returned })}
        </p>
      )}
      <span className="sr-only" role={live ? 'status' : undefined}>
        {title}: {meta}
      </span>
    </section>
  );
}

// ─── Vista previa ────────────────────────────────────────────────────────────

/** The address shown in the browser frame: the published one, or the slug to be. */
function addressLabel(state: ImagineRunState, project: ImagineProjectView | null): string | null {
  if (project?.published) return publishedLabel(project.published);
  const slug = project?.slug ?? state.slug;
  if (!slug) return null;
  return project?.domain ? `${slug}.${project.domain}` : slug;
}

export function ImaginePreviewCard({ state, live }: { state: ImagineRunState; live: boolean }) {
  const { t, i18n } = useTranslation();
  const { project } = useProject(state.projectId, state.version);
  const [changeSeen, setChangeSeen] = useState<{ at: number; seen: number } | null>(null);
  const changeAt = state.change?.at ?? null;
  if (changeAt !== null && changeSeen?.at !== changeAt)
    setChangeSeen({ at: changeAt, seen: Date.now() });
  const now = useTick(live && changeAt !== null);
  const src = project?.preview ? apiUrl(project.preview.path) : null;
  const { frameRef, selftest } = useRunReports(state, live, src, project?.preview?.n ?? null);
  const ago = changeSeen ? Math.max(0, Math.round((now - changeSeen.seen) / 1000)) : 0;
  const label = addressLabel(state, project);
  return (
    <section className="bcard im-preview" aria-label={t('app.imagine.preview.label')}>
      <p className="tag im-preview__tag">
        <Icon name="monitor" size={14} />
        <span>{t('app.imagine.preview.label')}</span>
        {state.version !== null && (
          <span className="im-live" data-live={live || undefined}>
            {live && <i aria-hidden />}
            {live
              ? t('app.imagine.preview.live', { n: state.version })
              : t('app.imagine.preview.version', { n: state.version })}
          </span>
        )}
      </p>
      <div className="im-browser">
        <div className="im-browser__bar" aria-hidden>
          <i />
          <i />
          <i />
          <span>{label ?? t('app.imagine.preview.blank')}</span>
        </div>
        <div className="im-browser__view">
          {src ? (
            <iframe
              ref={frameRef}
              key={src}
              src={src}
              title={t('app.imagine.preview.frameTitle', { title: state.title || label || '' })}
              sandbox="allow-scripts allow-forms allow-popups allow-modals allow-downloads"
              referrerPolicy="no-referrer"
              loading={live ? 'eager' : 'lazy'}
            />
          ) : (
            <div className="im-browser__empty">
              {state.version === null ? (
                <span className="meta">{t('app.imagine.preview.waiting')}</span>
              ) : (
                <span className="im-browser__shimmer animate-shimmer" />
              )}
            </div>
          )}
          {selftest}
          {state.change && live && (
            <span className="im-changed" aria-hidden>
              {t('app.imagine.preview.changed', {
                role: t(ROLE_KEY[state.change.role]),
                change: lowerFirst(state.change.text, i18n.language),
                ago: t('app.imagine.preview.ago', { s: ago }),
              })}
            </span>
          )}
        </div>
      </div>
      <p className="meta im-preview__foot">
        {t('app.imagine.preview.where')}
        {src && (
          <>
            {' · '}
            <a href={src} target="_blank" rel="noopener noreferrer" className="link">
              {t('app.imagine.preview.open')}
            </a>
          </>
        )}
      </p>
    </section>
  );
}

function lowerFirst(text: string, lng: string): string {
  return text ? text.charAt(0).toLocaleLowerCase(lng) + text.slice(1) : text;
}

// ─── Plan ────────────────────────────────────────────────────────────────────

/** The run's plan as the same Plan card every run shows (Anillo 28px). */
export function ImaginePlanCard({ state }: { state: ImagineRunState }) {
  if (state.plan.length === 0) return null;
  const todos = state.plan.map((p, i) => ({
    id: String(i + 1),
    content: p.text,
    status: p.status,
  }));
  const call: ToolCallRecord = { name: 'todo_write', args: { todos }, result: { todos } };
  return (
    <div className="bcard">
      <ToolCards toolCalls={[call]} />
      <ImagineAssumptions state={state} />
    </div>
  );
}

// ─── Publicar / Publicado ────────────────────────────────────────────────────

export function ImaginePublishCard({
  state,
  messageId,
  latest,
}: {
  state: ImagineRunState;
  messageId?: string;
  latest: boolean;
}) {
  const { t, i18n } = useTranslation();
  const { onPublishChange } = useImagineActions();
  const [refresh, setRefresh] = useState(0);
  const { project, setProject } = useProject(state.projectId, null, refresh);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [copied, setCopied] = useState(false);
  const titleId = useId();
  const [saved, setSaved] = useState<{ path: string } | { downloaded: true } | null>(null);
  const [saveError, setSaveError] = useState(false);
  // Publishing is on unless the API says it is off (older API: on).
  const canPublish = project?.publishing !== false;
  const pending = state.publish?.status === 'pending' && latest && canPublish;
  const version = state.publish?.version ?? state.version ?? project?.latest ?? null;

  const act = async (fn: () => Promise<ImagineProjectView | void>) => {
    setBusy(true);
    setError(false);
    try {
      const next = await fn();
      if (next) setProject(next);
      else setRefresh((n) => n + 1);
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  };
  const publish = (n: number | null) =>
    act(async () => {
      const next = await publishProject(state.projectId, {
        ...(n ? { version: n } : {}),
        slug: state.slug,
        messageId,
      });
      if (next.published)
        onPublishChange?.(state.projectId, {
          status: 'published',
          version: next.published.version,
          url: publishedHref(next.published),
        });
      return next;
    });

  if (pending) {
    const address = project?.published
      ? publishedLabel(project.published)
      : project?.domain
        ? `${project?.slug ?? state.slug}.${project.domain}`
        : `${window.location.host}/api/s/${project?.slug ?? state.slug}/`;
    return (
      <div role="group" aria-labelledby={titleId} className="bcard ok im-approve">
        <p id={titleId} className="ok__title">
          <Icon name="lock" size={16} />
          <span>{t('app.imagine.publish.askTitle')}</span>
        </p>
        <p className="meta">{t('app.imagine.publish.askMeta', { n: version ?? 1 })}</p>
        <p className="ok__wants">{t('app.imagine.publish.askWants', { address })}</p>
        {project?.published && (
          <span className="ok__warn">
            <Icon name="alert" size={14} />
            {t('app.imagine.publish.replaces')}
          </span>
        )}
        <div className="ok__actions">
          {error && (
            <span role="alert" className="ok__error">
              {t('app.imagine.publish.error')}
            </span>
          )}
          <button
            type="button"
            className="btn-secondary btn-sm"
            disabled={busy}
            onClick={() =>
              void act(async () => {
                await declinePublish(state.projectId, messageId);
                onPublishChange?.(state.projectId, { status: 'declined' });
              })
            }
          >
            {t('app.imagine.publish.deny')}
          </button>
          <button
            type="button"
            className="btn-primary btn-sm"
            disabled={busy || !version}
            onClick={() => void publish(version)}
          >
            {t('app.imagine.publish.allow')}
          </button>
        </div>
        <p className="meta">{t('app.imagine.publish.note')}</p>
      </div>
    );
  }

  const pub = project?.published ?? null;
  const save = async () => {
    setBusy(true);
    setSaveError(false);
    setSaved(null);
    try {
      setSaved(
        await saveProject(
          state.projectId,
          project?.slug ?? state.slug ?? 'imagine',
          state.version ?? project?.latest ?? undefined
        )
      );
    } catch {
      setSaveError(true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="bcard im-pub" aria-label={t('app.imagine.published.label')}>
      <p className="tag">
        <Icon name="globe" size={14} />
        <span>{pub ? t('app.imagine.published.label') : t('app.imagine.published.notYet')}</span>
      </p>
      {pub ? (
        <>
          <a className="im-url" href={publishedHref(pub)} target="_blank" rel="noopener noreferrer">
            {publishedLabel(pub)}
          </a>
          <p className="meta tnum">
            {t('app.imagine.published.when', {
              when: pub.at ? relativeTime(pub.at, i18n.language) : '',
              n: pub.version,
            })}
          </p>
        </>
      ) : (
        <p className="meta">
          {canPublish ? t('app.imagine.published.notYetBody') : t('app.imagine.published.offBody')}
        </p>
      )}
      {project && project.versions.length > 0 && (
        <ol className="im-vers" aria-label={t('app.imagine.published.versions')}>
          {project.versions.slice(0, 5).map((v) => {
            const current = pub?.version === v.n;
            return (
              <li key={v.n} data-on={current || undefined}>
                <span className="im-vers__t">
                  v{v.n} · {v.change ?? t('app.imagine.published.noChange')}
                </span>
                {current ? (
                  <span className="meta">{t('app.imagine.published.current')}</span>
                ) : !canPublish ? null : (
                  <button
                    type="button"
                    className="link-btn"
                    disabled={busy}
                    onClick={() => void publish(v.n)}
                  >
                    {pub ? t('app.imagine.published.restore') : t('app.imagine.published.publish')}
                  </button>
                )}
              </li>
            );
          })}
        </ol>
      )}
      {error && (
        <p role="alert" className="meta im-error">
          {t('app.imagine.publish.error')}
        </p>
      )}
      {pub && (
        <div className="im-actions">
          <a
            className="btn-secondary btn-sm"
            href={publishedHref(pub)}
            target="_blank"
            rel="noopener noreferrer"
          >
            {t('app.imagine.published.open')}
          </a>
          <button
            type="button"
            className="btn-ghost btn-sm"
            onClick={() => {
              void navigator.clipboard?.writeText(publishedHref(pub)).then(() => {
                setCopied(true);
                window.setTimeout(() => setCopied(false), 1600);
              });
            }}
          >
            {copied ? t('app.imagine.published.copied') : t('app.imagine.published.copy')}
          </button>
          <button
            type="button"
            className="btn-ghost btn-sm"
            disabled={busy}
            onClick={() => void act(() => unpublishProject(state.projectId))}
          >
            {t('app.imagine.published.unpublish')}
          </button>
        </div>
      )}
      <div className="im-actions">
        <button
          type="button"
          className="btn-secondary btn-sm"
          disabled={busy || (state.version ?? project?.latest ?? null) === null}
          onClick={() => void save()}
        >
          <Icon name="download" size={14} />
          {t('app.imagine.save.action')}
        </button>
      </div>
      <p role="status" aria-live="polite" className="meta">
        {saved && 'path' in saved && t('app.imagine.save.done', { path: saved.path })}
        {saved && 'downloaded' in saved && t('app.imagine.save.downloaded')}
      </p>
      {saveError && (
        <p role="alert" className="meta im-error">
          {t('app.imagine.save.error')}
        </p>
      )}
    </section>
  );
}

// ─── GitHub ──────────────────────────────────────────────────────────────────

export function ImagineGithubCard({ state }: { state: ImagineRunState }) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  return (
    <section className="bcard im-gh" aria-label="GitHub">
      <p className="tag">
        <Icon name="code" size={14} />
        <span>GitHub</span>
      </p>
      <p className="im-gh__title">{t('app.imagine.github.title')}</p>
      <p className="meta">{t('app.imagine.github.body', { count: state.files.length })}</p>
      <div className="im-actions">
        <button
          type="button"
          className="btn-secondary btn-sm"
          disabled={busy || state.version === null}
          onClick={() => {
            setBusy(true);
            setError(false);
            exportProject(state.projectId, state.slug || 'imagine', state.version ?? undefined)
              .catch(() => setError(true))
              .finally(() => setBusy(false));
          }}
        >
          <Icon name="download" size={14} />
          {t('app.imagine.github.export')}
        </button>
      </div>
      {error && (
        <p role="alert" className="meta im-error">
          {t('app.imagine.github.error')}
        </p>
      )}
      <p className="meta im-gh__next">{t('app.imagine.github.connectNext')}</p>
    </section>
  );
}

// ─── Falla ───────────────────────────────────────────────────────────────────

export function ImagineFailureCard({ state }: { state: ImagineRunState }) {
  const { t } = useTranslation();
  const { retry } = useTurnActions();
  const role = state.team.find((s) => s.status === 'fail')?.role ?? 'build';
  return (
    <article className="bcard res res--failed im-fail" data-state="failed" role="group">
      <p className="tag">
        <Icon name="alert" size={14} />
        <span>Imagine · {t(ROLE_KEY[role])}</span>
      </p>
      <p className="res__title">
        {state.title ? t('app.error.titleNamed', { name: state.title }) : t('app.error.title')}
      </p>
      <p className="res__body">
        {state.version
          ? t('app.imagine.fail.bodyKept', { role: t(ROLE_KEY[role]), n: state.version })
          : t('app.imagine.fail.body', { role: t(ROLE_KEY[role]) })}
      </p>
      <div className="res__actions">
        {retry && (
          <button type="button" className="btn-secondary btn-sm" onClick={retry}>
            <Icon name="refresh" size={14} />
            {t('app.error.retry')}
          </button>
        )}
        {state.error && (
          <details className="res__detail">
            <summary>{t('app.error.detail')}</summary>
            <p className="meta res__raw">{state.error}</p>
          </details>
        )}
      </div>
    </article>
  );
}

// ─── Recibo de Imagine ───────────────────────────────────────────────────────

/** «5 pasos · equipo de agentes · 2 revisiones · 12 archivos · 6 min»: never an invented figure. */
export function ImagineReceiptLine({ state }: { state: ImagineRunState }) {
  const { t, i18n } = useTranslation();
  const agents = state.team.filter((s) => s.status === 'done' || s.model).length;
  return (
    <p className="im-receipt tnum">
      <span>
        <b>{state.plan.length}</b> {t('app.imagine.receipt.steps', { count: state.plan.length })}
      </span>
      <span>
        <b>{agents}</b> {t('app.imagine.receipt.agents', { count: agents })}
      </span>
      <span>
        <b>{state.reviewRounds}</b>{' '}
        {t('app.imagine.receipt.reviews', { count: state.reviewRounds })}
      </span>
      <span>
        <b>{state.files.length}</b> {t('app.imagine.receipt.files', { count: state.files.length })}
      </span>
      <span>
        <b>{formatElapsed(state.durationMs, i18n.language)}</b>
      </span>
    </p>
  );
}
