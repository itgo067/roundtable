/**
 * Agent runtime of the software factory (phase 1a, docs/imagine.md
 * «Fábrica: runtime»). The orchestrator needs `createAgentRunner` (with
 * `poolModelResolver(pool)`) and, for the evaluator's `loadImage`,
 * `screenshotLoader(computer, userId)`.
 */
export { createAgentRunner, RUNTIME_RULES, taskBrief, type AgentRunnerOptions } from './runner';
export { createFactoryTools, factoryToolTimeoutMs, RUNTIME_TOOLS } from './tools';
export {
  createProjectOps,
  OpsError,
  VIEWPORTS,
  type ProjectOps,
  type ProcStatus,
} from './project-ops';
export { checkCriterion, collectEvidence } from './evidence';
export { checkFromText, isTrivialCommand, resolveChecks, type ResolvedCheck } from './checks';
export { classifyCommand, isSecretPath, type SensitiveMatch } from './policy';
export { FACTORY_ROOT, PathError, isProjectDir, projectDirFor, resolveInProject } from './paths';
export { poolModelResolver, runModelFromSelected } from './model';
export { isScreenshotPath, loadScreenshot, screenshotLoader } from './screenshots';
export type { AcceptanceCheck, BudgetStop, CheckSource, RunEvent, RunModel } from './contracts';
