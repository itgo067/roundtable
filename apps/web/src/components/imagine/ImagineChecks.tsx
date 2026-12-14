import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Icon } from '../ui/Icon';
import { useImagineActions } from '../../lib/imagine-actions';
import {
  askProject,
  fetchProject,
  readFrameReport,
  sendRunReport,
  setDecideForMe,
  DECIDE_DEFAULT_KEY,
  ROLE_KEY,
  type ImagineAsk,
  type ImagineCheck,
  type ImagineClaim,
  type ImagineRunState,
} from '../../lib/imagine';
import { storage } from '../../lib/storage';

/*
 * Imagine v1.1 cards (docs/imagine.md): what Revisa verified (a per-claim
 * checklist; unknowns are never a pass), what the team decided for the user
 * («Decídelo tú», one tap to change it), «Solo preguntar» (a read-only Q&A
 * about the project) and the relay of the preview's runtime reports.
 *
 * Idea credit: storytold/craft-anything (MIT OR Apache-2.0); independent
 * re-implementation, no code copied.
 */

const CHECK_KEY: Record<string, string> = {
  static: 'app.imagine.checks.group.static',
  tokens: 'app.imagine.checks.group.tokens',
  runtime: 'app.imagine.checks.group.runtime',
  selftest: 'app.imagine.checks.group.selftest',
  review: 'app.imagine.checks.group.review',
};

type Row = { key: string; s: 'pass' | 'fail' | 'unknown'; title: string; detail: string };

function rowsOf(check: ImagineCheck): Row[] {
  return [
    ...check.claims.map((c: ImagineClaim) => ({
      key: `${check.id}:${c.id}`,
      s: c.passed ? ('pass' as const) : ('fail' as const),
      title: c.title,
      detail: c.detail,
    })),
    ...check.unknowns.map((u, i) => ({
      key: `${check.id}:?${i}`,
      s: 'unknown' as const,
      title: u,
      detail: '',
    })),
  ];
}

function Mark({ s }: { s: Row['s'] }) {
  return (
    <span className="im-claim__mark" aria-hidden>
      {s === 'pass' ? (
        <Icon name="check" size={12} strokeWidth={2.5} />
      ) : s === 'fail' ? (
        <Icon name="x" size={12} strokeWidth={2.5} />
      ) : (
        '?'
      )}
    </span>
  );
}

/**
 * «Revisa · lo que comprobó»: the typed checks of the latest version, failing
 * claims and unknowns first; the passing ones fold into «N comprobaciones
 * superadas». The engine decides on these fields, never on prose.
 */
export function ImagineChecksCard({ state }: { state: ImagineRunState }) {
  const { t } = useTranslation();
  const rows = state.checks.flatMap((c) => rowsOf(c).map((r) => ({ ...r, group: c.id })));
  if (rows.length === 0) return null;
  const failing = rows.filter((r) => r.s === 'fail');
  const unknown = rows.filter((r) => r.s === 'unknown');
  const passing = rows.filter((r) => r.s === 'pass');
  const tokens = state.checks.find((c) => c.id === 'tokens');
  const kept = state.checks.find((c) => c.note && /^(Reutilizado|Reused)/.test(c.note))?.note;
  const status =
    state.good === true
      ? t('app.imagine.checks.good')
      : failing.length > 0
        ? t('app.imagine.checks.failing', { count: failing.length })
        : t('app.imagine.checks.unknown', { count: unknown.length });
  const list = (items: typeof rows) => (
    <ul className="im-claims">
      {items.map((r) => (
        <li key={r.key} className="im-claim" data-s={r.s}>
          <Mark s={r.s} />
          <span className="im-claim__text">
            <span className="im-claim__title">{r.title}</span>
            {r.detail && <span className="meta im-claim__detail">{r.detail}</span>}
          </span>
          <span className="sr-only">({t(`app.imagine.checks.state.${r.s}`)})</span>
        </li>
      ))}
    </ul>
  );
  return (
    <section
      className="bcard im-checks"
      data-good={state.good === true || undefined}
      aria-label={t('app.imagine.checks.label')}
    >
      <p className="tag">
        <Icon name="shield" size={14} />
        <span>{t('app.imagine.checks.label')}</span>
      </p>
      <p className="im-checks__status">
        <b>{status}</b>
        {state.selfRepaired && <span className="meta"> · {t('app.imagine.checks.round0')}</span>}
      </p>
      {kept && <p className="meta">{kept}</p>}
      {[...failing, ...unknown].length > 0 && list([...failing, ...unknown])}
      {passing.length > 0 && (
        <details
          className="im-checks__ok"
          open={failing.length + unknown.length === 0 && passing.length <= 6}
        >
          <summary className="meta">
            {t('app.imagine.checks.passed', { count: passing.length })}
          </summary>
          {list(passing)}
        </details>
      )}
      {typeof tokens?.score === 'number' && (
        <p className="meta tnum im-checks__score">
          {t('app.imagine.checks.tokens', { pct: Math.round(tokens.score * 100) })}
        </p>
      )}
      <span className="sr-only">
        {Object.keys(CHECK_KEY)
          .filter((k) => state.checks.some((c) => c.id === k))
          .map((k) => t(CHECK_KEY[k]!))
          .join(', ')}
      </span>
    </section>
  );
}

