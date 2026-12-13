import { Exchanges } from './conversation/Exchanges';
import type { ChatMessage } from '../types/chat';

interface ChatMessageItemProps {
  msg: ChatMessage;
  userName: string;
  /** True while the stream is active. */
  streaming: boolean;
  /** True when this is the last message in the list (the streaming target). */
  isLast: boolean;
  /** True when this message just appeared (triggers the entrance motion). */
  isNew?: boolean;
  /** Callback to regenerate this assistant message. */
  onRegenerate?: () => void;
  /** The composer is on «Automático»: label the model «Auto · model». */
  auto?: boolean;
  /** Display name for a model id (from the model list). */
  modelName?: (id: string) => string | undefined;
  onStop?: () => void;
}

/**
 * A single message drawn as a Mesa of its own, for callers that render one
 * at a time. The conversation itself renders ONE Mesa frame for all its
 * messages (`conversation/Exchanges.tsx`). A message that is not the last
 * renders as an older, settled exchange.
 */
export function ChatMessageItem({
  msg,
  streaming,
  isLast,
  isNew,
  onRegenerate,
  auto = false,
  modelName,
}: ChatMessageItemProps) {
  return (
    <Exchanges
      messages={[msg]}
      older={!isLast}
      streaming={streaming && isLast}
      newMessageIds={new Set(isNew ? [msg.id] : [])}
      auto={auto}
      modelName={modelName}
      onRegenerate={() => onRegenerate?.()}
    />
  );
}
