import type { ComposerMode } from './modes';

/**
 * Navigation intents a conversation understands (location.state), sent from
 * the bell's «Te necesita» section: re-run a failed request (optionally in
 * another mode) or put the cursor in the composer to answer a question.
 */
export interface ThreadIntent {
  rerunMode?: ComposerMode;
  focusReply?: boolean;
}
