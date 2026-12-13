import type { RoleSpec } from '../types';
import { z } from 'zod';
import type { Message } from '@chat/sdk';
import type { ApprovalKind, EvidenceKind, RoleId, TaskContract } from '../types';
import { ROLE_APPROVAL, ROLE_IDS, ROLE_REGISTRY, isRoleId } from './roles';
import { DEFAULT_LIMITS, TASK_LIMITS, type BudgetLimits } from './budget';
import type { CallUsage, StructuredCall } from './calls';
import { checkFromText } from '../runtime/checks';
import { factoryKindById, kindForPlanner } from '../kinds';
import { PATHS, PORTS } from '../roles/conventions';

/**
 * The planner (design §2, «Planificador» + «Router de roles»): ONE structured
 * model call turns the person's request and the project kind into
 *   - a brief of the project,
 *   - the team: the minimal set of roles, each with the reason it is needed,
 *   - a DAG of task contracts with dependencies and verifiable acceptance
 *     criteria, each naming the evidence it needs.
 * The output is validated (`validatePlan`); on an invalid plan the model gets
 * the list of problems and repairs ONCE, then the planner fails clearly.
 */

/**
 * Room for a whole plan (team, contracts, criteria) plus a reasoning model's
 * thinking. Without it a provider's default (4 096 on some gateways)
 * cuts the plan and the call returns nothing (seen in the first real run).
 */

/**
 * Agent loops resend the whole context on every step, so a task needs far more
 * tokens than one answer (seen live: an architect task died after 4 steps on
 * the planner's 20 k). Floors per phase, never above TASK_LIMITS; the run's
 * own budget still bounds everything.
 */
export const TASK_FLOORS: Record<
  RoleSpec['phase'],
  { maxTokens: number; maxSteps: number; maxMinutes: number }
> = {
  discovery: { maxTokens: 80_000, maxSteps: 20, maxMinutes: 10 },
  design: { maxTokens: 200_000, maxSteps: 35, maxMinutes: 15 },
  build: { maxTokens: 400_000, maxSteps: 80, maxMinutes: 30 },
  verify: { maxTokens: 200_000, maxSteps: 40, maxMinutes: 20 },
  deliver: { maxTokens: 120_000, maxSteps: 30, maxMinutes: 15 },
  operate: { maxTokens: 80_000, maxSteps: 20, maxMinutes: 10 },
};

/** The budget a task actually runs with: the planner's, raised to its phase floor. */
export function taskBudget(t: TaskContract): TaskContract['budget'] {
  const floor = TASK_FLOORS[ROLE_REGISTRY[t.role].phase];
  return {
    maxTokens: Math.min(TASK_LIMITS.maxTokens, Math.max(t.budget.maxTokens, floor.maxTokens)),
    maxSteps: Math.min(TASK_LIMITS.maxSteps, Math.max(t.budget.maxSteps, floor.maxSteps)),
    maxMinutes: Math.min(TASK_LIMITS.maxMinutes, Math.max(t.budget.maxMinutes, floor.maxMinutes)),
  };
}
export const PLANNER_MAX_OUTPUT_TOKENS = 32_000;
export const EVIDENCE_KINDS: readonly EvidenceKind[] = [
  'command',
  'http',
  'screenshot',
  'file',
  'review',
];
const APPROVAL_KINDS: readonly ApprovalKind[] = ['publish', 'deploy', 'destructive', 'secret'];

const RoleEnum = z.enum(ROLE_IDS as [RoleId, ...RoleId[]]);

// Every field is required (nullable where optional): OpenAI's strict JSON
// schema mode rejects optional properties.
const CriterionSchema = z.object({
  id: z.string().min(1),
  text: z.string().min(1),
  evidence: z.enum(EVIDENCE_KINDS as [EvidenceKind, ...EvidenceKind[]]),
});

