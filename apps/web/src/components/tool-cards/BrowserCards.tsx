import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiPost } from '../../lib/api-client';
import { useTurnRunning } from '../../lib/turn-running';
import type { ToolCallRecord } from '../../types/chat';
import { Icon } from '../ui/Icon';
import { AlertIcon, CheckIcon, RunningMark } from './icons';
import type { ToolCardProps } from './types';

/*
 * The browser agent in the Mesa (design system ProximaFase, «Agente con
 * navegador»; docs/browser-agent.md). Every `browse` call of an exchange is
 * ONE run, so the calls are read together:
 *
 * - «Navegador» (2 columns while it works): the site live in a browser frame
 *   (the latest throttled screenshot), the address, what it is doing and
 *   «Paso 4 de 7 · en la computadora en la nube». When it ends it collapses to
 *   one column: the last capture as a thumbnail and «Listo en N pasos».
 * - The approval card (1 column): login, a form, a payment or personal data
 *   always ask, saying what and how much. Same endpoint as connectors.
 * - The result (1 column, 2 with a table): a normal result card.
 */

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

export type BrowserKind = 'login' | 'payment' | 'submit' | 'personal_data';

export interface BrowserApproval {
  callId: string;
  conversationId: string | null;
  kind: BrowserKind;
  what: string;
  cost: string;
  host: string;
  element: string;
  argsSummary: string;
  outcome?: 'allowed' | 'denied' | 'expired';
}

export interface BrowserResult {
  title: string;
  summary: string;
  table: { columns: string[]; rows: string[][] } | null;
}

export interface BrowserView {
  /** `working` while the turn runs; `needs` when an action waits for the user. */
  phase: 'working' | 'needs' | 'done' | 'failed' | 'closed';
  step: number | null;
  total: number | null;
  label: string;
  url: string;
  host: string;
  title: string;
  /** Latest capture (base64 JPEG), live or final. */
  shot: string | null;
  actions: number;
  durationMs: number | null;
  approvals: BrowserApproval[];
  result: BrowserResult | null;
  /** The human reason of a failure (from the last result). */
  error: string;
  errorStatus: string;
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}

const KINDS: readonly BrowserKind[] = ['login', 'payment', 'submit', 'personal_data'];

/** Reads the whole run from its calls (args, results and live events). */
export function browserViewOf(calls: readonly ToolCallRecord[], running: boolean): BrowserView {
  const view: BrowserView = {
    phase: running ? 'working' : 'closed',
    step: null,
    total: null,
    label: '',
    url: '',
    host: '',
    title: '',
    shot: null,
    actions: 0,
    durationMs: null,
    approvals: [],
    result: null,
    error: '',
    errorStatus: '',
  };
  let pending = false;
  for (const call of calls) {
    const args = isObj(call.args) ? call.args : {};
    if (str(args.intent) && str(args.action) !== 'finish') view.label = str(args.intent);
    if (Array.isArray(args.plan) && args.plan.length) view.total = args.plan.length;
    if (typeof args.step === 'number') view.step = args.step;
    for (const ev of call.events ?? []) {
      const d = isObj(ev.data) ? ev.data : {};
      if (ev.name === 'browser.step' || ev.name === 'browser.frame') {
        if (typeof d.step === 'number') view.step = d.step;
        if (typeof d.total === 'number') view.total = d.total;
        if (str(d.label)) view.label = str(d.label);
        if (str(d.url)) view.url = str(d.url);
        if (str(d.host)) view.host = str(d.host);
        if (str(d.title)) view.title = str(d.title);
        if (str(d.shot)) view.shot = str(d.shot);
      } else if (ev.name === 'approval.request' && isObj(d.browser)) {
        const b = d.browser;
        const kind = KINDS.includes(b.kind as BrowserKind) ? (b.kind as BrowserKind) : 'submit';
        view.approvals.push({
          callId: str(d.callId),
          conversationId: str(d.conversationId) || null,
          kind,
          what: str(b.what),
          cost: str(b.cost),
          host: str(b.host),
          element: str(b.element),
          argsSummary: str(d.argsSummary),
        });
        pending = true;
      } else if (ev.name === 'approval.resolved') {
        const a = view.approvals.find((x) => x.callId === d.callId);
        if (a && (d.outcome === 'allowed' || d.outcome === 'denied' || d.outcome === 'expired'))
          a.outcome = d.outcome;
        pending = view.approvals.some((x) => !x.outcome);
      }
    }
    const r = isObj(call.result) ? call.result : null;
    if (!r) continue;
    const status = str(r.status);
    if (str(r.url)) {
      view.url = str(r.url);
      view.host = hostOf(view.url) || view.host;
    }
    if (str(r.title)) view.title = str(r.title);
    if (typeof r.actions === 'number') view.actions = r.actions;
    if (status === 'done') {
      view.phase = 'done';
      if (typeof r.steps === 'number') view.actions = r.steps;
      if (typeof r.durationMs === 'number') view.durationMs = r.durationMs;
      if (str(r.screenshot)) view.shot = str(r.screenshot);
      if (str(r.host)) view.host = str(r.host);
      const table = isObj(r.table) ? r.table : null;
      view.result = {
        title: str(r.title),
        summary: str(r.summary),
        table:
          table && Array.isArray(table.columns) && Array.isArray(table.rows)
            ? {
                columns: table.columns.map(String),
                rows: table.rows.filter(Array.isArray).map((row) => row.map(String)),
              }
            : null,
      };
      view.error = '';
      view.errorStatus = '';
    } else if (status && status !== 'ok') {
      view.error = str(r.error) || str(r.message);
      view.errorStatus = status;
    } else {
      view.error = '';
      view.errorStatus = '';
    }
  }
  if (view.phase !== 'done') {
    if (pending && calls.some((c) => c.result === undefined)) view.phase = 'needs';
    else if (!running && view.errorStatus && view.errorStatus !== 'denied') view.phase = 'failed';
  }
  return view;
}

