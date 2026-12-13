import { useTranslation } from 'react-i18next';
import { Icon } from './ui/Icon';

interface ChatErrorBannerProps {
  message: string;
  onDismiss: () => void;
}

/** Top-of-chat error (rejected attachments, failed loads). Announced to AT. */
export function ChatErrorBanner({ message, onDismiss }: ChatErrorBannerProps) {
  const { t } = useTranslation();
  return (
    <div role="alert" data-testid="chat-error-banner" className="notice" data-tone="danger">
      <span>{message}</span>
      <button
        type="button"
        onClick={onDismiss}
        aria-label={t('chat.dismissError')}
        className="notice__close"
      >
        <Icon name="x" size={16} />
      </button>
    </div>
  );
}