const TaskSchema = z.object({
  id: z.string().min(1),
  role: RoleEnum,
  title: z.string().min(1),
  dependsOn: z.array(z.string()),
  inputs: z.array(z.string()),
  outputs: z.array(z.string()),
  acceptance: z.array(CriterionSchema),
  budget: z.object({
    maxSteps: z.number(),
    maxTokens: z.number(),
    maxMinutes: z.number(),
  }),
  /** Needs the person's yes before it runs (publish, deploy, destructive). */
  approval: z.enum(APPROVAL_KINDS as [ApprovalKind, ...ApprovalKind[]]).nullable(),
});

export const PlanSchema = z.object({
  brief: z.object({
    title: z.string().min(1),
    summary: z.string().min(1),
    audience: z.string(),
    goals: z.array(z.string()),
    outOfScope: z.array(z.string()),
  }),
  team: z.array(z.object({ role: RoleEnum, reason: z.string().min(1) })),
  tasks: z.array(TaskSchema),
});

export type RawPlan = z.infer<typeof PlanSchema>;

export interface ProjectBrief {
  title: string;
  summary: string;
  audience: string;
  goals: string[];
  outOfScope: string[];
}

export interface FactoryPlan {
  brief: ProjectBrief;
  team: Array<{ role: RoleId; reason: string }>;
  tasks: TaskContract[];
  /** taskId → the approval it needs before running. */
  approvals: Record<string, ApprovalKind>;
}

export interface PlannerInput {
  request: string;
  /** kinds.json id, null when none fits. */
  kind: string | null;
  /** A human description of the kind (name, scope), when known. */
  kindNote?: string;
  limits?: Partial<BudgetLimits>;
  signal: AbortSignal;
}

export class PlanError extends Error {
  constructor(
    message: string,
    readonly problems: string[]
  ) {
    super(message);
    this.name = 'PlanError';
  }
}

/** Raw model output → the plan the orchestrator uses (trimmed, deduplicated). */
export function normalizePlan(raw: RawPlan): FactoryPlan {
  const approvals: Record<string, ApprovalKind> = {};
  const tasks: TaskContract[] = raw.tasks.map((t) => {
    const id = t.id.trim();
    const approval = t.approval ?? ROLE_APPROVAL[t.role] ?? null;
    if (approval) approvals[id] = approval;
    return {
      id,
      role: t.role,
      title: t.title.trim(),
      dependsOn: [...new Set(t.dependsOn.map((d) => d.trim()).filter(Boolean))],
      inputs: t.inputs,
      outputs: t.outputs,
      acceptance: t.acceptance.map((c) => ({
        id: c.id.trim(),
        text: c.text,
        evidence: c.evidence,
      })),
      budget: {
        maxSteps: Math.round(t.budget.maxSteps),
        maxTokens: Math.round(t.budget.maxTokens),
        maxMinutes: t.budget.maxMinutes,
      },
    };
  });
  return {
    brief: { ...raw.brief },
    team: raw.team.map((m) => ({ role: m.role, reason: m.reason })),
    tasks,
    approvals,
  };
}

/** Task ids in an order where every dependency comes first; null on a cycle. */
export function topoOrder(tasks: readonly TaskContract[]): string[] | null {
  const ids = new Set(tasks.map((t) => t.id));
  const indegree = new Map<string, number>();
  const next = new Map<string, string[]>();
  for (const t of tasks) {
    indegree.set(t.id, 0);
    next.set(t.id, []);
  }
  for (const t of tasks)
    for (const d of t.dependsOn) {
      if (!ids.has(d)) continue;
      indegree.set(t.id, (indegree.get(t.id) ?? 0) + 1);
      next.get(d)!.push(t.id);
    }
  const queue = tasks.filter((t) => indegree.get(t.id) === 0).map((t) => t.id);
  const order: string[] = [];
  while (queue.length > 0) {
    const id = queue.shift()!;
    order.push(id);
    for (const m of next.get(id) ?? []) {
      const left = (indegree.get(m) ?? 0) - 1;
      indegree.set(m, left);
      if (left === 0) queue.push(m);
    }
  }
  return order.length === tasks.length ? order : null;
}

/**
 * Every problem of a plan, in plain words (empty = valid): unique ids, known
 * dependencies, no cycles, every role on the team (and no idle team member),
 * independent roles never verifying their own role's work, criteria present,
 * and budgets within the per-task ceilings and the run's token budget.
 */
