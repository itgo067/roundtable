import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { ConnectorLogo } from './ConnectorLogo';
import { DIRECTORY_CATEGORIES } from './directory-categories';
import type { DirectoryEntryView, UseConnectorDirectory } from '../../hooks/useConnectorDirectory';

/**
 * Directorio de conectores (DS ProximaFase · 2): one card per service with its
 * real name, its logo (ConnectorLogo: Simple Icons or the vendor's icon), its category
 * and «Conectar» (OAuth in a popup) or, once connected, how many tools it
 * exposes and «Administrar».
 *
 * Curated services first, then the ones found in the official MCP Registry
 * (alphabetical). Search, category chips and «Mostrar más» run on the API.
 */
export function ConnectorDirectory({
  directory,
  onManage,
}: {
  directory: UseConnectorDirectory;
  onManage: (serverId: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language?.startsWith('en') ? 'en' : 'es';
  const filtering = directory.query.trim() !== '' || directory.category !== '';
  const chips = DIRECTORY_CATEGORIES.filter((c) => (directory.categories[c] ?? 0) > 0);

  const toolbar = (
    <div className="connectors__toolbar">
      <input
        type="search"
        className="input connectors__search"
        value={directory.query}
        onChange={(e) => directory.setQuery(e.target.value)}
        placeholder={t('settings.connectors.directory.searchPlaceholder')}
        aria-label={t('settings.connectors.directory.search')}
        maxLength={100}
        autoComplete="off"
      />
      {chips.length > 1 && (
        <div
          className="connectors__chips"
          role="group"
          aria-label={t('settings.connectors.directory.filterAria')}
        >
          <button
            type="button"
            className="connectors__chip"
            aria-pressed={directory.category === ''}
            onClick={() => directory.setCategory('')}
          >
            {t('settings.connectors.directory.all')}
          </button>
          {chips.map((c) => (
            <button
              key={c}
              type="button"
              className="connectors__chip"
              aria-pressed={directory.category === c}
              onClick={() => directory.setCategory(directory.category === c ? '' : c)}
            >
              {t(`settings.connectors.categories.${c}`)}
            </button>
          ))}
        </div>
      )}
    </div>
  );

  if (directory.loading && directory.entries.length === 0 && !filtering) {
    return (
      <p className="row__meta" role="status">
        {t('settings.connectors.directory.loading')}
      </p>
    );
  }
  return (
    <div className="connectors__directory">
      {toolbar}
      {filtering && (
        <p className="row__meta connectors__count" role="status">
          {directory.loading
            ? t('settings.connectors.directory.searching')
            : t('settings.connectors.directory.results', { count: directory.total })}
        </p>
      )}
      {!directory.loading && directory.entries.length === 0 && filtering ? (
        <p className="row__meta connectors__empty">
          {t('settings.connectors.directory.noResults')}
        </p>
      ) : (
        <ul className="connectors__grid" aria-label={t('settings.connectors.directory.aria')}>
          {directory.entries.map((entry) => (
            <li key={entry.id} className="res connector-card">
              <div className="connector-card__head">
                <ConnectorLogo id={entry.id} mark={entry.mark} logo={entry.logo} />
                <div className="connector-card__who">
                  <h3 className="res__title">{entry.name}</h3>
                  <p className="tag connector-card__tag">
                    {t(`settings.connectors.categories.${entry.category}`)}
                  </p>
                  {entry.source === 'registry' && (
                    <p
                      className="tag connector-card__tag"
                      title={t('settings.connectors.directory.communityHint')}
                    >
                      {[t('settings.connectors.directory.community'), entry.publisher]
                        .filter(Boolean)
                        .join(' · ')}
                    </p>
                  )}
                </div>
              </div>
              <p className="meta">{statusLine(entry, lang, t)}</p>
              {entry.serverId ? (
                <button
                  type="button"
                  className="btn-ghost btn-sm connector-card__btn"
                  onClick={() => onManage(entry.serverId!)}
                  aria-label={t('settings.connectors.directory.manageAria', { name: entry.name })}
                >
                  {t('settings.connectors.directory.manage')}
                </button>
              ) : (
                <button
                  type="button"
                  className="btn-secondary btn-sm connector-card__btn"
                  disabled={directory.pending !== null}
                  aria-busy={directory.pending === entry.id || undefined}
                  onClick={() => void directory.connect({ catalogId: entry.id }, entry.id)}
                  aria-label={t('settings.connectors.directory.connectAria', { name: entry.name })}
                >
                  {directory.pending === entry.id
                    ? t('settings.connectors.directory.connecting')
                    : t('settings.connectors.directory.connect')}
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {directory.entries.length < directory.total && (
        <button
          type="button"
          className="btn-ghost btn-sm connectors__more"
          disabled={directory.loadingMore}
          aria-busy={directory.loadingMore || undefined}
          onClick={() => void directory.loadMore()}
        >
          {t('settings.connectors.directory.showMore', {
            count: directory.total - directory.entries.length,
          })}
        </button>
      )}
    </div>
  );
}

function statusLine(
  entry: DirectoryEntryView,
  lang: 'es' | 'en',
  t: (key: string, opts?: Record<string, unknown>) => string
): string {
  if (!entry.serverId) {
    // Registry entries only carry the publisher's English text.
    const base = entry.description[lang] || entry.description.en || entry.description.es;
    return entry.adminApproval ? `${base} ${t('settings.connectors.directory.adminNote')}` : base;
  }
  if (entry.lastError) return t('settings.connectors.directory.needsAttention');
  return t('settings.connectors.directory.connectedTools', { count: entry.enabledToolCount });
}

/** «Agregar por URL»: any remote MCP server that supports OAuth. */
export function AddByUrlForm({
  directory,
  onCancel,
}: {
  directory: UseConnectorDirectory;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const valid = name.trim().length > 0 && /^https?:\/\/\S+$/i.test(url.trim());
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!valid) return;
    void directory.connect({ url: url.trim(), name: name.trim() }, 'url');
  };
  return (
    <form className="panel connectors__byurl" onSubmit={submit}>
      <div className="field">
        <label className="field__label" htmlFor="connector-url-name">
          {t('settings.connectors.byUrl.name')}
        </label>
        <input
          id="connector-url-name"
          className="input"
          value={name}
          maxLength={60}
          onChange={(e) => setName(e.target.value)}
          autoComplete="off"
        />
      </div>
      <div className="field">
        <label className="field__label" htmlFor="connector-url-url">
          {t('settings.connectors.byUrl.url')}
        </label>
        <input
          id="connector-url-url"
          className="input"
          type="url"
          inputMode="url"
          placeholder="https://"
          value={url}
          maxLength={2048}
          onChange={(e) => setUrl(e.target.value)}
          autoComplete="off"
        />
        <p className="field__hint">{t('settings.connectors.byUrl.hint')}</p>
      </div>
      <div className="flex flex-wrap gap-2">
        <button
          type="submit"
          className="btn-primary btn-sm"
          disabled={!valid || directory.pending !== null}
        >
          {directory.pending === 'url'
            ? t('settings.connectors.directory.connecting')
            : t('settings.connectors.directory.connect')}
        </button>
        <button type="button" className="btn-ghost btn-sm" onClick={onCancel}>
          {t('settings.mcp.cancel')}
        </button>
      </div>
    </form>
  );
}
