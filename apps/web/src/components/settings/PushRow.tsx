import { useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { assistantApi, type PushSettings } from '../../lib/assistant-api';
import { currentPushSubscription, disablePush, enablePush, pushSupported } from '../../lib/push';

/**
 * «Avisos del navegador» (Ajustes → Preferencias): reminders, agenda alerts
 * and the daily briefing as browser notifications, even with the tab closed.
 * Per browser, only when the user turns it on. Without VAPID keys on the
 * server, or in a browser without the Push API, it says so (notices keep
 * arriving in the bell).
 */
type State = 'loading' | 'unsupported' | 'unconfigured' | 'off' | 'on';

export function PushRow() {
  const { t } = useTranslation();
  const labelId = useId();
  const [state, setState] = useState<State>('loading');
  const [settings, setSettings] = useState<PushSettings | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<'denied' | 'failed' | null>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      if (!pushSupported()) return setState('unsupported');
      try {
        const [server, sub] = await Promise.all([
          assistantApi.push(),
          currentPushSubscription().catch(() => null),
        ]);
        if (cancelled) return;
        setSettings(server);
        setState(!server.configured ? 'unconfigured' : sub ? 'on' : 'off');
      } catch {
        if (!cancelled) setState('unconfigured');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const toggle = async () => {
    setBusy(true);
    setProblem(null);
    try {
      if (state === 'on') {
        await disablePush(assistantApi.removePushSubscription);
        setState('off');
      } else if (settings?.publicKey) {
        const outcome = await enablePush(settings.publicKey, assistantApi.savePushSubscription);
        if (outcome === 'on') setState('on');
        else setProblem('denied');
      }
    } catch {
      setProblem('failed');
    } finally {
      setBusy(false);
    }
  };

  const hint =
    state === 'unsupported'
      ? t('settings.appearance.pushUnsupported')
      : state === 'unconfigured'
        ? t('settings.appearance.pushNotConfigured')
        : problem === 'denied'
          ? t('settings.appearance.pushDenied')
          : problem === 'failed'
            ? t('settings.appearance.pushFailed')
            : state === 'on'
              ? t('settings.appearance.pushOn')
              : t('settings.appearance.pushHint');

  return (
    <div className="row" data-push={state}>
      <div className="row__main">
        <p className="row__title" id={labelId}>
          {t('settings.appearance.push')}
        </p>
        <p className="row__meta" role={problem ? 'alert' : undefined}>
          {hint}
        </p>
      </div>
      {state !== 'unsupported' && (
        <button
          type="button"
          role="switch"
          aria-checked={state === 'on'}
          aria-labelledby={labelId}
          className="switch"
          disabled={busy || state === 'loading' || state === 'unconfigured'}
          onClick={() => void toggle()}
        />
      )}
    </div>
  );
}
