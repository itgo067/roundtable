import type { LanguageModel, ToolSet as AiToolSet } from 'ai';
import type { ZodType } from 'zod';

// Re-export the AI SDK's ToolSet so the SDK package remains the single
// source of truth for cross-package contracts. Consumers (apps/api,
// packages/providers) get the actual `ToolSet<...>` type and can pass
// tool definitions directly to `streamText`/`generateText` without casts.
export type ToolSet = AiToolSet;

export type Modality = 'text' | 'image' | 'file' | 'audio' | 'pdf';

export type Feature = 'reasoning' | 'tool-use' | 'structured-output' | 'vision' | 'pdf-input';

export interface Message {
  role: 'user' | 'assistant' | 'system';
  content: string;
  attachments?: Attachment[];
}

export interface Attachment {
  type: Modality;
  url?: string;
  base64?: string;
  mimeType?: string;
  name?: string;
  /**
   * Server-extracted text for PDF attachments, used as the fallback payload
   * when the target model does not support native PDF input. Populated by
   * `apps/api/src/lib/pdf-convert.ts` at upload time. Capped at 50,000 chars.
   */
  extractedText?: string;
  /** Total page count of the PDF, when available. */
  pageCount?: number;
}

export interface ChatRequest {
  messages: Message[];
  model: string;
  temperature?: number;
  maxTokens?: number;
  modalities?: Modality[];
  effort?: string;
  variant?: string;
  variantOptions?: Record<string, unknown>;
  /**
   * Upper bound on agentic tool-call rounds for this request (only used when
   * tools are passed). Defaults to the provider package's `MAX_TOOL_STEPS`.
   */
  maxToolSteps?: number;
}

export interface ChatResponse {
  content: string;
  model: string;
  provider: string;
  tokensUsed?: number;
  inputTokens?: number;
  outputTokens?: number;
  latencyMs?: number;
  /** Reasoning/thinking trace, when the provider exposes one. */
  reasoning?: string;
}

/** Result of a structured-output generation (native `response_format`/JSON mode). */
export interface StructuredResponse<T> {
  object: T;
  model: string;
  provider: string;
  tokensUsed?: number;
  inputTokens?: number;
  outputTokens?: number;
  latencyMs?: number;
}

export interface ChatChunk {
  token: string;
  /** Reasoning/thinking delta, when the model streams a chain-of-thought. */
  reasoning?: string;
  /** Emitted when the model invokes a tool. Carries the tool name and parsed args
   *  (and the SDK's tool call id, when known, to pair it with `toolPreparing`). */
  toolCall?: { name: string; args: unknown; id?: string };
  /**
   * Emitted while the model is still WRITING a tool call's arguments (before
   * `toolCall`): once when the call starts, and again when a cheap field becomes
   * readable from the partial JSON (`filename` / `format`). Never the payload.
   */
  toolPreparing?: { id: string; name: string; filename?: string; format?: string };
  /** Emitted when a tool's execute function returns. Carries the tool name and result. */
  toolResult?: { name: string; result: unknown };
  /**
   * Emitted when the agentic loop starts a new step after the first one
   * (1-based step number, and the step cap of the request).
   */
  step?: { index: number; max: number };
  model: string;
  provider: string;
  isFinished: boolean;
  usage?: {
    inputTokens?: number;
    outputTokens?: number;
    totalTokens?: number;
  };
}

export interface ModelCapability {
  modelId: string;
  provider: string;
  modalities: Modality[];
  features: Feature[];
  contextWindow?: number;
  /**
   * Optional catalogue metadata (models.dev) used by Auto to profile the
   * model: display name, family (e.g. `claude-haiku`), release date
   * (`YYYY-MM-DD`) and price in USD per million tokens. Absent when the
   * registry was loaded from the DB cache; Auto then falls back to name
   * heuristics and neutral scores.
   */
  name?: string;
  family?: string;
  releaseDate?: string;
  cost?: { input: number; output: number };
}

/**
 * The AI SDK model behind a provider plugin, with the options its calls
 * need (effort, `store: false` on the Codex backend, Anthropic's max
 * tokens). For callers that drive their own `streamText` tool loop (the
 * Imagine factory runtime) instead of `chat` / `streamChat`.
 */
export interface LanguageModelHandle {
  model: LanguageModel;
  providerOptions?: Record<string, Record<string, unknown>>;
  defaults?: { temperature?: number; maxOutputTokens?: number };
  /** The endpoint only accepts streamed calls (ChatGPT/Codex backend). */
  streamOnly?: boolean;
}

