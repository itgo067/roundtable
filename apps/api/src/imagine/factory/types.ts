import type { ComputerClient } from '../../lib/computer/client';

/*
 * Shared contracts of the Imagine factory (openspec/changes/imagine-factory/
 * design.md §3). The block between the markers is copied byte for byte from
 * the design so the runtime (phase 1a) and the orchestrator (phase 1b) agree.
 * `ToolId`, `RunContext` and `ApprovalRequest` are named by the design but not
 * spelled out there; they follow it below.
 */

// --- design §3 (verbatim) ---------------------------------------------------
export type RoleId =
  | 'product'
  | 'requirements'
  | 'research'
  | 'architect'
  | 'uxui'
  | 'data'
  | 'backend'
  | 'frontend'
  | 'native'
  | 'integrations'
  | 'qa'
  | 'security'
  | 'performance'
  | 'reviewer'
  | 'devops'
  | 'docs'
  | 'release'
  | 'auditor';

export interface RoleSpec {
  id: RoleId;
  phase: 'discovery' | 'design' | 'build' | 'verify' | 'deliver' | 'operate';
  /** Herramientas que puede usar (permisos por rol). */
  tools: ToolId[];
  /** Verificador independiente: nunca el mismo modelo que construyó. */
  independent?: boolean;
  /** Tier de modelo sugerido para el router de modelos. */
  tier: 'light' | 'advanced';
}

export interface TaskContract {
  id: string;
  role: RoleId;
  title: string;
  /** Qué recibe: ids de tareas de las que depende y artefactos. */
  dependsOn: string[];
  inputs: string[];
  /** Qué entrega (archivos, contrato OpenAPI, esquema, informe). */
  outputs: string[];
  /** Criterios verificables; cada uno exige un tipo de evidencia. */
  acceptance: Array<{ id: string; text: string; evidence: EvidenceKind }>;
  /** Límites propios (pasos, tokens, minutos). */
  budget: { maxSteps: number; maxTokens: number; maxMinutes: number };
}

export type EvidenceKind =
  | 'command' // un comando sale con 0 (build, test, lint)
  | 'http' // un endpoint del preview responde lo esperado
  | 'screenshot' // captura del preview revisada por un verificador visual
  | 'file' // existe y cumple un patrón
  | 'review'; // aprobado por un rol independiente

export interface Evidence {
  criterionId: string;
  ok: boolean;
  kind: EvidenceKind;
  detail: string; // salida recortada, código HTTP, veredicto
  artifact?: string; // ruta de captura o log en la computadora
  at: number;
}

export interface TaskResult {
  taskId: string;
  status: 'done' | 'failed' | 'blocked';
  evidence: Evidence[];
  checkpoint?: string; // commit git
  summary: string;
  usage: { steps: number; inputTokens: number; outputTokens: number };
}

/** Lo único que el orquestador sabe de cómo se ejecuta una tarea. */
export interface AgentRunner {
  run(task: TaskContract, ctx: RunContext): Promise<TaskResult>;
}
// --- end of design §3 --------------------------------------------------------

/** The runtime's tools (design §2). */
export type ToolId =
  | 'fs_read'
  | 'fs_write'
  | 'fs_edit'
  | 'fs_list'
  | 'exec'
  | 'proc_start'
  | 'proc_stop'
  | 'proc_logs'
  | 'git_checkpoint'
  | 'git_diff'
  | 'preview_fetch'
  | 'preview_screenshot'
  | 'ask_human';

/** What needs a person's yes before it happens (design §1, «Humano en lo crítico»). */
export type ApprovalKind = 'publish' | 'deploy' | 'destructive' | 'secret';

export interface ApprovalRequest {
  kind: ApprovalKind;
  taskId: string;
  /** One human line: what will happen if the person says yes. */
  summary: string;
  /** The exact command or target, when there is one. */
  command?: string;
}

/** What a task runs with (design §3, `RunContext`). */
export interface RunContext {
  userId: string;
  /** `/home/dev/imagine/<slug>/` on the user's computer. */
  projectDir: string;
  computer: ComputerClient;
  /** The model chosen for the task's role. */
  model: { provider: string; modelId: string; effort?: string; variant?: string };
  signal: AbortSignal;
  emit: (event: { type: string; [key: string]: unknown }) => void;
  /**
   * Resolves true only when the person already approved this exact request.
   * Otherwise it records the request and resolves false: the task must not
   * act and should end `blocked`; the run then waits for the approval.
   */
  approve: (request: ApprovalRequest) => Promise<boolean>;
  budgetLeft: () => { tokens: number; minutes: number; steps: number };
}
