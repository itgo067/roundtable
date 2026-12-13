import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { UseGoogleIntegration } from '../../hooks/useGoogleIntegration';
import { ConfirmActionModal } from '../ConfirmActionModal';
import { Icon } from '../ui/Icon';

/** Result of the OAuth round-trip, read from `?google=…&reason=…` on return. */
export interface GoogleOAuthNotice {
  type: 'connected' | 'error';
  reason?: string;
}

const KNOWN_REASONS = new Set([
  'access_denied',
  'scope_denied',
  'invalid_state',
  'no_refresh_token',
  'not_configured',
]);

/** Text for the notice shown after Google sends the user back. */
export function googleNoticeText(
  notice: GoogleOAuthNotice,
  t: (key: string) => string
): { text: string; tone: 'success' | 'danger' } {
  if (notice.type === 'connected') {
    return { text: t('settings.integrations.google.connectedNotice'), tone: 'success' };
  }
  const reason = notice.reason && KNOWN_REASONS.has(notice.reason) ? notice.reason : 'generic';
  return { text: t(`settings.integrations.google.errors.${reason}`), tone: 'danger' };
}

/** Whether the Google connector is part of this instance for this user. */
export function googleConnectorVisible(integration: UseGoogleIntegration): boolean {
  return Boolean(integration.status?.available || integration.status?.connected);
}

/**
 * First-party connector: Google Calendar (and Gmail read-only, only when the
 * instance enables it). OAuth, no keys. One row in the Connectors list.
 */
export function GoogleConnector({ integration }: { integration: UseGoogleIntegration }) {
  const { t } = useTranslation();
  const { status, loading, busy, error, connect, disconnect } = integration;
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  const connected = Boolean(status?.connected);
  const gmail = Boolean(status?.gmailAvailable);
  const name = gmail
    ? t('settings.connectors.google.nameWithGmail')
    : t('settings.connectors.google.name');

  const statusLine = loading
    ? { tone: undefined, text: t('settings.integrations.loading') }
    : status?.needsReconnect
      ? { tone: 'warn', text: t('settings.connectors.needsReconnect') }
      : connected
        ? {
            tone: 'ok',
            text: status?.email
              ? t('settings.integrations.google.connectedAs', { email: status.email })
              : t('settings.integrations.google.connected'),
          }
        : { tone: undefined, text: t('settings.integrations.google.notConnected') };

  return (
    <li className="connector" aria-labelledby="connector-google-title">
      <div className="connector__head">
        <span className="connector__mark" aria-hidden>
          <Icon name="calendar" size={18} />
        </span>
        <div className="row__main">
          <div className="connector__name">
            <h3 id="connector-google-title" className="row__title">
              {name}
            </h3>
            <span className="chip">{t('settings.connectors.builtIn')}</span>
          </div>
          <p className="row__meta">
            {gmail
              ? t('settings.integrations.google.descriptionWithGmail')
              : t('settings.integrations.google.description')}
          </p>
          <p className="status connector__status" data-tone={statusLine.tone} aria-live="polite">
            {statusLine.text}
          </p>
        </div>
        <div className="row__actions">
          {(!connected || status?.needsReconnect) && status?.available && (
            <button
              type="button"
              className="btn-primary btn-sm"
              disabled={busy || loading}
              onClick={() => void connect()}
            >
              {busy
                ? t('settings.integrations.google.redirecting')
                : connected
                  ? t('settings.integrations.google.reconnect')
                  : t('settings.integrations.google.connect')}
            </button>
          )}
          {connected && (
            <button
              type="button"
              className="btn-secondary btn-sm"
              disabled={busy}
              onClick={() => setConfirmDisconnect(true)}
            >
              {t('settings.integrations.google.disconnect')}
            </button>
          )}
        </div>
      </div>

      <ul className="connector__caps" aria-label={t('settings.integrations.google.permissions')}>
        <Capability
          label={t('settings.integrations.google.calendarCapability')}
          granted={connected ? Boolean(status?.calendar) : null}
        />
        {gmail && (
          <Capability
            label={t('settings.integrations.google.gmailCapability')}
            granted={connected ? Boolean(status?.gmail) : null}
          />
        )}
      </ul>

      {status?.needsReconnect && (
        <p className="field__hint connector__indent">
          {t('settings.integrations.google.reconnectHint')}
        </p>
      )}
      {error && (
        <p role="alert" className="field__error connector__indent">
          {t('settings.integrations.google.errors.generic')}
        </p>
      )}

      {confirmDisconnect && (
        <ConfirmActionModal
          title={t('settings.integrations.google.disconnectTitle')}
          message={t('settings.integrations.google.disconnectMessage')}
          confirmLabel={t('settings.integrations.google.disconnect')}
          cancelLabel={t('settings.memory.cancel')}
          destructive
          loading={busy}
          onCancel={() => setConfirmDisconnect(false)}
          onConfirm={() => {
            void disconnect().finally(() => setConfirmDisconnect(false));
          }}
        />
      )}
    </li>
  );
}

function Capability({ label, granted }: { label: string; granted: boolean | null }) {
  const { t } = useTranslation();
  return (
    <li className="connector__cap">
      <Icon name={granted ? 'check' : 'lock'} size={14} />
      <span>{label}</span>
      {granted !== null && (
        <span className="connector__cap-state">
          {granted
            ? t('settings.integrations.google.granted')
            : t('settings.integrations.google.notGranted')}
        </span>
      )}
    </li>
  );
}
