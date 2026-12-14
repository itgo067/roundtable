import type { ComponentType } from 'react';
import type { ToolCallRecord } from '../../types/chat';

/**
 * Props every tool card receives. Cards are grouped per tool: one card renders
 * ALL the calls the assistant made to that tool in a message (e.g. three
 * web searches → one "searched the web (3 queries)" card), in call order.
 */
export interface ToolCardProps {
  /** The tool name the card is rendering (the registry key). */
  toolName: string;
  /** Every call to this tool in the message. `result` is undefined while running. */
  calls: ToolCallRecord[];
}

export type ToolCardComponent = ComponentType<ToolCardProps>;
