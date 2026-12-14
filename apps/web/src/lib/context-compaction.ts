import type { ChatMessage } from '../types/chat';

/**
 * Context compaction marker (agent core). The API summarizes the first
 * `summarizedCount` messages of a long history; the UI shows a subtle
 * "earlier messages summarized" divider above the first message the model
 * still reads verbatim. Only one divider exists at a time.
 */
export function markSummarizedBefore(
  messages: ChatMessage[],
  summarizedCount: number
): ChatMessage[] {
  if (!(summarizedCount > 0) || summarizedCount >= messages.length) {
    return messages.some((m) => m.summarizedBefore)
      ? messages.map((m) => (m.summarizedBefore ? { ...m, summarizedBefore: undefined } : m))
      : messages;
  }
  return messages.map((m, i) => {
    const marked = i === summarizedCount;
    if (marked === Boolean(m.summarizedBefore)) return m;
    return { ...m, summarizedBefore: marked || undefined };
  });
}