export function validatePlan(plan: FactoryPlan, limits: Partial<BudgetLimits> = {}): string[] {
  const runLimits = { ...DEFAULT_LIMITS, ...limits };
  const problems: string[] = [];
  if (plan.tasks.length === 0) problems.push('El plan no tiene tareas.');

  const teamRoles = new Set<RoleId>();
  for (const m of plan.team) {
    if (!isRoleId(m.role)) problems.push(`El rol «${String(m.role)}» no existe.`);
    else if (teamRoles.has(m.role))
      problems.push(`El rol «${m.role}» está dos veces en el equipo.`);
    teamRoles.add(m.role);
  }

  const byId = new Map<string, TaskContract>();
  for (const t of plan.tasks) {
    if (!t.id) problems.push('Hay una tarea sin id.');
    if (byId.has(t.id)) problems.push(`La tarea «${t.id}» está repetida.`);
    byId.set(t.id, t);
  }

  const usedRoles = new Set<RoleId>();
  let tokens = 0;
  for (const t of plan.tasks) {
    usedRoles.add(t.role);
    if (!isRoleId(t.role)) problems.push(`La tarea «${t.id}» usa un rol que no existe.`);
    else if (!teamRoles.has(t.role))
      problems.push(`La tarea «${t.id}» es del rol «${t.role}», que no está en el equipo.`);

    for (const d of t.dependsOn) {
      if (d === t.id) problems.push(`La tarea «${t.id}» depende de sí misma.`);
      else if (!byId.has(d)) problems.push(`La tarea «${t.id}» depende de «${d}», que no existe.`);
    }

    if (t.acceptance.length === 0)
      problems.push(`La tarea «${t.id}» no tiene criterios de aceptación.`);
    const criteria = new Set<string>();
    for (const c of t.acceptance) {
      if (criteria.has(c.id)) problems.push(`La tarea «${t.id}» repite el criterio «${c.id}».`);
      criteria.add(c.id);
      if (!EVIDENCE_KINDS.includes(c.evidence))
        problems.push(`El criterio «${c.id}» de «${t.id}» pide una evidencia desconocida.`);
      else if (c.evidence === 'review') {
        if (isRoleId(t.role) && !ROLE_REGISTRY[t.role].independent)
          problems.push(
            `El criterio «${c.id}» de «${t.id}» es review, pero ${t.role} no es un verificador independiente: usa command, http, file o screenshot con su especificación entre backticks.`
          );
      } else if (!checkFromText(c))
        problems.push(
          `El criterio «${c.id}» de «${t.id}» (${c.evidence}) no tiene una especificación ejecutable entre backticks, por ejemplo ${SPEC_EXAMPLES[c.evidence]}.`
        );
    }

    if (isRoleId(t.role) && ROLE_REGISTRY[t.role].independent) {
      const verified = t.dependsOn.map((d) => byId.get(d)).filter((x): x is TaskContract => !!x);
      if (verified.length === 0)
        problems.push(
          `La tarea «${t.id}» (${t.role}) es de verificación y no depende de nada que verificar.`
        );
      for (const v of verified)
        if (v.role === t.role)
          problems.push(
            `La tarea «${t.id}» (${t.role}) verificaría «${v.id}», trabajo de su propio rol.`
          );
    }

    const b = t.budget;
    if (!(b.maxSteps >= 1 && b.maxSteps <= TASK_LIMITS.maxSteps))
      problems.push(`La tarea «${t.id}»: maxSteps debe estar entre 1 y ${TASK_LIMITS.maxSteps}.`);
    if (!(b.maxTokens >= 1_000 && b.maxTokens <= TASK_LIMITS.maxTokens))
      problems.push(
        `La tarea «${t.id}»: maxTokens debe estar entre 1000 y ${TASK_LIMITS.maxTokens}.`
      );
    if (!(b.maxMinutes > 0 && b.maxMinutes <= TASK_LIMITS.maxMinutes))
      problems.push(
        `La tarea «${t.id}»: maxMinutes debe ser mayor que 0 y como mucho ${TASK_LIMITS.maxMinutes}.`
      );
    if (Number.isFinite(b.maxTokens)) tokens += b.maxTokens;
  }

  for (const r of teamRoles)
    if (!usedRoles.has(r)) problems.push(`El rol «${r}» está en el equipo pero no tiene tareas.`);

  // No sum check: tasks get realistic floors when they start (taskBudget) and
  // the project's own budget is the hard stop of the whole run.
  void tokens;
  void runLimits;

  // Cycles only make sense once every dependency exists.
  if (problems.every((p) => !p.includes('depende')) && topoOrder(plan.tasks) === null)
    problems.push('Las dependencias forman un ciclo.');

  return problems;
}

