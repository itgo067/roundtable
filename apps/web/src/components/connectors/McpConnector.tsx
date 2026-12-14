import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { McpServerView, McpToolView } from '../../hooks/useMcpServers';
import { getInitials } from '../../lib/initials';
import { Icon } from '../ui/Icon';
import { ConnectorLogo } from './ConnectorLogo';

export type ToolChange = { enabled?: boolean; autoApprove?: boolean };

/** A user's remote MCP server, shown as one connector with its tools. */
export function McpConnector({
  server,
  busy,
  onRefresh,
  onEdit,
  onDelete,
  onToggleServer,
  onToggleTool,
  defaultOpen = false,
}: {
  server: McpServerView;
  /** Show the tool list expanded (Administrar). */
  defaultOpen?: boolean;
  busy: boolean;
  onRefresh: () => void;
  onEdit: () => void;
  onDelete: () => void;
  onToggleServer: (enabled: boolean) => void;
  onToggleTool: (name: string, change: ToolChange) => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(defaultOpen);
  const oauth = server.auth.type === 'oauth';
  const panelId = useId();
  const titleId = useId();
  const offered = server.tools.filter((tool) => tool.offered).length;

  const status = server.lastError
    ? { tone: 'error', text: t('settings.connectors.status.error') }
    : !server.enabled
      ? { tone: undefined, text: t('settings.connectors.status.off') }
      : server.toolsFetchedAt
        ? { tone: 'ok', text: t('settings.connectors.status.on') }
        : { tone: 'warn', text: t('settings.mcp.notTested') };

  return (
    <li className="connector" aria-labelledby={titleId}>
      <div className="connector__head">
        {/* Directory connectors show their logo; custom servers keep their initials. */}
        <ConnectorLogo id={server.catalogId ?? ''} mark={getInitials(server.name)} size="sm" />
        <div className="row__main">
          <div className="connector__name">
            <h3 id={titleId} className="row__title">
              {server.name}
            </h3>
            <span className="chip">
              {oauth ? t('settings.connectors.oauthBadge') : t('settings.connectors.mcpBadge')}
            </span>
          </div>
          <p className="row__meta connector__url">{server.url}</p>
          <p className="connector__status-line">
            <span className="status" data-tone={status.tone}>
              {status.text}
            </span>
            <span className="row__meta">
              {server.toolsFetchedAt && server.enabled
                ? t('settings.mcp.toolsSummary', { offered, total: server.tools.length })
                : null}
            </span>
          </p>
        </div>
        <div className="row__actions">
          <button
            type="button"
            role="switch"
            aria-checked={server.enabled}
            aria-label={t('settings.mcp.serverEnabledAria', { name: server.name })}
            disabled={busy}
            onClick={() => onToggleServer(!server.enabled)}
            className="switch"
          />
        </div>
      </div>

      {server.lastError && (
        <p role="alert" className="field__error connector__indent">
          {t('settings.mcp.lastError', { error: server.lastError })}
        </p>
      )}

      <div className="connector__toolbar connector__indent">
        <button type="button" className="link-btn" onClick={onRefresh} disabled={busy}>
          <Icon name="refresh" size={14} />
          {busy ? t('settings.mcp.testing') : t('settings.mcp.refresh')}
        </button>
        {server.tools.length > 0 && (
          <button
            type="button"
            className="link-btn"
            aria-expanded={open}
            aria-controls={panelId}
            onClick={() => setOpen((o) => !o)}
          >
            <Icon name={open ? 'chevron-down' : 'chevron-right'} size={14} />
            {open ? t('settings.mcp.hideTools') : t('settings.mcp.showTools')}
          </button>
        )}
        <button
          type="button"
          className="link-btn"
          data-tone="quiet"
          onClick={onEdit}
          disabled={busy}
        >
          {oauth ? t('settings.connectors.reconnect') : t('settings.mcp.edit')}
        </button>
        <button
          type="button"
          className="link-btn"
          data-tone="danger"
          onClick={onDelete}
          disabled={busy}
        >
          {t('settings.mcp.remove')}
        </button>
      </div>

      {open && (
        <ul
          id={panelId}
          className="connector__tools"
          aria-label={t('settings.mcp.toolsAria', { name: server.name })}
        >
          {server.tools.map((tool) => (
            <ToolRow
              key={tool.name}
              tool={tool}
              disabled={busy}
              onToggle={(change) => onToggleTool(tool.name, change)}
            />
          ))}
        </ul>
      )}
    </li>
  );
}

function ToolRow({
  tool,
  disabled,
  onToggle,
}: {
  tool: McpToolView;
  disabled: boolean;
  onToggle: (change: ToolChange) => void;
}) {
  const { t } = useTranslation();
  const displayName = tool.title || tool.name;
  const approvalId = useId();
  return (
    <li className="tool-row">
      <div className="row__main">
        <div className="connector__name">
          <span className="tool-row__name">{displayName}</span>
          {tool.readOnly ? (
            <span className="chip">{t('settings.mcp.tool.readOnly')}</span>
          ) : (
            <span className="chip" data-tone="warn">
              {t('settings.mcp.tool.canModify')}
            </span>
          )}
          {tool.destructive && (
            <span className="chip" data-tone="danger">
              {t('settings.mcp.tool.destructive')}
            </span>
          )}
        </div>
        {tool.description && <p className="row__meta line-clamp-2">{tool.description}</p>}
        <p className="row__meta">
          {tool.offered
            ? tool.needsApproval
              ? t('settings.mcp.tool.needsApproval')
              : t('settings.mcp.tool.offered')
            : t('settings.mcp.tool.off')}
        </p>
      </div>
      <div className="tool-row__controls">
        {!tool.readOnly && (
          <div
            role="radiogroup"
            aria-label={t('settings.connectors.approvalAria', { name: displayName })}
            className="segmented"
            id={approvalId}
          >
            {(
              [
                { value: false, label: t('settings.mcp.tool.askEveryTime') },
                { value: true, label: t('settings.mcp.tool.alwaysAllow') },
              ] as const
            ).map((opt) => (
              <button
                key={String(opt.value)}
                type="button"
                role="radio"
                aria-checked={tool.autoApproved === opt.value}
                disabled={disabled || !tool.enabled}
                onClick={() => {
                  if (tool.autoApproved !== opt.value) onToggle({ autoApprove: opt.value });
                }}
                className="segmented__option"
              >
                {opt.label}
              </button>
            ))}
          </div>
        )}
        <label className="tool-row__toggle">
          <span>{t('settings.mcp.tool.enabled')}</span>
          <button
            type="button"
            role="switch"
            aria-checked={tool.enabled}
            aria-label={t('settings.mcp.tool.enabledAria', { name: displayName })}
            disabled={disabled}
            onClick={() => onToggle({ enabled: !tool.enabled })}
            className="switch"
          />
        </label>
      </div>
    </li>
  );
}
