import type { LanguageModel } from 'ai';
import type { Evidence, RoleId, TaskResult } from '../types';

/**
 * Runtime-side types. The shared contracts live in ../types.ts (owned with
 * the orchestrator); these only describe how the runtime does its part.
 */

/**
 * The AI SDK model a task runs on, resolved from `RunContext.model`
 * (`{ provider, modelId }`) by the runner's `resolveModel` (see model.ts).
 * The runtime always drives it with `streamText`, so stream-only endpoints
 * (ChatGPT/Codex backend) work as is.
 */
export interface RunModel {
  /** «provider:modelId», for events and logs. */
  id: string;
  languageModel: LanguageModel;
  providerOptions?: Record<string, Record<string, unknown>>;
  maxOutputTokens?: number;
  temperature?: number;
  /** The model reads images (the agent then sees its own captures). */
  vision?: boolean;
}

/**
 * The machine-readable check of an acceptance criterion. The contract's
 * criterion only has `text`; the check comes from a spec the planner wrote
 * in the text (checks.ts, `checkFromText`) or, failing that, from the one
 * the agent declared with `declare_checks`. Either way the RUNTIME runs it.
 */
export type AcceptanceCheck =
  | { kind: 'command'; command: string; timeoutSec?: number }
  | {
      kind: 'http';
      port: number;
      /** Starts with «/». Default «/». */
      path?: string;
      method?: 'GET' | 'HEAD' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
      body?: string;
      contentType?: string;
      /** Exact status; default any 2xx. */
      expectStatus?: number;
      expectBodyIncludes?: string;
    }
  | { kind: 'file'; path: string; pattern?: string }
  | { kind: 'screenshot'; port: number; path?: string; viewport?: 'desktop' | 'mobile' };

export type CheckSource = 'contract' | 'agent';

export type BudgetStop = 'steps' | 'tokens' | 'minutes' | 'global';

/** What the runtime reports through `ctx.emit` (relayed as `imagine.factory.agent`). */
export type RunEvent =
  | { type: 'task.started'; taskId: string; role: RoleId; model: string }
  | { type: 'task.step'; taskId: string; step: number; maxSteps: number }
  | { type: 'task.text'; taskId: string; text: string }
  | { type: 'task.tool.call'; taskId: string; tool: string; input: unknown }
  | { type: 'task.tool.result'; taskId: string; tool: string; ok: boolean; output: unknown }
  | { type: 'task.approval'; taskId: string; kind: string; summary: string; approved: boolean }
  | { type: 'task.question'; taskId: string; question: string; options?: string[] }
  | { type: 'task.budget'; taskId: string; reason: BudgetStop }
  | { type: 'task.evidence'; taskId: string; evidence: Evidence }
  | { type: 'task.checkpoint'; taskId: string; commit: string }
  /**
   * A run of the person's agent CLI («Usa tu agente»): how it was launched
   * and, at the end, its list-price estimate (`costUsd`, paid by their plan,
   * not by Roundtable; Claude Code only).
   */
  | {
      type: 'task.agent';
      taskId: string;
      agent: string;
      model?: string;
      effort?: string;
      resumed: boolean;
      costUsd?: number;
    }
  | {
      type: 'task.finished';
      taskId: string;
      status: TaskResult['status'];
      usage: TaskResult['usage'];
    };
