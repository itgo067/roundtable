import type { ToolSet } from 'ai';
import type { PrismaClient } from '@chat/db';
import { prisma as defaultPrisma } from '../lib/db';
import { logger as defaultLogger } from '../lib/logger';
import { getDefaultSandboxRunner } from '../lib/wasi-sandbox-runner';
import { webSearchModule } from './web-search';
import { runPythonModule } from './run-python';
import { GOOGLE_TOOL_MODULES } from './google';
import { skillsModule } from './skills';
import { createFileModule } from './create-file';
import { mcpModule } from './mcp';
import { todoWriteModule } from './todo-write';
import { suggestModeModule } from './suggest-mode';
import { askUserModule } from './ask-user';
import { filesModule } from './files';
import { envToolTimeoutMs, guardToolSet } from './guards';
import { notesModule, remindersModule } from './assistant-tasks';
import { agendaModule, tasksModule } from './native-assistant';
import { contactsModule } from './contacts';
import { browseModule } from './browse';
import type {
  ChatMode,
  ChatToolkit,
  ToolContext,
  ToolEvent,
  ToolFlags,
  ToolGuidance,
  ToolLogger,
  ToolModule,
  ToolServices,
} from './types';

export type * from './types';
export { webSearchModule } from './web-search';
export { runPythonModule } from './run-python';
export { googleCalendarModule, googleCalendarCreateModule, gmailModule } from './google';
export { skillsModule } from './skills';
export { createFileModule } from './create-file';
export { mcpModule } from './mcp';
export { todoWriteModule } from './todo-write';
export { askUserModule } from './ask-user';
export { filesModule, listUserFiles, readUserFile } from './files';
export {
  suggestModeModule,
  suggestableModes,
  imagineEnabled,
  modeSuggestionState,
} from './suggest-mode';
export { notesModule, remindersModule } from './assistant-tasks';
export { agendaModule, tasksModule, NATIVE_TOOL_NAMES } from './native-assistant';
export { contactsModule, CONTACT_TOOL_NAMES } from './contacts';
export { browseModule, createBrowseModule } from './browse';

/**
 * The tool registry. ORDER MATTERS only for the prompt: guidance lines are
 * emitted in this order. To add a tool, create `./<tool>.ts` exporting a
 * `ToolModule` and append it here (see docs/agent-tools.md).
 */
export const TOOL_MODULES: readonly ToolModule[] = [
  webSearchModule,
  runPythonModule,
  ...GOOGLE_TOOL_MODULES,
  skillsModule,
  createFileModule,
  filesModule,
  mcpModule as ToolModule,
  browseModule,
  todoWriteModule,
  suggestModeModule,
  askUserModule,
  agendaModule,
  tasksModule,
  contactsModule,
  remindersModule,
  notesModule,
];

function isActive(mod: ToolModule, ctx: ToolContext): boolean {
  if (ctx.flags[mod.id] === false) return false;
  if (mod.writes && ctx.unattended) return false;
  if (mod.modes && !mod.modes.includes(ctx.mode)) return false;
  return mod.isAvailable ? mod.isAvailable(ctx) : true;
}

function resolveGuidance(
  mod: ToolModule,
  ctx: ToolContext,
  prepared: unknown
): ToolGuidance | null {
  if (!mod.guidance) return null;
  return typeof mod.guidance === 'function' ? mod.guidance(ctx, prepared) : mod.guidance;
}

/** Results of the modules' async `prepare` steps, keyed by module id. */
export type PreparedTools = ReadonlyMap<string, unknown>;

/**
 * Composes every active tool module into one AI SDK `ToolSet` for this turn.
 * Single, Council and Mixin all build their tools through here. A module whose
 * factory throws is skipped (and logged) instead of failing the whole turn.
 */
