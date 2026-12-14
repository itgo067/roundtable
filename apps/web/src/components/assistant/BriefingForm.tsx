import { useEffect, useId, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  assistantApi,
  browserTimezone,
  type AssistantStatus,
  type BriefingSettings,
} from '../../lib/assistant-api';
import { useModels } from '../../hooks/useModels';
import { ListSkeleton } from './shared';
import { dayLabel } from '../../lib/agenda-format';

/** Opt-in daily briefing settings (shown at the end of «Hoy» in Pendientes). */

function timezones(): string[] {
  try {
    return (
      (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.(
        'timeZone'
      ) ?? ['UTC']
    );
  } catch {
    return ['UTC'];
  }
}

export function BriefingForm({ status }: { status: AssistantStatus | null }) {
  const { t, i18n } = useTranslation();
  const ids = useId();
  const { models } = useModels();
  const [form, setForm] = useState<BriefingSettings | null>(null);
  const [msg, setMsg] = useState<{ text: string; tone: 'ok' | 'error' } | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    assistantApi
      .briefing()
      .then(setForm)
      .catch(() => setMsg({ text: t('tasks.loadError'), tone: 'error' }));
  }, [t]);

  const zones = useMemo(() => {
    const list = timezones();
    const tz = form?.timezone ?? browserTimezone();
    return tz && !list.includes(tz) ? [tz, ...list] : list;
  }, [form?.timezone]);

  if (!form)
    return msg ? (
      <div className="notice" data-tone="danger" role="alert">
        <span>{msg.text}</span>
      </div>
    ) : (
      <ListSkeleton />
    );
  const modelKey = form.providerId && form.modelId ? `${form.providerId}::${form.modelId}` : '';
  const save = async () => {
    setSaving(true);
    setMsg(null);
    try {
      const saved = await assistantApi.saveBriefing({
        enabled: form.enabled,
        time: form.time,
        timezone: form.timezone,
        providerId: form.providerId,
        modelId: form.modelId,
      });
      setForm(saved);
      setMsg({ text: t('tasks.briefing.saved'), tone: 'ok' });
    } catch {
      setMsg({ text: t('tasks.briefing.saveFailed'), tone: 'error' });
    } finally {
      setSaving(false);
    }
  };
  const deliveryOff = (status && !status.deliveryEnabled) || !form.deliveryEnabled;
  return (
    <section aria-labelledby={`${ids}-title`} className="panel panel--pad briefing">
      <div className="briefing__head">
        <div className="min-w-0">
          <h2 id={`${ids}-title`} className="section__title">
            {t('tasks.briefing.title')}
          </h2>
          <p className="section__desc">{t('tasks.briefing.lead')}</p>
        </div>
      </div>
      {deliveryOff ? (
        <div role="note" className="notice" data-tone="warning">
          <span>{t('tasks.briefing.deliveryDisabled')}</span>
        </div>
      ) : null}
      <div className="briefing__toggle">
        <span id={`${ids}-enabled`} className="field__label">
          {t('tasks.briefing.enabled')}
        </span>
        <button
          type="button"
          role="switch"
          className="switch"
          aria-checked={form.enabled}
          aria-labelledby={`${ids}-enabled`}
          onClick={() => setForm({ ...form, enabled: !form.enabled })}
        />
      </div>
      <div className="briefing__grid">
        <div className="field">
          <label htmlFor={`${ids}-time`} className="field__label">
            {t('tasks.briefing.time')}
          </label>
          <input
            id={`${ids}-time`}
            type="time"
            value={form.time}
            onChange={(e) => setForm({ ...form, time: e.target.value })}
            className="input tnum"
          />
        </div>
        <div className="field">
          <label htmlFor={`${ids}-tz`} className="field__label">
            {t('tasks.briefing.timezone')}
          </label>
          <select
            id={`${ids}-tz`}
            value={form.timezone}
            onChange={(e) => setForm({ ...form, timezone: e.target.value })}
            className="select"
          >
            {zones.map((z) => (
              <option key={z} value={z}>
                {z}
              </option>
            ))}
          </select>
        </div>
        <div className="field briefing__wide">
          <label htmlFor={`${ids}-model`} className="field__label">
            {t('tasks.briefing.model')}
          </label>
          <select
            id={`${ids}-model`}
            value={modelKey}
            onChange={(e) => {
              const [providerId, modelId] = e.target.value.split('::');
              setForm({
                ...form,
                providerId: providerId || null,
                modelId: modelId || null,
              });
            }}
            className="select"
          >
            <option value="">{t('tasks.briefing.modelAuto')}</option>
            {models.map((m) => (
              <option key={`${m.provider}::${m.id}`} value={`${m.provider}::${m.id}`}>
                {m.name}
              </option>
            ))}
          </select>
        </div>
      </div>
      {(form.lastSentDay || form.lastError) && (
        <div className="briefing__history">
          {form.lastSentDay && (
            <p className="field__hint">
              {t('tasks.briefing.lastSent', {
                day: /^\d{4}-\d{2}-\d{2}$/.test(form.lastSentDay)
                  ? dayLabel(form.lastSentDay, i18n.language, {
                      weekday: 'long',
                      day: 'numeric',
                      month: 'long',
                    })
                  : form.lastSentDay,
              })}
            </p>
          )}
          {form.lastError && (
            <p className="field__error">
              {t('tasks.briefing.lastError', { error: form.lastError })}
            </p>
          )}
        </div>
      )}
      <div className="briefing__foot">
        <button type="button" className="btn-primary" onClick={save} disabled={saving}>
          {saving ? t('tasks.briefing.saving') : t('tasks.briefing.save')}
        </button>
        {msg && (
          <span role="status" className="status" data-tone={msg.tone === 'ok' ? 'ok' : 'error'}>
            {msg.text}
          </span>
        )}
      </div>
    </section>
  );
}
