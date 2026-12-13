import { createContext, useContext } from 'react';
import type { ToolCallRecord } from '../types/chat';

/**
 * What a call was for, in the user's words, when the board can tell (the plan
 * step that was running when it was made). The Python card uses it to title a
 * bare result («2483» → «Contar las palabras del ensayo»). Null when unknown.
 */
export const CallPurposeContext = createContext<(call: ToolCallRecord) => string | null>(
  () => null
);

export function useCallPurpose(): (call: ToolCallRecord) => string | null {
  return useContext(CallPurposeContext);
}
