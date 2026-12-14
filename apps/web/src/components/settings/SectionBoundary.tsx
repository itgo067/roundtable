import { Component, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

interface State {
  failed: boolean;
}

/**
 * Keeps one broken Ajustes section from blanking the whole app: the section
 * shows a plain message with «Reintentar» and the side list keeps working.
 */
class Boundary extends Component<
  { children: ReactNode; fallback: (retry: () => void) => ReactNode },
  State
> {
  state: State = { failed: false };

  static getDerivedStateFromError(): State {
    return { failed: true };
  }

  componentDidCatch(error: unknown) {
    console.error('Settings section failed', error);
  }

  render() {
    if (this.state.failed) return this.props.fallback(() => this.setState({ failed: false }));
    return this.props.children;
  }
}

export function SectionBoundary({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  return (
    <Boundary
      fallback={(retry) => (
        <div className="notice" data-tone="danger" role="alert">
          <div>
            <p className="row__title">{t('settings.sectionError.title')}</p>
            <p className="row__meta">{t('settings.sectionError.body')}</p>
          </div>
          <button type="button" className="btn-secondary btn-sm" onClick={retry}>
            {t('settings.retry')}
          </button>
        </div>
      )}
    >
      {children}
    </Boundary>
  );
}