export function buildChatTools(
  ctx: ToolContext,
  modules: readonly ToolModule[] = TOOL_MODULES,
  prepared: PreparedTools = new Map()
): ChatToolkit {
  const tools: ToolSet = {};
  const activeModules: string[] = [];
  const guidance: ToolGuidance[] = [];
  const timeouts = new Map<string, number>();

  for (const mod of modules) {
    if (!isActive(mod, ctx)) continue;
    // A module with an async `prepare` only runs when it was prepared (via
    // `buildChatToolsAsync`); the sync path skips it instead of guessing.
    if (mod.prepare && !prepared.has(mod.id)) continue;
    const prep = prepared.get(mod.id);
    // Tag every custom event with the module that emitted it.
    const modCtx: ToolContext = { ...ctx, emit: (event) => ctx.emit({ ...event, tool: mod.id }) };
    let created: ToolSet;
    try {
      created = mod.create(modCtx, prep);
    } catch (err) {
      ctx.logger.error({ tool: mod.id, err: String(err) }, 'tools: module factory failed');
      continue;
    }
    const names = Object.keys(created);
    if (names.length === 0) continue;
    for (const name of names) {
      if (name in tools) {
        ctx.logger.warn({ tool: mod.id, name }, 'tools: duplicate tool name ignored');
        continue;
      }
      tools[name] = created[name]!;
      if (mod.timeoutMs !== undefined) timeouts.set(name, mod.timeoutMs);
    }
    activeModules.push(mod.id);
    const g = resolveGuidance(mod, ctx, prep);
    if (g) guidance.push(g);
  }

  // Loop hygiene (repeated identical call guard + per-tool timeout) for every
  // tool, in every mode. See ./guards.ts.
  const defaultTimeout = envToolTimeoutMs();
  const guarded = guardToolSet(tools, {
    timeoutMs: (name) => timeouts.get(name) ?? defaultTimeout,
    logger: ctx.logger,
  });

  return { tools: guarded, activeModules, guidance };
}

/**
 * Runs the async `prepare` step of every active module that has one. A
 * prepare that throws is logged and its module is left out of the turn.
 */
export async function prepareChatTools(
  ctx: ToolContext,
  modules: readonly ToolModule[] = TOOL_MODULES
): Promise<PreparedTools> {
  const prepared = new Map<string, unknown>();
  await Promise.all(
    modules
      .filter((mod) => mod.prepare && isActive(mod, ctx))
      .map(async (mod) => {
        try {
          prepared.set(mod.id, await mod.prepare!(ctx));
        } catch (err) {
          ctx.logger.error({ tool: mod.id, err: String(err) }, 'tools: module prepare failed');
        }
      })
  );
  return prepared;
}

/**
 * `prepareChatTools` + `buildChatTools`: what the chat routes call. Modules
 * with an async `prepare` (e.g. per-user MCP servers) only appear here.
 */
export async function buildChatToolsAsync(
  ctx: ToolContext,
  modules: readonly ToolModule[] = TOOL_MODULES
): Promise<ChatToolkit> {
  return buildChatTools(ctx, modules, await prepareChatTools(ctx, modules));
}

/** Parses `preferences.tools` (`{ [moduleId]: boolean }`) into `ToolFlags`. */
export function parseToolFlags(preferences: Record<string, unknown> | undefined): ToolFlags {
  const raw = preferences?.tools;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const flags: Record<string, boolean> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof value === 'boolean') flags[key] = value;
  }
  return flags;
}

export interface CreateToolContextInput {
  userId: string;
  mode: ChatMode;
  abortSignal: AbortSignal;
  conversationId?: string;
  /** Raw request preferences; `timezone`, `locale` and `tools` are read from it. */
  preferences?: Record<string, unknown>;
  /** Sink for tool events (`event.tool` is set); omit when there is no live stream. */
  emit?: (event: ToolEvent) => void;
  /** Unattended run (daily briefing): write/action tools are never offered. */
  unattended?: boolean;
  /** The answering model reads images (see `ToolContext.vision`). */
  vision?: boolean;
  services?: Partial<ToolServices>;
  prisma?: PrismaClient;
  logger?: ToolLogger;
}

/**
 * Builds the `ToolContext` for a turn from what every route already has.
 * Defaults: the shared Prisma client, the process logger and the WASI sandbox
 * runner (when the CPython binary is installed).
 */
export function createToolContext(input: CreateToolContextInput): ToolContext {
  const prefs = input.preferences ?? {};
  const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
  const emit = input.emit;
  return {
    userId: input.userId,
    conversationId: input.conversationId,
    mode: input.mode,
    prisma: input.prisma ?? defaultPrisma,
    abortSignal: input.abortSignal,
    locale: str(prefs.locale),
    timezone: str(prefs.timezone),
    // Without a live stream the event is dropped; tools must not rely on it.
    emit: (event) => emit?.(event),
    flags: parseToolFlags(prefs),
    interactive: Boolean(emit),
    unattended: input.unattended === true,
    vision: input.vision === true,
    services: {
      sandboxRunner: getDefaultSandboxRunner(),
      ...input.services,
    },
    logger: input.logger ?? defaultLogger,
  };
}