/** Human failure line for the card (never the raw text meant for the model). */
function failureKey(status: string): string {
  switch (status) {
    case 'blocked':
      return 'app.browser.fail.blocked';
    case 'needs_user':
      return 'app.browser.fail.needsUser';
    case 'limit':
      return 'app.browser.fail.limit';
    case 'ceiling':
      return 'app.browser.fail.ceiling';
    case 'busy':
    case 'rate_limited':
      return 'app.browser.fail.busy';
    default:
      return 'app.browser.fail.generic';
  }
}

function Frame({ view, compact }: { view: BrowserView; compact?: boolean }) {
  const { t } = useTranslation();
  return (
    <div className="im-browser nav-frame" data-compact={compact || undefined}>
      <div className="im-browser__bar" aria-hidden>
        <i />
        <i />
        <i />
        <span>{view.url ? view.url.replace(/^https?:\/\//, '') : t('app.browser.blank')}</span>
      </div>
      <div className="nav-frame__view">
        {view.shot ? (
          <img
            src={`data:image/jpeg;base64,${view.shot}`}
            alt={t('app.browser.shotAlt', { site: view.host || view.url })}
          />
        ) : (
          <div className="im-browser__empty">
            <span className="meta">{t('app.browser.opening')}</span>
          </div>
        )}
      </div>
    </div>
  );
}

function minutesLabel(ms: number | null, t: (k: string, o?: Record<string, unknown>) => string) {
  if (ms === null) return '';
  const s = Math.max(1, Math.round(ms / 1000));
  return s < 60
    ? t('app.browser.seconds', { s })
    : t('app.browser.minutes', { m: Math.round(s / 60) });
}

/** «Navegador»: the live site, the step, or the collapsed end. */
export function BrowserCard({ calls }: ToolCardProps) {
  const { t } = useTranslation();
  const running = useTurnRunning();
  const view = browserViewOf(calls, running);
  const stepLine =
    view.step !== null && view.total
      ? t('app.browser.step', { n: Math.min(view.step, view.total), total: view.total })
      : null;

  if (view.phase === 'done' || view.phase === 'closed') {
    const steps = view.actions;
    return (
      <article className="res res--browser nav nav--done rt-resolve" data-state="done">
        <p className="tag">
          <Icon name="globe" size={14} />
          <span>{t('app.browser.tag')}</span>
        </p>
        {view.shot && <Frame view={view} compact />}
        <p className="res__title">
          {view.phase === 'done'
            ? t('app.browser.doneTitle', { count: steps })
            : t('app.browser.closedTitle', { count: steps })}
        </p>
        <p className="meta">
          {[view.host, minutesLabel(view.durationMs, t), t('app.browser.sessionClosed')]
            .filter(Boolean)
            .join(' · ')}
        </p>
      </article>
    );
  }

  if (view.phase === 'failed') {
    return (
      <article className="res res--failed nav rt-resolve" data-state="failed" role="group">
        <p className="tag">
          <Icon name="alert" size={14} />
          <span>{t('app.browser.tag')}</span>
        </p>
        <p className="res__title">{t(failureKey(view.errorStatus), { site: view.host })}</p>
        {view.host && <p className="meta">{view.host}</p>}
        {view.shot && (
          <details className="res__detail">
            <summary>{t('app.browser.lastShot')}</summary>
            <Frame view={view} compact />
          </details>
        )}
      </article>
    );
  }

  const needs = view.phase === 'needs';
  return (
    <article
      className="res res--browser nav rt-resolve"
      data-state={needs ? 'needs' : 'running'}
      aria-busy={!needs || undefined}
      aria-label={t('app.browser.label', { site: view.host })}
    >
      <p className="tag">
        {needs ? (
          <Icon name="lock" size={14} />
        ) : (
          <span className="rt-spinner res__spin" aria-hidden />
        )}
        <span>{t('app.browser.tag')}</span>
        <span className="im-live nav__live" data-live={!needs || undefined}>
          {!needs && <i aria-hidden />}
          {needs ? t('app.browser.needs') : t('app.browser.live')}
        </span>
      </p>
      <Frame view={view} />
      <p className="res__title">{view.label || t('app.browser.working')}</p>
      <p className="meta">
        {stepLine ? `${stepLine} · ${t('app.browser.where')}` : t('app.browser.whereLong')}
      </p>
      {/* No step or minute cap: the user stops it whenever they want. */}
      {!needs && <p className="meta nav__stop">{t('app.browser.stopHint')}</p>}
    </article>
  );
}

const TITLE_KEY: Record<BrowserKind, string> = {
  payment: 'app.browser.approval.payment',
  login: 'app.browser.approval.login',
  submit: 'app.browser.approval.submit',
  personal_data: 'app.browser.approval.personal_data',
};

/** The approval card of the run's latest sensitive action (pending or decided). */
export function BrowserApprovalCard({ approval }: { approval: BrowserApproval }) {
  const { t } = useTranslation();
  const [sent, setSent] = useState(false);
  const [failed, setFailed] = useState(false);
  const titleId = useId();
  const decide = async (approved: boolean) => {
    setSent(true);
    setFailed(false);
    try {
      await apiPost(`/mcp/approvals/${encodeURIComponent(approval.callId)}`, {
        approved,
        conversationId: approval.conversationId,
      });
    } catch {
      setSent(false);
      setFailed(true);
    }
  };
  const { outcome } = approval;
  const pay = approval.kind === 'payment';
  return (
    <div role="group" aria-labelledby={titleId} className="ok rt-resolve" data-outcome={outcome}>
      <p id={titleId} className="ok__title">
        <Icon name="lock" size={16} />
        <span>{t(TITLE_KEY[approval.kind])}</span>
      </p>
      <p className="meta">{t('app.browser.approval.where', { site: approval.host })}</p>
      <p className="ok__wants">
        {approval.what}
        {approval.cost && !approval.what.includes(approval.cost)
          ? ` · ${t('app.browser.approval.cost', { cost: approval.cost })}`
          : ''}
      </p>
      {approval.argsSummary && (
        <pre
          tabIndex={0}
          aria-label={t('chat.message.toolCard.approval.arguments')}
          className="ok__call"
          style={{ overflow: 'auto' }}
        >
          <code>
            browse({'{'} {approval.argsSummary} {'}'})
          </code>
        </pre>
      )}
      {pay && (
        <span className="ok__warn">
          <AlertIcon />
          {t('app.browser.approval.payWarn')}
        </span>
      )}
      {outcome ? (
        <span className="ok__outcome" data-outcome={outcome} role="status">
          {outcome === 'allowed' ? <CheckIcon /> : <AlertIcon />}
          {t(`chat.message.toolCard.approval.${outcome}`)}
        </span>
      ) : sent ? (
        <span className="ok__outcome" role="status">
          <RunningMark />
          {t('chat.message.toolCard.approval.sending')}
        </span>
      ) : (
        <div className="ok__actions">
          {failed && (
            <span role="alert" className="ok__error">
              <AlertIcon />
              {t('chat.message.toolCard.approval.error')}
            </span>
          )}
          <button type="button" className="btn-secondary btn-sm" onClick={() => void decide(false)}>
            {t('chat.message.toolCard.approval.deny')}
          </button>
          <button type="button" className="btn-primary btn-sm" onClick={() => void decide(true)}>
            {pay && approval.cost
              ? t('app.browser.approval.pay', { cost: approval.cost })
              : t('chat.message.toolCard.approval.allow')}
          </button>
        </div>
      )}
      {!outcome && <p className="meta">{t('app.browser.approval.note')}</p>}
    </div>
  );
}

/** The run's result: a normal result card (summary, table). */
export function BrowserResultCard({ result, host }: { result: BrowserResult; host: string }) {
  const { t } = useTranslation();
  return (
    <article className="res res--browser-result rt-resolve" data-state="done">
      <p className="tag">
        <Icon name="check" size={14} />
        <span>{t('app.browser.resultTag')}</span>
      </p>
      {result.title && <p className="res__title">{result.title}</p>}
      {result.summary && <p className="nav-result__summary">{result.summary}</p>}
      {result.table && result.table.rows.length > 0 && (
        <div className="tbl-wrap">
          <table className="tbl tnum">
            <thead>
              <tr>
                {result.table.columns.map((c, i) => (
                  <th key={i}>{c}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {result.table.rows.map((row, i) => (
                <tr key={i}>
                  {row.map((c, j) => (
                    <td key={j}>{c}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {host && <p className="meta">{t('app.browser.resultFrom', { site: host })}</p>}
    </article>
  );
}

/** What the board shows for a run (turn-parts.tsx places them). */
export function browserBlocksOf(calls: readonly ToolCallRecord[], running: boolean) {
  const view = browserViewOf(calls, running);
  const approval =
    view.approvals.find((a) => !a.outcome) ?? view.approvals[view.approvals.length - 1] ?? null;
  return {
    view,
    /** Two columns while it works; one once it collapsed. */
    wide: view.phase === 'working' || view.phase === 'needs',
    approval,
    result: view.result,
  };
}