export interface ProviderPlugin {
  id: string;
  name: string;
  getCapabilities(): ModelCapability[];
  chat(
    request: ChatRequest,
    apiKey: string,
    signal?: AbortSignal,
    tools?: ToolSet
  ): Promise<ChatResponse>;
  streamChat(
    request: ChatRequest,
    apiKey: string,
    signal?: AbortSignal,
    tools?: ToolSet
  ): AsyncIterable<ChatChunk>;
  /**
   * Generate a structured object validated against `schema`, using the model's
   * native structured-output mode (the AI SDK's `generateObject`). Eliminates
   * brittle text parsing where the caller needs typed fields back.
   */
  chatStructured<T>(
    request: ChatRequest,
    schema: ZodType<T>,
    apiKey: string,
    signal?: AbortSignal
  ): Promise<StructuredResponse<T>>;
  /** The AI SDK model for `modelId` (see LanguageModelHandle). Optional. */
  languageModel?(modelId: string, apiKey: string): LanguageModelHandle;
}

export interface UserPreference {
  forceModel?: string;
  forceProvider?: string;
  multiMode?: boolean;
  mixinMode?: boolean;
  incognito?: boolean;
  temperature?: number;
  effort?: string;
  councilMembers?: string[]; // ["provider:modelId", ...]
}

/**
 * Task types Auto recognises in a request. The strengths table
 * (packages/router/src/model-strengths.ts) scores every model per task type.
 */
export type TaskType =
  | 'chat'
  | 'writing'
  | 'documents'
  | 'coding'
  | 'reasoning'
  | 'research'
  | 'data'
  | 'vision'
  | 'assistant'
  | 'translation'
  | 'summarization';

/** What the classifier read from the request (no content is kept). */
export interface TaskClassification {
  primary: TaskType;
  secondary: TaskType[];
  /** Short machine cues that fired, e.g. `deliverable:pdf`, `attachment:image`. */
  signals: string[];
}

/**
 * Why a model was chosen. `key` is a stable i18n-ready code
 * (`auto.<task>.<basis>`); `summary` is a ready-to-show one-liner in ES and EN.
 */
export interface RoutingReason {
  code: 'auto' | 'forced-model' | 'forced-provider' | 'text-fallback';
  key: string;
  task?: TaskType;
  secondary?: TaskType[];
  /**
   * best-value: cleared the task's quality bar with the best value;
   * strongest: nobody cleared the bar, so the strongest available;
   * explore: bounded exploration of an under-used model (simple tasks only);
   * forced: the user picked the model.
   */
  basis?: 'best-value' | 'strongest' | 'explore' | 'forced';
  /** Effective strength (0-10) of the chosen model for this task. */
  strength?: number;
  /** Quality bar (0-10) of the task. */
  bar?: number;
  /** Strengths-table profile that matched (e.g. `Claude Haiku`), or `metadata`. */
  profile?: string;
  /** Instance-wide usage samples that adjusted the score (0 = prior only). */
  learnedFrom?: number;
  signals?: string[];
  summary?: { es: string; en: string };
}

export interface RoutingDecision {
  primary: ModelCapability;
  fallbacks: ModelCapability[];
  multiModels?: ModelCapability[];
  /** Why `primary` was chosen. */
  reason?: RoutingReason;
  /** Auto only: the request's task classification (to explain other candidates). */
  task?: TaskClassification;
}

// ── API response contracts shared between backend and frontend ──

export interface ModelInfo {
  id: string;
  name: string;
  provider: string;
  description: string;
  contextWindow: number;
  capabilities: string[];
}

export interface AvailableProvider {
  id: string;
  name: string;
  npm: string;
  doc: string;
  env: string[];
  modelCount: number;
  popular: boolean;
  models: ModelInfo[];
}

export interface Conversation {
  id: string;
  title: string;
  updatedAt: string;
  messages?: Array<{ content: string; role: string; providerId?: string }>;
}

export interface UserProvider {
  id: string;
  providerId: string;
  maskedKey: string;
  isActive: boolean;
  /** «Activo / Inactivo»: false keeps the key but takes its models out of everything. */
  enabled?: boolean;
  options?: string;
}

/** «N de M activos» for one connected provider (`GET /providers/connected`). */
export interface ProviderModelSummary {
  id: string;
  enabled: boolean;
  /** Chat models the provider offers. */
  total: number;
  /** Of those, how many the user keeps active. */
  active: number;
  /** No saved selection: every model is active, also future ones. */
  allActive: boolean;
}