function rolesTable(): string {
  return ROLE_IDS.map((id) => {
    const r = ROLE_REGISTRY[id];
    return `- ${id} (${r.phase}${r.independent ? ', verificador independiente' : ''}): ${r.purpose}`;
  }).join('\n');
}

/** One example of the backtick spec the runtime parses, per evidence kind (runtime/checks.ts). */
export const SPEC_EXAMPLES: Record<Exclude<EvidenceKind, 'review'>, string> = {
  command: '«`cd api && npm test` sale con 0»',
  http: `«\`GET :${PORTS.api}/api/health\` responde 200 con \`ok\`»`,
  file: `«\`${PATHS.tokens}\` contiene \`--color-primary\`»`,
  screenshot: `«captura de \`:${PORTS.web}/\` en móvil»`,
};

export function plannerMessages(input: PlannerInput): Message[] {
  const limits = { ...DEFAULT_LIMITS, ...input.limits };
  const kind = factoryKindById(input.kind);
  const system = [
    "You are the planner of a software factory. You turn a person's request into a plan that a team of agents executes inside the person's own computer. The goal is a polished, distinctive, production-quality app (frontend and backend connected when it needs both), never a plain or generic one.",
    '',
    '## Roles (use only the ones this project needs)',
    rolesTable(),
    '',
    '## Team',
    '- The minimal team: each role with the concrete reason it is needed. A landing page needs no data, backend or devops; an API service has no uxui or frontend. Every team role has at least one task and every task belongs to a team role.',
    '- A project with a user interface has uxui and frontend, and the frontend task depends on the uxui task: the design system comes before any UI code.',
    '- Close the plan with an auditor task that depends on the final work.',
    '',
    '## Flow (a DAG; tasks that do not depend on each other run in parallel)',
    '1. Discovery: product writes docs/product.md (requirements too when the scope is large).',
    `2. Contracts, in parallel: architect writes ${PATHS.openapi} FIRST, then the scaffold and ${PATHS.decisions}; uxui writes ${PATHS.designSystem} and ${PATHS.tokens}; data writes the schema when there is one.`,
    '3. Build, in parallel against the contracts: backend depends on the architect (and data); frontend depends on the architect and uxui, NOT on backend. Neither waits for the other.',
    '4. Verification: qa, security, performance and reviewer depend on the builders they verify, never on their own role.',
    '5. Delivery (devops, docs, release) after verification; the auditor last, against the original request.',
    '',
    "## Project conventions (repeat in a task's inputs whatever that task must follow)",
    `- Layout: ${PATHS.web}/ frontend (Vite + React + TS), ${PATHS.api}/ backend (Node + TS), ${PATHS.openapi}, ${PATHS.designSystem}, ${PATHS.tokens}, ${PATHS.decisions}, ${PATHS.e2e}/ for Playwright.`,
    `- Ports: web ${PORTS.web}, API ${PORTS.api} (any port 1024–65535 can be previewed). Servers listen on 0.0.0.0.`,
    `- The live preview shows the web port under a path prefix, without WebSockets: Vite \`base: './'\`, the BUILT app served by \`vite preview --port ${PORTS.web}\`, relative URLs (\`fetch('api/items')\`), hash routing, and \`/api\` proxied by Vite to port ${PORTS.api}.`,
    '',
    "## Acceptance criteria (the runtime checks them itself; the agent's word never counts)",
    '- Every criterion of kind command, http, file or screenshot carries its spec inside backticks, in exactly one of these forms (commands run from the project root):',
    `  - command: ${SPEC_EXAMPLES.command}. A command that proves something (build, tests, lint); never echo, true or «|| true».`,
    `  - http: ${SPEC_EXAMPLES.http}. Method optional; «responde <status>» sets the status; a second backtick span is text the body must contain.`,
    `  - file: ${SPEC_EXAMPLES.file}. A relative path, then optionally the text it must contain.`,
    `  - screenshot: ${SPEC_EXAMPLES.screenshot}. «móvil» captures 390×844, otherwise 1280×800; an independent visual verifier grades it with a strict design rubric.`,
    "- review criteria only on tasks of independent verifiers (qa, security, performance, reviewer, auditor); a builder's criteria are always runnable.",
    `- Minimums: uxui → file checks of ${PATHS.designSystem} (\`## Direction\`) and ${PATHS.tokens} (\`--color-primary\`, \`prefers-color-scheme: dark\`); frontend → its build command, \`GET :${PORTS.web}/\`, and captures of the main screens on desktop AND mobile; backend → its tests and \`GET :${PORTS.api}/api/health\`; qa → \`npx playwright test\` sale con 0.`,
    '',
    '## Budgets and approvals',
    `- Per task: maxSteps ≤ ${TASK_LIMITS.maxSteps}, maxTokens between 1000 and ${TASK_LIMITS.maxTokens}, maxMinutes ≤ ${TASK_LIMITS.maxMinutes}. The sum of maxTokens is at most ${limits.maxTokens}. Give UI and API builders generous budgets and discovery tasks small ones.`,
    '- approval: "publish", "deploy", "destructive" or "secret" when the task publishes, deploys, deletes data or uses secrets; null otherwise. Publishing always needs approval.',
    '',
    'Write titles, criteria prose and the brief in the language of the request (neutral «tú» in Spanish). Never translate what is inside backticks.',
  ].join('\n');
  const user = [
    `Pedido: ${input.request}`,
    `Tipo de proyecto: ${input.kind ?? 'sin tipo definido'}${input.kindNote ? ` (${input.kindNote})` : ''}`,
    ...(kind ? ['', kindForPlanner(kind)] : []),
  ].join('\n');
  return [
    { role: 'system', content: system },
    { role: 'user', content: user },
  ];
}

