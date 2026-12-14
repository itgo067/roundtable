import type { Message } from '@chat/sdk';
import type { EffortVariant, EffortSpec } from '@chat/router';
import type { ImagineRunState } from '../lib/imagine';
import type { FactoryView } from '../lib/imagine-factory';

export type { EffortVariant, EffortSpec };

/** A single tool invocation during the assistant's response. The model may
 *  have invoked multiple tools in a single turn (e.g. several web searches). */
export interface ToolCallRecord {
  name: string;
  /** The SDK's tool call id, when the stream carried it (live only). */
  id?: string;
  args?: unknown;
  /** The model is still writing this call's arguments (SSE `tool.preparing`):
   *  `args` holds only what was readable so far (filename / format). Live only,
   *  never persisted; replaced by the real call when `tool.call` arrives. */
  preparing?: boolean;
  result?: unknown;
  /** Custom live events the tool emitted while running (SSE `tool.event`),
   *  in arrival order. Only present during/after a live stream. */
  events?: ToolEventRecord[];
  /** How long the call took (server-measured; «Cómo se hizo»). */
  ms?: number;
}

/** One model of a run's receipt (Recibo). */
export interface ReceiptModel {
  provider: string;
  modelId: string;
  inputTokens: number;
  outputTokens: number;
  /** Estimated USD; null when the price is unknown (shown «—»). */
  costUsd: number | null;
  /** Served locally: no cost. */
  local?: boolean;
  /** The seat of a multi-model mesa (two seats of one model = two rows). */
  seatId?: string;
  /** Council: the seat's angle id. */
  angle?: string;
}

/** The run's receipt (`run.receipt`, persisted on `Message.receipt`). */
export interface RunReceipt {
  models: ReceiptModel[];
  inputTokens: number;
  outputTokens: number;
  costUsd: number | null;
  durationMs: number;
}

/** A custom event a server tool pushed while running (see docs/agent-tools.md). */
export interface ToolEventRecord {
  name: string;
  data?: unknown;
}

/** UI-extended message: SDK base + id + provider metadata + error flag. */
export interface ChatMessage extends Message {
  id: string;
  provider?: string;
  model?: string;
  isError?: boolean;
  /** The server's code of a failed turn (e.g. `IMAGINE_NO_COMPUTER`). */
  errorCode?: string;
  councilInfo?: CouncilInfo;
  /** Assistant reasoning/thinking trace, when the model exposes one. */
  reasoning?: string;
  /** Tool invocations the assistant made during this response (e.g. web_search).
   *  Empty/undefined when no tools were called. The UI renders a "searched
   *  the web" chip based on the length of this array. */
  toolCalls?: ToolCallRecord[];
  /** Live progress of the agentic tool loop (step 2, 3…), while streaming. */
  agentStep?: { step: number; maxSteps: number };
  /** True on the first message the model still saw verbatim after context
   *  compaction summarized the earlier turns (renders a subtle divider). */
  summarizedBefore?: boolean;
  /** Persisted id of a reply that was streamed live (`model.selected`), for
   *  feedback; hydrated messages already carry it as `id`. */
  serverId?: string;
  /** The user's thumbs up/down on this reply (persisted). */
  feedback?: 'up' | 'down' | null;
  /** Why Auto picked the model (`model.selected.reason`), live only. */
  routeReason?: RouteReason;
  /** Auto picked the model of this reply (saved `routedTask`, or a live
   *  routing reason); undefined when unknown (the composer decides). */
  routed?: boolean;
  /** Mixing: each model's own answer (the rows of the Mixing frame), live
   *  (`mixin.member`) or persisted (`Message.mixinMembers`). */
  mixinMembers?: MixinMember[];
  /** Mixing: how many models answer in parallel (`mixin.start`), live only. */
  mixinCount?: number;
  /** The run's receipt: live (`run.receipt`) or persisted; older replies
   *  get one built from their own tokens and latency (no cost). */
  receipt?: RunReceipt;
  /** Imagine: the team's run (live `imagine.*` snapshots or `Message.imagine`). */
  imagine?: ImagineRunState;
  /** Imagine's factory: the newest `imagine.factory.*` snapshot (or the saved one). */
  imagineFactory?: FactoryView;
}

/** One seat's own answer in a Mixing turn. `modelId` is the seat id (the
 *  model id, or «modelId#n» for a model seated again); `model` the model. */
export interface MixinMember {
  modelId: string;
  model?: string;
  provider: string;
  name?: string;
  answer?: string;
  failed?: boolean;
  /** Why it could not answer, when the API says. */
  error?: string;
}

/** Auto's routing reason as sent by the API (see docs/agent-tools.md). */
export interface RouteReason {
  key: string;
  summary?: { es: string; en: string };
}

export interface MultiInfo {
  plan?: string[];
  contributors?: Array<{ task: string; provider: string; model: string }>;
}

export interface CouncilMember {
  /** The SEAT id (lib/seating: the model id, or «modelId#n» when a model
   *  sits again). Votes, proposals and the winner reference it. */
  modelId: string;
  /** The real model (absent on older turns: strip «#n»). */
  model?: string;
  provider: string;
  displayName: string;
  color: string;
  tier?: 'strong' | 'light';
  /** The seat's angle id. */
  angle?: string;
}

export interface CouncilVote {
  modelId: string;
  provider: string;
  displayName: string;
  approachLabel: string;
  vote: 'pending' | 'for' | 'changed' | 'against';
  /** Round 3 — whose proposal (its author's modelId) this model voted for
   *  (`vote.cast.targetModelId`, persisted on newer turns). */
  targetModelId?: string;
  isWinner: boolean;
  proposalText?: string;
  /** Round 2 — this model's comparative evaluation of all proposals. */
  debateText?: string;
  /** Round 3 — why this model voted the way it did. */
  voteReason?: string;
  /** Round 3 — the improvement this model wants in the final answer. */
  voteImprovement?: string;
  tier?: 'strong' | 'light';
  /** Assigned perspective for Round 1. */
  angle?: string;
  /** Verified web_search sources cited in the proposal. */
  sources?: Array<{ title: string; url: string; snippet: string }>;
  /** Round 3 — confidence level of the vote. */
  confidence?: 'high' | 'medium' | 'low';
  /** Round 3 — main risk of the chosen base. */
  risk?: string;
  /** Round 1 — captured reasoning/thinking trace. */
  reasoning?: string;
}

export interface CouncilInfo {
  members: CouncilMember[];
  winnerModelId: string;
  tally: { for: number; total: number };
  consensus: boolean;
  votes: CouncilVote[];
  answer: string;
  plannedRounds?: number;
  currentRound?: number;
  currentRoundKind?: 'proposals' | 'debate' | 'vote' | 'synthesis';
  status?: 'running' | 'done' | 'error';
  /** Aggregated council confidence for the final decision. */
  confidence?: 'high' | 'medium' | 'low';
  /** The decision in 1–3 sentences (`council.answer.done.summary`); derived
   *  from `answer` when absent (older turns). */
  summary?: string;
}

/** A selectable model in the model picker (subset of useModels' ModelInfo). */
export interface ModelOption {
  id: string;
  name: string;
  provider: string;
  description: string;
  capabilities?: string[];
  /**
   * Hosted models only (absent with your own keys): `light` models are fast
   * and cheap, `advanced` ones the most capable, each with its own allowance.
   */
  tier?: 'light' | 'advanced';
  /** What is left of the allowance for this model's tier (approximate messages). */
  allowance?: { remaining: number | null; exhausted: boolean; fairUse: boolean };
}
