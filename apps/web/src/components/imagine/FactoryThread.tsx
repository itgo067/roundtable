import { useTranslation } from 'react-i18next';
import {
  FINAL_RUN,
  lineages,
  progress,
  type FactoryView,
  type Lineage,
} from '../../lib/imagine-factory';
import { FactoryApprovalCard, FactoryBudgetCard, PauseToggle, roleLabel } from './FactoryCards';
import { problemsOf } from './FactoryGraph';
import { InlineCode } from './inline-code';
import { VERIFIER_ROLES, plainDetail } from './plain-detail';

/*
 * The factory told as a conversation, in bubbles (docs/imagine.md, «Fábrica:
 * la Mesa»): who is on the team, what a reviewer found and who is fixing it,
 * «Acción requerida» with its buttons, the outcome, and «En curso». The work
 * itself is the living graph on the board (FactoryGraph).
 */

const AGENT_LABEL: Record<string, string> = { 'claude-code': 'Claude Code', codex: 'Codex' };

function listOf(items: string[], lng: string): string {
  try {
    return new Intl.ListFormat(lng.startsWith('en') ? 'en' : 'es', {
      style: 'long',
      type: 'conjunction',
    }).format(items);
  } catch {
    return items.join(', ');
  }
}

/** A builder's own failing check, when its correction is not about a reviewer. */
function ownWhy(l: Lineage): string {
  const prev = l.attempts[l.attempts.length - 2];
  const bad = prev?.evidence.find((e) => !e.ok && e.kind !== 'review');
  return bad ? plainDetail(bad.detail) : '';
}

export function FactoryThread({ state, live }: { state: FactoryView; live: boolean }) {
  const { t, i18n } = useTranslation();
  const lng = i18n.language ?? 'es';
  const ls = lineages(state);
  const pending = state.approvals.filter((a) => a.status === 'pending');
  const agents = [
    ...new Set(
      Object.values(state.tasks)
        .map((x) => x.agent)
        .filter((a): a is string => !!a)
    ),
  ];
  // Reviewers whose latest word is «problems found», and who fixes them.
  const found = ls
    .map((l) => {
      const last = [...l.attempts].reverse().find((a) => a.status === 'failed');
      return last && l.current.status !== 'done' ? { l, problems: problemsOf(last) } : null;
    })
    .filter((x): x is { l: Lineage; problems: string[] } => !!x && x.problems.length > 0);
  const fixing = ls.filter(
    (l) =>
      l.attempts.length > 1 &&
      l.current.status !== 'done' &&
      !VERIFIER_ROLES.has(l.role) &&
      !found.some((f) => f.l === l)
  );
  const p = progress(state);
  const ended = FINAL_RUN.has(state.status);
  const stopped = !live && !ended && state.status !== 'awaiting_approval';
  const by = found.map((f) => roleLabel(t, f.l.role));

  return (
    <div className="fxt" aria-live={live ? 'polite' : undefined}>
      {state.team.length > 0 && (
        <p className="fxt__say">
          {t('app.factory.thread.team', {
            count: state.team.length,
            roles: listOf(
              state.team.map((m) => roleLabel(t, m.role)),
              lng
            ),
          })}
          {agents.length > 0 &&
            ` ${t('app.factory.thread.agents', {
              count: agents.length,
              names: listOf(
                agents.map((a) => AGENT_LABEL[a] ?? a),
                lng
              ),
            })}`}
        </p>
      )}

      {found.map(({ l, problems }) => (
        <div key={`found:${l.id}`} className="fxt__say">
          <p>
            {t('app.factory.thread.found', { role: roleLabel(t, l.role), count: problems.length })}
          </p>
          <ul>
            {problems.slice(0, 4).map((x, i) => (
              <li key={i}>
                <InlineCode text={x} />
              </li>
            ))}
          </ul>
        </div>
      ))}

      {fixing.length > 0 && (
        <p className="fxt__say">
          {by.length > 0
            ? t('app.factory.thread.fixingFound', {
                role: listOf(
                  fixing.map((l) => roleLabel(t, l.role)),
                  lng
                ),
                by: listOf(by, lng),
                count: fixing.length,
              })
            : fixing.map((l) => {
                const why = ownWhy(l);
                return (
                  <span key={l.id} className="fxt__line">
                    {why ? (
                      <>
                        {t('app.factory.thread.fixingWhy', { role: roleLabel(t, l.role) })}{' '}
                        <InlineCode text={why} />
                      </>
                    ) : (
                      t('app.factory.thread.fixing', { role: roleLabel(t, l.role) })
                    )}
                  </span>
                );
              })}
        </p>
      )}

      {pending.length > 0 && (
        <>
          <p className="fxt__pill" data-tone="needs">
            <i aria-hidden />
            {t('app.factory.thread.needsYou')}
          </p>
          {pending.map((a) => (
            <FactoryApprovalCard key={a.id} state={state} approval={a} />
          ))}
        </>
      )}

      {state.status === 'budget_exhausted' && <FactoryBudgetCard state={state} />}

      {state.status === 'done' && (
        <p className="fxt__say">{t('app.factory.thread.done', { count: p.total })}</p>
      )}
      {(state.status === 'failed' || state.status === 'cancelled' || stopped) && (
        <p className="fxt__say" data-tone="danger">
          {state.message || t(`app.factory.run.${stopped ? 'cancelled' : state.status}`)}
        </p>
      )}

      {live && (state.status === 'running' || state.status === 'paused') && p.total > 0 && (
        <p className="fxt__pill">
          {t(
            state.status === 'paused' ? 'app.factory.run.paused' : 'app.factory.thread.inProgress',
            {
              done: p.done,
              total: p.total,
            }
          )}
          <PauseToggle paused={state.status === 'paused'} />
        </p>
      )}
    </div>
  );
}

export default FactoryThread;
