import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { humanizeToolName } from '../../lib/tool-labels';
import { apiPost } from '../../lib/api-client';
import type { ToolCallRecord } from '../../types/chat';
import { AlertIcon, CheckIcon, RunningMark } from './icons';
import { Icon } from '../ui/Icon';

interface ApprovalRequest {
  callId: string;
  conversationId: string | null;
  server: string;
  tool: string;
  destructive: boolean;
  argsSummary: string;
}

type Outcome = 'allowed' | 'denied' | 'expired';

interface ApprovalState {
  request: ApprovalRequest;
  outcome?: Outcome;
}

/** Reads the approval request (and its resolution) from a call's tool events. */
export function approvalOf(call: ToolCallRecord): ApprovalState | null {
  let state: ApprovalState | null = null;
  for (const ev of call.events ?? []) {
    const data = (ev.data ?? {}) as Record<string, unknown>;
    if (ev.name === 'approval.request' && typeof data.callId === 'string') {
      state = {
        request: {
          callId: data.callId,
          conversationId: typeof data.conversationId === 'string' ? data.conversationId : null,
          server: typeof data.server === 'string' ? data.server : '',
          tool: typeof data.tool === 'string' ? data.tool : '',
          destructive: data.destructive === true,
          argsSummary: typeof data.argsSummary === 'string' ? data.argsSummary : '',
        },
      };
    } else if (
      ev.name === 'approval.resolved' &&
      state &&
      data.callId === state.request.callId &&
      (data.outcome === 'allowed' || data.outcome === 'denied' || data.outcome === 'expired')
    ) {
      state.outcome = data.outcome;
    }
  }
  return state;
}

/**
 * Allow / Deny prompt for an MCP tool call that needs the user's approval.
 * The decision goes to `POST /mcp/approvals/:callId`; the turn continues on the
 * server, and the final state arrives as an `approval.resolved` event.
 */
export function McpApproval({ approval }: { approval: ApprovalState }) {
  const { t } = useTranslation();
  const [sent, setSent] = useState(false);
  const [failed, setFailed] = useState(false);
  const { request, outcome } = approval;

  const decide = async (approved: boolean) => {
    setSent(true);
    setFailed(false);
    try {
      await apiPost(`/mcp/approvals/${encodeURIComponent(request.callId)}`, {
        approved,
        conversationId: request.conversationId,
      });
    } catch {
      setSent(false);
      setFailed(true);
    }
  };

  const titleId = useId();
  // People read «Notion» and «Create page», never a slug or snake_case id.
  // A display name («GitHub») stays as is; a slug («notion») reads «Notion».
  const serverName = /[A-Z]/.test(request.server)
    ? request.server
    : humanizeToolName(request.server);

  return (
    <div role="group" aria-labelledby={titleId} className="ok rt-resolve" data-outcome={outcome}>
      <p id={titleId} className="ok__title">
        <Icon name="lock" size={16} />
        <span>{t('chat.message.toolCard.approval.title')}</span>
      </p>
      <p className="meta">
        {t('chat.message.toolCard.approval.server', { server: serverName })}
      </p>
      <p className="ok__wants">
        {t('chat.message.toolCard.approval.wants', {
          tool: humanizeToolName(request.tool),
          server: serverName,
        })}
      </p>
      {request.destructive && (
        <span className="ok__warn">
          <AlertIcon />
          {t('chat.message.toolCard.approval.destructive')}
        </span>
      )}
      {request.argsSummary && (
        /* Full arguments, never truncated: scrollable, focusable for keyboard users. */
        <pre
          tabIndex={0}
          aria-label={t('chat.message.toolCard.approval.arguments')}
          className="ok__call"
          style={{ overflow: 'auto' }}
        >
          <code>{request.argsSummary}</code>
        </pre>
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
            {t('chat.message.toolCard.approval.allow')}
          </button>
        </div>
      )}
      {!outcome && <p className="meta">{t('chat.message.toolCard.approval.note')}</p>}
    </div>
  );
}