// ─── Supuestos (under the Plan) ──────────────────────────────────────────────

/** «N supuestos»: the defaults the team chose without asking, folded. */
export function ImagineAssumptions({ state }: { state: ImagineRunState }) {
  const { t } = useTranslation();
  const n = state.assumptions.length;
  if (n === 0) return null;
  return (
    <details className="im-assume">
      <summary>
        <Icon name="note" size={14} />
        <span>{t('app.imagine.assumptions.count', { count: n })}</span>
      </summary>
      <ul>
        {state.assumptions.map((a, i) => (
          <li key={i} data-sev={a.severity}>
            <span>{a.text}</span>
            <span className="meta">
              {t(ROLE_KEY[a.role])}
              {a.severity === 'high' ? ` · ${t('app.imagine.assumptions.high')}` : ''}
            </span>
          </li>
        ))}
      </ul>
      <p className="meta">{t('app.imagine.assumptions.how')}</p>
    </details>
  );
}

// ─── Decidí (Decídelo tú) ────────────────────────────────────────────────────

/** What the team decided instead of asking; one tap asks for another option. */
export function ImagineDecidedCard({ state }: { state: ImagineRunState }) {
  const { t } = useTranslation();
  const { tellTeam } = useImagineActions();
  const [sent, setSent] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  if (state.decisions.length === 0) return null;
  return (
    <section className="bcard im-decided" aria-label={t('app.imagine.decided.label')}>
      <p className="tag">
        <Icon name="sparkle" size={14} />
        <span>{t('app.imagine.decided.label')}</span>
      </p>
      <ul className="im-decided__list">
        {state.decisions.map((d, i) => (
          <li key={i}>
            <p className="im-decided__choice">
              {t('app.imagine.decided.choice', { choice: d.choice })}
            </p>
            <p className="meta">
              {t(ROLE_KEY[d.role])} · {d.question}
            </p>
            {d.why && <p className="im-decided__why">{d.why}</p>}
            {d.options.filter((o) => o !== d.choice).length > 0 && (
              <div
                className="im-decided__opts"
                role="group"
                aria-label={t('app.imagine.decided.change')}
              >
                <span className="meta" aria-hidden>
                  {t('app.imagine.decided.changeTo')}
                </span>
                {d.options
                  .filter((o) => o !== d.choice)
                  .map((o) => {
                    const text = t('app.imagine.decided.changeText', {
                      question: d.question,
                      option: o,
                    });
                    return (
                      <button
                        key={o}
                        type="button"
                        className="chip"
                        disabled={!tellTeam || sent !== null}
                        aria-pressed={sent === text || undefined}
                        onClick={() => {
                          if (!tellTeam) return;
                          setSent(text);
                          setFailed(false);
                          void tellTeam(text).then((ok) => {
                            if (!ok) {
                              setSent(null);
                              setFailed(true);
                            }
                          });
                        }}
                      >
                        {o}
                      </button>
                    );
                  })}
              </div>
            )}
          </li>
        ))}
      </ul>
      {sent && (
        <p className="meta" role="status">
          {t('app.imagine.decided.sent')}
        </p>
      )}
      {failed && (
        <p className="meta im-error" role="alert">
          {t('app.imagine.decided.failed')}
        </p>
      )}
    </section>
  );
}

// ─── Solo preguntar ──────────────────────────────────────────────────────────

/**
 * «Solo preguntar»: ask about the project without changing it (one model
 * call, no run, no version, no cloud time). The last Q&As stay with the
 * project and reach the next run only as background. Also holds the project's
 * «Decídelo tú» switch.
 */
