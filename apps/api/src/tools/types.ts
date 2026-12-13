import type { ToolSet } from 'ai';
import type { PrismaClient } from '@chat/db';
import type { SandboxRunner } from '../lib/python-sandbox';
import type { WebSearchResponse } from '../lib/web-search';

/**
 * Agent tool seam — shared contracts.
 *
 * Every model-callable tool lives in its own module under `apps/api/src/tools/`
 * and exports a `ToolModule`. The registry (`./index.ts`) composes the enabled
 * modules into the `ToolSet` handed to the AI SDK, for every chat mode
 * (single, Council, Mixin). See `docs/agent-tools.md`.
 *
 * Multi-tenant rule: a tool only ever acts on behalf of `ctx.userId`. Any query
 * a tool runs MUST filter by that id; secrets a tool stores MUST be encrypted
 * with `@chat/crypto`. Shell, filesystem and stdio-process tools are not
 * allowed; the only browser is the isolated cloud browser service (`browse`,
 * docs/browser-agent.md).
 */

export type ChatMode = 'single' | 'council' | 'mixin';

/**
 * A custom event a tool wants to push to the live SSE stream while it runs
 * (progress, partial data, …). It is published as
 * `{ type: 'tool.event', tool, name, data }`; the web client hands it to the
 * tool card registered for `tool`.
 */
export interface ToolEvent {
  /** Event name, scoped to the tool (e.g. `progress`). */
  name: string;
  /** Module id that emitted it. Filled in by the registry; tools leave it out. */
  tool?: string;
  /** JSON-serialisable payload. Never put secrets here: it reaches the browser. */
  data?: unknown;
}

/** Minimal structured logger surface (pino-compatible). */
export interface ToolLogger {
  info(obj: object, msg?: string): void;
  warn(obj: object, msg?: string): void;
  error(obj: object, msg?: string): void;
}

/**
 * Per-turn feature switches. `flags[moduleId] === false` disables a module for
 * the turn (the client may send `preferences.tools: { web_search: false }`).
 * Absent means "use the module's default".
 */
export type ToolFlags = Readonly<Record<string, boolean | undefined>>;

/**
 * Process-level services some tools need. Injected (instead of imported by the
 * tool) so tests can swap them and so a missing backend simply hides the tool.
 */
export interface ToolServices {
  /** Python sandbox backend; `run_python` is only offered when present. */
  sandboxRunner?: SandboxRunner;
  /** Observer for every web_search execution (Council keeps a source ledger). */
  onWebSearch?: (query: string, result: WebSearchResponse) => void;
}

/** Everything a tool factory may use for the current turn. */
export interface ToolContext {
  /** Authenticated user. Every DB access by a tool MUST filter by it. */
  userId: string;
  /** Conversation of the turn; undefined for incognito / not yet created. */
  conversationId?: string;
  mode: ChatMode;
  prisma: PrismaClient;
  /** Aborted when the user stops the generation; pass it to I/O you start. */
  abortSignal: AbortSignal;
  /** UI language of the user (BCP-47, e.g. `es`, `en-US`), when known. */
  locale?: string;
  /** IANA timezone of the user's browser, when known. */
  timezone?: string;
  /** Publish a custom SSE event for this tool (see `ToolEvent`). */
  emit: (event: ToolEvent) => void;
  flags: ToolFlags;
  /**
   * True only when a live stream is attached (the user can see and answer
   * events such as approval cards). False for the non-streaming POST /chat
   * path and background jobs: tools that need to ask the user are not offered.
   */
  interactive?: boolean;
  /**
   * True for unattended runs (daily briefing): only read tools may run. Every
   * module marked `writes`, and every MCP tool not declared read-only, is off.
   */
  unattended?: boolean;
  services: ToolServices;
  logger: ToolLogger;
  /**
   * The model answering this turn can read images (models.dev modalities).
   * Tools may then hand it pictures (`browse` screenshots); otherwise text only.
   */
  vision?: boolean;
}

/**
 * Short usage guidance a tool contributes to the system prompt's "internal
 * tools" block. Keep it to one capability line plus optional hard rules.
 */
export interface ToolGuidance {
  /** One bullet describing when to use the tool, e.g. "- `web_search`: …". */
  capability: string;
  /** Extra "Reglas de uso" bullets (each starting with "- "). */
  rules?: string[];
}

export interface ToolModule<Prepared = unknown> {
  /** Stable id; also the key for `ToolFlags`. Usually equals the tool name. */
  id: string;
  /** Tool names this module can add to the ToolSet (for docs/UI and tests). */
  toolNames: readonly string[];
  /** Modes the module is offered in. Omitted = every mode. */
  modes?: readonly ChatMode[];
  /** Return false to hide the module this turn (missing backend, flag off…). */
  isAvailable?(ctx: ToolContext): boolean;
  /**
   * Optional async step run before `create` by `buildChatToolsAsync` (e.g.
   * load the user's per-tool config from the DB). Its result is passed to
   * `create` as `prepared`. A prepare that throws skips the module for the
   * turn (logged). Keep it fast: it runs before the model is called.
   */
  prepare?(ctx: ToolContext): Promise<Prepared>;
  /** Factory: builds the AI SDK tools for this turn. */
  create(ctx: ToolContext, prepared?: Prepared): ToolSet;
  /** Prompt guidance injected when the module is active. */
  guidance?: ToolGuidance | ((ctx: ToolContext, prepared?: Prepared) => ToolGuidance | null);
  /**
   * Per-call timeout for this module's tools, in ms. Defaults to
   * `TOOL_TIMEOUT_MS` (60 s). A timed-out call resolves to `{ error }`.
   */
  timeoutMs?: number;
  /** The module's tools change data or act on the user's behalf; off in unattended runs. */
  writes?: boolean;
}

/** Result of composing the registry for one turn. */
export interface ChatToolkit {
  tools: ToolSet;
  /** Ids of the modules that are active this turn (in registry order). */
  activeModules: string[];
  /** Guidance of the active modules, for the tool-guidance prompt contributor. */
  guidance: ToolGuidance[];
}
