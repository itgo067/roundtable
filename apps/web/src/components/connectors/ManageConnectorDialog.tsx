import { useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useDialogA11y } from '../../hooks/useDialogA11y';
import type { McpServerView } from '../../hooks/useMcpServers';
import { McpConnector, type ToolChange } from './McpConnector';

/**
 * «Administrar» of a connected directory service: the same connector row as
 * any MCP server (switch, tools, per-tool «Preguntar siempre» / «Permitir
 * siempre», refresh), with «Reconectar» instead of editing a token.
 */
export function ManageConnectorDialog({
  server,
  busy,
  onClose,
  onRefresh,
  onReconnect,
  onDelete,
  onToggleServer,
  onToggleTool,
}: {
  server: McpServerView | null;
  busy: boolean;
  onClose: () => void;
  onRefresh: () => void;
  onReconnect: () => void;
  onDelete: () => void;
  onToggleServer: (enabled: boolean) => void;
  onToggleTool: (name: string, change: ToolChange) => void;
}) {
  const { t } = useTranslation();
  const dialogRef = useRef<HTMLDivElement>(null);
  useDialogA11y({ open: Boolean(server), dialogRef, onClose, canClose: true });
  if (!server) return null;
  return (
    <div className="dialog-scrim" onClick={onClose}>
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label={t('settings.connectors.manage.aria', { name: server.name })}
        tabIndex={-1}
        className="dialog dialog--md"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="dialog__head">
          <div className="min-w-0">
            <h2 className="dialog__title">{server.name}</h2>
            <p className="dialog__desc">{t('settings.connectors.manage.desc')}</p>
          </div>
        </div>
        <div className="dialog__body">
          <ul className="panel rows">
            <McpConnector
              server={server}
              busy={busy}
              defaultOpen
              onRefresh={onRefresh}
              onEdit={onReconnect}
              onDelete={onDelete}
              onToggleServer={onToggleServer}
              onToggleTool={onToggleTool}
            />
          </ul>
        </div>
        <div className="dialog__foot">
          <button type="button" className="btn-secondary" onClick={onClose}>
            {t('settings.connectors.manage.close')}
          </button>
        </div>
      </div>
    </div>
  );
}
