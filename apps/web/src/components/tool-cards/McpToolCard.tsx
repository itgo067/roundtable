import { useTranslation } from 'react-i18next';
import { humanizeToolName } from '../../lib/tool-labels';
import { GenericToolCard } from './GenericToolCard';
import { McpApproval, approvalOf } from './McpApproval';
import type { ToolCardProps } from './types';
import { FailureCard } from './Failure';
import { errorOf } from '../../lib/human-error';
import { Icon } from '../ui/Icon';
import { Capped } from '../ui/Capped';

/**
 * Splits `mcp__<server>__<tool>` into its parts. The server slug never
 * contains `__`, so everything after the second separator is the tool.
 */
export function parseMcpToolName(name: string): { server: string; tool: string } | null {
  const m = name.match(/^mcp__([a-z0-9_]+?)__(.+)$/);
  return m ? { server: m[1]!, tool: m[2]! } : null;
}

/**
 * Card for remote MCP tools: the generic input/result card, labelled with the
 * tool and the server display name (taken from the result once it arrives).
 */
export function McpToolCard({
  toolName,
  calls,
  part = 'all',
}: ToolCardProps & {
  /** The turn renders approvals in the conversation and results as a card. */
  part?: 'all' | 'approvals' | 'result';
}) {
  const { t } = useTranslation();
  const parsed = parseMcpToolName(toolName);
  const fromResult = calls
    .map((c) => (c.result as { server?: unknown; tool?: unknown } | undefined) ?? undefined)
    .find((r) => r && typeof r.server === 'string');
  const server = typeof fromResult?.server === 'string' ? fromResult.server : parsed?.server;
  const tool = typeof fromResult?.tool === 'string' ? fromResult.tool : parsed?.tool;
  // Human words only: «Update contact on CRM (MCP)», never the raw id.
  const label =
    server && tool
      ? t('chat.message.toolCard.mcpName', { server, tool: humanizeToolName(tool) })
      : humanizeToolName(toolName);
  const approvals = calls.flatMap((c) => {
    const a = approvalOf(c);
    // A finished call can no longer be answered (e.g. the stream was cut).
    if (a && !a.outcome && c.result !== undefined) a.outcome = 'expired';
    return a ? [a] : [];
  });
  // A call the user denied (or that expired waiting) is already explained by
  // its approval card: never repeat it as a failed result.
  const unanswered = new Set(
    approvals
      .filter((a) => a.outcome === 'denied' || a.outcome === 'expired')
      .map((a) => a.request.tool)
  );
  const failedCall = calls.find((c) => errorOf(c.result));
  const explained =
    approvals.length > 0 &&
    approvals.every((a) => a.outcome && a.outcome !== 'allowed') &&
    unanswered.size > 0;
  const result =
    failedCall && calls.every((c) => c.result !== undefined && errorOf(c.result)) ? (
      <FailureCard
        icon="plug"
        tag={t('app.card.connector', { server: server ?? '' })}
        title={tool}
        error={errorOf(failedCall.result)}
        attempts={calls.length}
      />
    ) : (
      <article className="res res--connector rt-resolve" aria-label={label}>
        <p className="tag">
          <Icon name="plug" size={14} />
          <span>{t('app.card.connector', { server: server ?? '' })}</span>
        </p>
        <Capped>
          <GenericToolCard toolName={toolName} label={label} calls={calls} />
        </Capped>
      </article>
    );
  return (
    <>
      {part !== 'result' &&
        approvals.map((a) => <McpApproval key={a.request.callId} approval={a} />)}
      {part !== 'approvals' && !explained && result}
    </>
  );
}