export function ImagineAskCard({ state }: { state: ImagineRunState }) {
  const { t, i18n } = useTranslation();
  const [asks, setAsks] = useState<ImagineAsk[]>([]);
  const [decide, setDecide] = useState(state.decideForMe);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const inputId = useId();
  useEffect(() => {
    let off = false;
    fetchProject(state.projectId)
      .then((p) => {
        if (off) return;
        setAsks(p.asks ?? []);
        if (typeof p.decideForMe === 'boolean') setDecide(p.decideForMe);
      })
      .catch(() => {});
    return () => {
      off = true;
    };
  }, [state.projectId]);
  const submit = async () => {
    const q = text.trim();
    if (!q || busy) return;
    setBusy(true);
    setError(false);
    try {
      const entry = await askProject(state.projectId, q, i18n.language);
      setAsks((prev) => [...prev, entry].slice(-10));
      setText('');
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  };
  const recent = asks.slice(-3);
  return (
    <section className="bcard im-ask" aria-label={t('app.imagine.askOnly.label')}>
      <p className="tag">
        <Icon name="reply" size={14} />
        <span>{t('app.imagine.askOnly.label')}</span>
      </p>
      <p className="meta">{t('app.imagine.askOnly.body')}</p>
      {recent.length > 0 && (
        <ol className="im-ask__list" aria-live="polite">
          {recent.map((a, i) => (
            <li key={`${a.at}-${i}`}>
              <p className="im-ask__q">{a.q}</p>
              <p className="im-ask__a">{a.a}</p>
            </li>
          ))}
        </ol>
      )}
      <form
        className="im-ask__form"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <label htmlFor={inputId} className="sr-only">
          {t('app.imagine.askOnly.label')}
        </label>
        <input
          id={inputId}
          className="input"
          value={text}
          maxLength={1000}
          placeholder={t('app.imagine.askOnly.placeholder')}
          onChange={(e) => setText(e.target.value)}
          disabled={busy}
        />
        <button type="submit" className="btn-secondary btn-sm" disabled={busy || !text.trim()}>
          {busy ? t('app.imagine.askOnly.busy') : t('app.imagine.askOnly.send')}
        </button>
      </form>
      {error && (
        <p className="meta im-error" role="alert">
          {t('app.imagine.askOnly.error')}
        </p>
      )}
      <label className="im-decide">
        <input
          type="checkbox"
          checked={decide}
          onChange={(e) => {
            const next = e.target.checked;
            setDecide(next);
            storage.set(DECIDE_DEFAULT_KEY, next ? 'true' : 'false');
            setDecideForMe(state.projectId, next).catch(() => setDecide(!next));
          }}
        />
        <span>
          <b>{t('app.imagine.decide.label')}</b>
          <span className="meta">{t('app.imagine.decide.body')}</span>
        </span>
      </label>
    </section>
  );
}

// ─── Runtime reports from the preview ────────────────────────────────────────

/**
 * Relays the preview frame's runtime reports (probe, self-test) to the live
 * run, only from OUR frames (`event.source`) and only for the version the run
 * waits for. Returns a ref for the visible frame and, when the kind needs it,
 * the hidden self-test frame's element.
 *
 * `frameVersion` is the version the frames actually load. Right after a new
 * version the project is still being fetched and the frames show the
 * previous one: nothing is relayed (and no self-test frame is mounted) until
 * they load the version the run waits for, so an old version's report can
 * never be filed under the new one.
 */
export function useRunReports(
  state: ImagineRunState,
  live: boolean,
  frameSrc: string | null,
  frameVersion: number | null = null
): { frameRef: React.RefObject<HTMLIFrameElement>; selftest: React.ReactNode } {
  const frameRef = useRef<HTMLIFrameElement>(null);
  const testRef = useRef<HTMLIFrameElement>(null);
  const sent = useRef(new Set<string>());
  const runId = state.runId;
  const awaiting = live ? state.awaiting : null;
  const waiting = awaiting?.version ?? null;
  const version = waiting !== null && frameVersion === waiting ? waiting : null;
  useEffect(() => {
    if (!runId || version === null) return;
    const onMessage = (e: MessageEvent) => {
      const fromPreview = e.source && e.source === frameRef.current?.contentWindow;
      const fromTest = e.source && e.source === testRef.current?.contentWindow;
      if (!fromPreview && !fromTest) return;
      const got = readFrameReport(e.data);
      // The visible preview reports the probe; the hidden frame the self-test.
      if (!got || (got.kind === 'probe' && !fromPreview) || (got.kind === 'selftest' && !fromTest))
        return;
      const key = `${runId}:${version}:${got.kind}`;
      if (sent.current.has(key)) return;
      sent.current.add(key);
      sendRunReport(runId, { version, kind: got.kind, report: got.report }).catch(() => {});
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [runId, version]);
  const selftest =
    awaiting?.selftest && frameSrc && version !== null ? (
      <iframe
        ref={testRef}
        key={`${frameSrc}#selftest`}
        src={`${frameSrc}#selftest`}
        title=""
        aria-hidden="true"
        tabIndex={-1}
        className="im-selftest"
        sandbox="allow-scripts allow-forms allow-modals"
        referrerPolicy="no-referrer"
      />
    ) : null;
  return { frameRef, selftest };
}
