import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type {
  McpAuthType,
  McpServerInput,
  McpServerView,
  McpTestResult,
  McpTransport,
} from '../../hooks/useMcpServers';

interface FormState {
  name: string;
  url: string;
  transport: McpTransport;
  authType: McpAuthType;
  headerName: string;
  secret: string;
}

const EMPTY_FORM: FormState = {
  name: '',
  url: '',
  transport: 'auto',
  authType: 'none',
  headerName: '',
  secret: '',
};

function toInput(form: FormState): McpServerInput {
  const secret = form.secret.trim() || undefined;
  const auth: McpServerInput['auth'] =
    form.authType === 'none'
      ? { type: 'none' }
      : form.authType === 'bearer'
        ? { type: 'bearer', ...(secret ? { secret } : {}) }
        : { type: 'header', headerName: form.headerName.trim(), ...(secret ? { secret } : {}) };
  return { name: form.name.trim(), url: form.url.trim(), transport: form.transport, auth };
}

/**
 * «Conector personalizado»: a remote MCP server by URL, with an optional
 * token. Also edits an existing one (the stored secret is kept when the
 * field stays empty).
 */
export function CustomConnectorForm({
  editing,
  allowPrivateNetworks,
  busy,
  onTest,
  onSave,
  onCancel,
}: {
  editing: McpServerView | null;
  allowPrivateNetworks: boolean;
  busy: boolean;
  onTest: (input: McpServerInput) => Promise<McpTestResult>;
  onSave: (input: McpServerInput) => Promise<void>;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const ids = useId();
  const firstField = useRef<HTMLInputElement>(null);
  const [form, setForm] = useState<FormState>(() =>
    editing
      ? {
          name: editing.name,
          url: editing.url,
          transport: editing.transport,
          authType: editing.auth.type,
          headerName: editing.auth.headerName ?? '',
          secret: '',
        }
      : EMPTY_FORM
  );
  const [test, setTest] = useState<McpTestResult | null>(null);
  const [testing, setTesting] = useState(false);
  const set = (patch: Partial<FormState>) => {
    setForm((f) => ({ ...f, ...patch }));
    setTest(null);
  };

  useEffect(() => {
    firstField.current?.focus();
  }, []);

  const hasStoredSecret = Boolean(editing?.auth.masked) && form.authType === editing?.auth.type;
  const needsSecret = form.authType !== 'none' && !hasStoredSecret;
  const valid =
    form.name.trim() !== '' &&
    form.url.trim() !== '' &&
    (form.authType !== 'header' || form.headerName.trim() !== '') &&
    (!needsSecret || form.secret.trim() !== '');
  const title = editing ? t('settings.mcp.form.editTitle') : t('settings.mcp.form.addTitle');

  return (
    <form
      className="panel panel--pad custom-connector"
      data-tone="accent"
      aria-label={title}
      onSubmit={(e) => {
        e.preventDefault();
        if (valid && !busy) void onSave(toInput(form)).catch(() => undefined);
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && !busy) {
          e.stopPropagation();
          onCancel();
        }
      }}
    >
      <h4 className="section__title">{title}</h4>
      <div className="custom-connector__grid">
        <div className="field">
          <label htmlFor={`${ids}-name`} className="field__label">
            {t('settings.mcp.form.name')}
          </label>
          <input
            ref={firstField}
            id={`${ids}-name`}
            value={form.name}
            maxLength={60}
            required
            onChange={(e) => set({ name: e.target.value })}
            placeholder={t('settings.mcp.form.namePlaceholder')}
            className="input"
          />
        </div>
        <div className="field custom-connector__wide">
          <label htmlFor={`${ids}-url`} className="field__label">
            {t('settings.mcp.form.url')}
          </label>
          <input
            id={`${ids}-url`}
            type="url"
            inputMode="url"
            value={form.url}
            maxLength={2048}
            required
            onChange={(e) => set({ url: e.target.value })}
            placeholder="https://mcp.example.com/mcp"
            aria-describedby={`${ids}-url-hint`}
            className="input"
          />
          <p id={`${ids}-url-hint`} className="field__hint">
            {allowPrivateNetworks
              ? t('settings.mcp.form.urlHintPrivate')
              : t('settings.mcp.form.urlHint')}
          </p>
        </div>
        <div className="field">
          <label htmlFor={`${ids}-auth`} className="field__label">
            {t('settings.mcp.form.auth')}
          </label>
          <select
            id={`${ids}-auth`}
            value={form.authType}
            onChange={(e) => set({ authType: e.target.value as McpAuthType })}
            className="select"
          >
            <option value="none">{t('settings.mcp.form.authNone')}</option>
            <option value="bearer">{t('settings.mcp.form.authBearer')}</option>
            <option value="header">{t('settings.mcp.form.authHeader')}</option>
          </select>
        </div>
        <div className="field">
          <label htmlFor={`${ids}-transport`} className="field__label">
            {t('settings.mcp.form.transport')}
          </label>
          <select
            id={`${ids}-transport`}
            value={form.transport}
            onChange={(e) => set({ transport: e.target.value as McpTransport })}
            className="select"
          >
            <option value="auto">{t('settings.mcp.form.transportAuto')}</option>
            <option value="streamable-http">Streamable HTTP</option>
            <option value="sse">SSE (legacy)</option>
          </select>
        </div>
        {form.authType === 'header' && (
          <div className="field">
            <label htmlFor={`${ids}-header`} className="field__label">
              {t('settings.mcp.form.headerName')}
            </label>
            <input
              id={`${ids}-header`}
              value={form.headerName}
              maxLength={64}
              onChange={(e) => set({ headerName: e.target.value })}
              placeholder="X-Api-Key"
              className="input"
            />
          </div>
        )}
        {form.authType !== 'none' && (
          <div className={`field${form.authType === 'bearer' ? ' custom-connector__wide' : ''}`}>
            <label htmlFor={`${ids}-secret`} className="field__label">
              {form.authType === 'bearer'
                ? t('settings.mcp.form.token')
                : t('settings.mcp.form.headerValue')}
            </label>
            <input
              id={`${ids}-secret`}
              type="password"
              autoComplete="off"
              value={form.secret}
              maxLength={4096}
              onChange={(e) => set({ secret: e.target.value })}
              placeholder={
                hasStoredSecret
                  ? t('settings.mcp.form.secretKeep', { masked: editing?.auth.masked })
                  : ''
              }
              aria-describedby={`${ids}-secret-hint`}
              className="input"
            />
            <p id={`${ids}-secret-hint`} className="field__hint">
              {t('settings.mcp.form.secretHint')}
            </p>
          </div>
        )}
      </div>

      {test && (
        <p
          role="status"
          aria-live="polite"
          className="status custom-connector__result"
          data-tone={test.ok ? 'ok' : 'error'}
        >
          {test.ok
            ? t('settings.mcp.testOk', { count: test.tools.length, transport: test.transport })
            : t('settings.mcp.testFailed', { error: test.error })}
        </p>
      )}

      <div className="custom-connector__actions">
        <button type="submit" className="btn-primary" disabled={!valid || busy}>
          {busy ? t('settings.mcp.saving') : t('settings.mcp.save')}
        </button>
        <button
          type="button"
          className="btn-secondary"
          disabled={!valid || busy || testing}
          onClick={() => {
            setTesting(true);
            void onTest(toInput(form))
              .then(setTest)
              .catch(() => undefined)
              .finally(() => setTesting(false));
          }}
        >
          {testing ? t('settings.mcp.testing') : t('settings.mcp.test')}
        </button>
        <button type="button" className="btn-ghost" disabled={busy} onClick={onCancel}>
          {t('settings.mcp.cancel')}
        </button>
      </div>
    </form>
  );
}