/** Who Consejo / Mezcla seat on their own ("provider:modelId"). */
export interface AutoSeatsPreview {
  council: string[];
  mixin: string[];
  /** Models Mezcla could use (it seats at most 8). */
  mixinEligible: number;
}

// ── Council / Consejo deliberativo ──

export interface CouncilMember {
  /**
   * The SEAT id: the model id for a model's first seat, «modelId#n» when the
   * same model sits again (apps/api/src/lib/seats.ts). Votes, proposals and
   * the winner reference seats by this id.
   */
  modelId: string;
  /** The real model behind the seat (absent on older turns: strip «#n»). */
  model?: string;
  provider: string;
  displayName: string;
  color: string;
  tier?: 'strong' | 'light';
  /** The seat's angle id (each seat its own). */
  angle?: string;
  /** Runs on Créditos Roundtable (cloud edition). */
  credits?: boolean;
}

export interface CouncilVote {
  modelId: string;
  provider: string;
  displayName: string;
  approachLabel: string;
  vote: 'pending' | 'for' | 'changed' | 'against';
  isWinner: boolean;
  proposalText?: string;
  tier?: 'strong' | 'light';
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
  confidence?: 'high' | 'medium' | 'low';
}

// ── Stream events (SSE protocol) ──

export type StreamEvent =
  // --- común ---
  | {
      type: 'turn.start';
      mode: 'single' | 'council' | 'mixin';
      conversationId?: string;
      streamId?: string;
      incognito?: boolean;
    }
  // --- modo único ---
  | { type: 'message.delta'; textDelta: string }
  | {
      type: 'message.done';
      model: { provider: string; modelId: string };
      usage?: { tokensUsed: number; inputTokens?: number; outputTokens?: number };
    }
  // --- consejo ---
  | { type: 'council.start'; members: CouncilMember[]; plannedRounds: number }
  | { type: 'round.start'; round: number; kind: 'proposals' | 'debate' | 'vote' }
  | { type: 'voice.delta'; modelId: string; round: number; textDelta: string }
  | {
      type: 'voice.proposal';
      modelId: string;
      round: number;
      approachLabel: string;
      proposalText?: string;
      status: 'complete';
      angle?: string;
      sources?: Array<{ title: string; url: string; snippet: string }>;
      reasoning?: string;
    }
  | { type: 'voice.reasoning'; modelId: string; reasoning: string }
  | { type: 'round.end'; round: number }
  | {
      type: 'vote.cast';
      modelId: string;
      vote: 'for' | 'changed' | 'against';
      targetModelId: string;
      confidence?: 'high' | 'medium' | 'low';
      risk?: string;
    }
  | {
      type: 'council.decision';
      winnerModelId: string;
      tally: { for: number; total: number };
      consensus: boolean;
      confidence?: 'high' | 'medium' | 'low';
    }
  | { type: 'council.answer.delta'; textDelta: string }
  /** `summary`: the decision in 1-3 sentences (the Council frame's Síntesis). */
  | { type: 'council.answer.done'; summary?: string }
  // --- Mixin ---
  | { type: 'mixin.start'; modelCount: number; totalEligibleCount: number; capped: boolean }
  /** One seat's own answer in a Mixing turn (a row of the Mixing frame).
   *  `modelId` is the seat id, `model` the real model when they differ. */
  | {
      type: 'mixin.member';
      modelId: string;
      model?: string;
      provider: string;
      name?: string;
      answer?: string;
      failed?: boolean;
    }
  | {
      type: 'mixin.member.error';
      modelId: string;
      model?: string;
      provider?: string;
      /** `INSUFFICIENT_CREDITS`: the seat could not take part (no Créditos). */
      code?: string;
      message?: string;
    }
  | { type: 'mixin.done'; modelCount: number }
  // --- errores / fallback ---
  | {
      type: 'voice.error';
      modelId: string;
      code: string;
      message: string;
      fallbackModelId?: string;
    }
  | { type: 'turn.error'; code: string; message: string }
  | { type: 'turn.done' }
  // --- tool calling (any provider, any mode) ---
  | { type: 'tool.call'; name: string; args: unknown }
  | { type: 'tool.result'; name: string; result: unknown }
  // Custom event pushed by a tool while it runs (apps/api/src/tools ToolContext.emit).
  | { type: 'tool.event'; tool?: string; name: string; data?: unknown };
