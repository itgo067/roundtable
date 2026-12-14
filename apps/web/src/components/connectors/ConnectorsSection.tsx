import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { UseGoogleIntegration } from '../../hooks/useGoogleIntegration';
import { useMcpServers, type McpServerInput, type McpServerView } from '../../hooks/useMcpServers';
import { useConnectorDirectory } from '../../hooks/useConnectorDirectory';
import { AddByUrlForm, ConnectorDirectory } from './ConnectorDirectory';
import { ManageConnectorDialog } from './ManageConnectorDialog';
import { ConfirmActionModal } from '../ConfirmActionModal';
import { Icon } from '../ui/Icon';
import { SectionHead } from '../settings/SectionHead';
import { CustomConnectorForm } from './CustomConnectorForm';
import {
  GoogleConnector,
  googleConnectorVisible,
  googleNoticeText,
  type GoogleOAuthNotice,
} from './GoogleConnector';
import { McpConnector } from './McpConnector';

/**
 * Settings > Conectores: one place for everything the agent can use on your
 * behalf. The directory of services that connect with OAuth in a popup (no
 * keys; DS ProximaFase · 2), «Administrar» for the connected ones, your other
 * connectors (Google Calendar, servers added by URL or with a token), each
 * with its tools and per-tool approval, «Agregar por URL» for any OAuth MCP
 * server and «Conector personalizado» for servers that use a token.
 */