export interface PlanOutcome {
  plan: FactoryPlan;
  usage: CallUsage[];
  /** True when the first plan was invalid and the repair fixed it. */
  repaired: boolean;
}

/** One planning call, validated; one repair on an invalid plan; then a clear failure. */
export async function planProject(input: PlannerInput, call: StructuredCall): Promise<PlanOutcome> {
  const messages = plannerMessages(input);
  const usage: CallUsage[] = [];
  const first = await call({
    messages,
    schema: PlanSchema,
    signal: input.signal,
    maxTokens: PLANNER_MAX_OUTPUT_TOKENS,
  });
  usage.push(first.usage);
  const plan = normalizePlan(first.object);
  const problems = validatePlan(plan, input.limits);
  if (problems.length === 0) return { plan, usage, repaired: false };

  const repair = await call({
    messages: [
      ...messages,
      { role: 'assistant', content: JSON.stringify(first.object) },
      {
        role: 'user',
        content: `El plan tiene estos problemas:\n${problems.map((p) => `- ${p}`).join('\n')}\nDevuelve el plan completo corregido.`,
      },
    ],
    schema: PlanSchema,
    signal: input.signal,
    maxTokens: PLANNER_MAX_OUTPUT_TOKENS,
  });
  usage.push(repair.usage);
  const fixed = normalizePlan(repair.object);
  const left = validatePlan(fixed, input.limits);
  if (left.length === 0) return { plan: fixed, usage, repaired: true };
  throw new PlanError(
    `No pude armar un plan válido para tu pedido (${left.length} ${left.length === 1 ? 'problema' : 'problemas'} tras corregirlo una vez). Prueba a describirlo con más detalle o a acotarlo.`,
    left
  );
}
