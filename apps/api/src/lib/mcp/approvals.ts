import { randomUUID } from 'node:crypto';

/**
 * Pending per-call approvals for MCP tools that can modify data and are not
 * auto-approved (see docs/mcp.md).
 *
 * The AI SDK's own tool approval (`toolApproval` / `tool-approval-request`)
 * ends the turn and resumes it from a new request that carries a
 * `tool-approval-response` message. Roundtable streams one long-lived turn
 * through its own SSE hub (and persists messages itself), so instead the tool's
 * `execute` waits here while the stream shows an Allow / Deny card, and the
 * model simply receives the outcome as the tool result.
 *
 * Storage is an in-memory, per-process map: the turn that waits and the
 * request that decides live in the same API process (single instance, or
 * sticky routing). With several API replicas and no sticky routing a decision
 * can reach another replica and 404, which fails safe (the call times out and
 * is treated as denied).
 */

export const APPROVAL_TIMEOUT_MS = 5 * 60 * 1000;
const MAX_PENDING_PER_USER = 20;

export type ApprovalOutcome = 'allowed' | 'denied' | 'expired';

interface Pending {
  userId: string;
  /** Null for incognito turns (no conversation). */
  conversationId: string | null;
  settle: (outcome: ApprovalOutcome) => void;
}

const pending = new Map<string, Pending>();

export interface ApprovalRequest {
  callId: string;
  /** Resolves once; never rejects. */
  outcome: Promise<ApprovalOutcome>;
}

/** Registers a pending approval. Returns null when the user has too many open. */
export function openApproval(input: {
  userId: string;
  conversationId?: string | null;
  signal?: AbortSignal;
  timeoutMs?: number;
}): ApprovalRequest | null {
  let open = 0;
  for (const p of pending.values()) if (p.userId === input.userId) open++;
  if (open >= MAX_PENDING_PER_USER) return null;

  const callId = randomUUID();
  const outcome = new Promise<ApprovalOutcome>((resolve) => {
    let done = false;
    const timer = setTimeout(() => settle('expired'), input.timeoutMs ?? APPROVAL_TIMEOUT_MS);
    timer.unref?.();
    const settle = (value: ApprovalOutcome) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      pending.delete(callId);
      input.signal?.removeEventListener('abort', onAbort);
      resolve(value);
    };
    const onAbort = () => settle('denied');
    input.signal?.addEventListener('abort', onAbort, { once: true });
    if (input.signal?.aborted) onAbort();
    pending.set(callId, {
      userId: input.userId,
      conversationId: input.conversationId ?? null,
      settle,
    });
  });
  return { callId, outcome };
}

/**
 * Applies the user's decision. Single use: the entry is removed. Returns false
 * (the route answers 404) when the id is unknown, already decided, expired, or
 * belongs to another user or conversation.
 */
export function decideApproval(input: {
  userId: string;
  conversationId?: string | null;
  callId: string;
  approved: boolean;
}): boolean {
  const entry = pending.get(input.callId);
  if (!entry) return false;
  if (entry.userId !== input.userId) return false;
  if (entry.conversationId !== (input.conversationId ?? null)) return false;
  entry.settle(input.approved ? 'allowed' : 'denied');
  return true;
}

/**
 * Conversations of `userId` that have at least one approval waiting for the
 * user (the activity feed marks them "needs you"). Incognito turns (no
 * conversation) are left out.
 */
export function pendingApprovalConversationIds(userId: string): Set<string> {
  const ids = new Set<string>();
  for (const p of pending.values()) {
    if (p.userId === userId && p.conversationId) ids.add(p.conversationId);
  }
  return ids;
}

/** Test helper. */
export function pendingApprovalCount(): number {
  return pending.size;
}