export function ConnectorsSection({
  headingId,
  google,
  notice,
  onDismissNotice,
}: {
  headingId: string;
  google: UseGoogleIntegration;
  notice: GoogleOAuthNotice | null;
  onDismissNotice: () => void;
}) {
  const { t } = useTranslation();
  const mcp = useMcpServers();
  const directory = useConnectorDirectory(mcp.refetch);
  const [formMode, setFormMode] = useState<'closed' | 'new' | string>('closed');
  const [byUrlOpen, setByUrlOpen] = useState(false);
  const [managingId, setManagingId] = useState<string | null>(null);
  const managing = managingId ? (mcp.servers.find((s) => s.id === managingId) ?? null) : null;
  // Directory servers show on their card; one whose entry left the directory
  // (e.g. dropped from the MCP Registry) joins the other connectors.
  const unlisted = new Set(directory.unlisted ?? []);
  const ownServers = mcp.servers.filter((s) => !s.catalogId || unlisted.has(s.catalogId));
  const reconnect = (server: McpServerView) =>
    void directory.connect({ serverId: server.id }, server.id);
  const [pendingDelete, setPendingDelete] = useState<McpServerView | null>(null);
  const editing =
    formMode !== 'closed' && formMode !== 'new'
      ? (mcp.servers.find((s) => s.id === formMode) ?? null)
      : null;
  const showGoogle = googleConnectorVisible(google);
  const noticeView = notice ? googleNoticeText(notice, t) : null;

  const save = async (input: McpServerInput) => {
    if (editing) {
      const updated = await mcp.updateServer(editing.id, input);
      setFormMode('closed');
      if (!updated.toolsFetchedAt) await mcp.refreshTools(updated.id).catch(() => undefined);
    } else {
      const created = await mcp.createServer(input);
      setFormMode('closed');
      await mcp.refreshTools(created.id).catch(() => undefined);
    }
  };

  const form =
    formMode !== 'closed' ? (
      <CustomConnectorForm
        key={formMode}
        editing={editing}
        allowPrivateNetworks={mcp.allowPrivateNetworks}
        busy={mcp.busyId === (editing?.id ?? 'new')}
        onTest={(input) => mcp.testConfig(input, editing?.id)}
        onSave={save}
        onCancel={() => setFormMode('closed')}
      />
    ) : null;

  return (
    <section aria-labelledby={headingId} className="connectors">
      <SectionHead
        id={headingId}
        title={t('settings.tabs.connectors')}
        description={t('settings.connectors.desc')}
      />

      {directory.notice && (
        <div role="status" className="notice connectors__notice" data-tone={directory.notice.tone}>
          <span>{directory.notice.text}</span>
          <button
            type="button"
            className="notice__close"
            onClick={directory.dismissNotice}
            aria-label={t('settings.dismissNotice')}
          >
            <Icon name="x" size={16} />
          </button>
        </div>
      )}
      {directory.error && (
        <div role="alert" className="notice connectors__notice" data-tone="danger">
          <span>{directory.error}</span>
          <button type="button" className="link-btn" onClick={() => void directory.refetch()}>
            {t('settings.mcp.retry')}
          </button>
        </div>
      )}

      <ConnectorDirectory directory={directory} onManage={setManagingId} />

      {noticeView && (
        <div role="status" className="notice connectors__notice" data-tone={noticeView.tone}>
          <span>{noticeView.text}</span>
          <button
            type="button"
            className="notice__close"
            onClick={onDismissNotice}
            aria-label={t('settings.dismissNotice')}
          >
            <Icon name="x" size={16} />
          </button>
        </div>
      )}

      {mcp.error && (
        <div role="alert" className="notice connectors__notice" data-tone="danger">
          <span>{mcp.error}</span>
          <button type="button" className="link-btn" onClick={mcp.refetch}>
            {t('settings.mcp.retry')}
          </button>
        </div>
      )}

      {(showGoogle || ownServers.length > 0 || mcp.loading) && (
        <div className="section">
          <SectionHead
            level={3}
            title={t('settings.connectors.yours.title')}
            description={t('settings.connectors.yours.desc')}
          />
          <ul
            className="panel rows connectors__list"
            aria-label={t('settings.connectors.yours.title')}
          >
            {showGoogle && <GoogleConnector integration={google} />}
            {ownServers.map((server) =>
              formMode === server.id ? (
                <li key={server.id} className="connector connector--editing">
                  {form}
                </li>
              ) : (
                <McpConnector
                  key={server.id}
                  server={server}
                  busy={mcp.busyId === server.id}
                  onRefresh={() => void mcp.refreshTools(server.id).catch(() => undefined)}
                  onEdit={() =>
                    server.auth.type === 'oauth' ? reconnect(server) : setFormMode(server.id)
                  }
                  onDelete={() => setPendingDelete(server)}
                  onToggleServer={(enabled) =>
                    void mcp.updateServer(server.id, { enabled }).catch(() => undefined)
                  }
                  onToggleTool={(name, change) =>
                    void mcp.setTool(server.id, name, change).catch(() => undefined)
                  }
                />
              )
            )}
            {mcp.loading && (
              <li className="connector" role="status" aria-live="polite">
                <span className="row__meta">{t('settings.mcp.loading')}</span>
              </li>
            )}
          </ul>
        </div>
      )}

      {/* One place for anything outside the directory: by its address (it
          authorizes in a window) or with a token. Two sections that said
          almost the same thing used to sit here. */}
      <div className="section connectors__custom">
        <SectionHead
          level={3}
          title={t('settings.connectors.other.title')}
          description={t('settings.connectors.other.desc')}
          actions={
            byUrlOpen || formMode === 'new' ? null : (
              <div className="connectors__add">
                <button type="button" className="btn-secondary" onClick={() => setByUrlOpen(true)}>
                  <Icon name="plus" size={16} />
                  {t('settings.connectors.byUrl.add')}
                </button>
                <button type="button" className="btn-ghost" onClick={() => setFormMode('new')}>
                  {t('settings.connectors.custom.add')}
                </button>
              </div>
            )
          }
        />
        {byUrlOpen && <AddByUrlForm directory={directory} onCancel={() => setByUrlOpen(false)} />}
        {formMode === 'new' && form}
      </div>

      <p className="field__hint connectors__foot">
        {t('settings.mcp.securityNote')} {showGoogle && t('settings.integrations.google.privacy')}
      </p>

      <ManageConnectorDialog
        server={managing}
        busy={managing ? mcp.busyId === managing.id : false}
        onClose={() => {
          setManagingId(null);
          void directory.refetch();
        }}
        onRefresh={() => managing && void mcp.refreshTools(managing.id).catch(() => undefined)}
        onReconnect={() => managing && reconnect(managing)}
        onDelete={() => {
          if (!managing) return;
          setPendingDelete(managing);
          setManagingId(null);
        }}
        onToggleServer={(enabled) =>
          managing && void mcp.updateServer(managing.id, { enabled }).catch(() => undefined)
        }
        onToggleTool={(name, change) =>
          managing && void mcp.setTool(managing.id, name, change).catch(() => undefined)
        }
      />

      {pendingDelete && (
        <ConfirmActionModal
          title={t('settings.mcp.removeTitle')}
          message={t('settings.mcp.removeMessage', { name: pendingDelete.name })}
          confirmLabel={t('settings.mcp.remove')}
          cancelLabel={t('settings.mcp.cancel')}
          destructive
          loading={mcp.busyId === pendingDelete.id}
          onCancel={() => setPendingDelete(null)}
          onConfirm={() => {
            const id = pendingDelete.id;
            void mcp
              .deleteServer(id)
              .then(() => {
                setPendingDelete(null);
                void directory.refetch();
              })
              .catch(() => setPendingDelete(null));
          }}
        />
      )}
    </section>
  );
}
