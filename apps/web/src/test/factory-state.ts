/** Raw `FactoryState` builders for the factory UI tests. */

type Raw = Record<string, unknown>;

export function rawTask(
  id: string,
  role: string,
  dependsOn: string[],
  status: string,
  extra: Raw = {}
): Raw {
  return {
    contract: {
      id,
      role,
      title: `T ${id}`,
      dependsOn,
      inputs: [],
      outputs: [],
      acceptance: [{ id: 'c1', text: `criterion of ${id}`, evidence: 'command' }],
      budget: { maxSteps: 1, maxTokens: 1, maxMinutes: 1 },
    },
    status,
    attempts: 1,
    round: 0,
    evidence: [],
    usage: { steps: 0, inputTokens: 0, outputTokens: 0 },
    ...extra,
  };
}

/** requirements → architecture → frontend | backend → qa (failed, corrected) + review → release. */
export function rawState(over: Raw = {}): Raw {
  const tasks: Raw = {
    req: rawTask('req', 'product', [], 'done'),
    arch: rawTask('arch', 'architect', ['req'], 'done'),
    fe: rawTask('fe', 'frontend', ['arch'], 'done'),
    be: rawTask('be', 'backend', ['arch'], 'done'),
    qa: rawTask('qa', 'qa', ['fe', 'be'], 'failed', { supersededBy: 'qa.r1' }),
    rev: rawTask('rev', 'reviewer', ['fe', 'be'], 'done'),
    ship: rawTask('ship', 'release', ['qa.r1', 'rev'], 'awaiting_approval'),
    'fe.fix1': rawTask('fe.fix1', 'frontend', ['fe'], 'running', {
      round: 1,
      correctionOf: 'fe',
    }),
    'qa.r1': rawTask('qa.r1', 'qa', ['fe.fix1', 'be'], 'pending', {
      round: 1,
      correctionOf: 'qa',
    }),
  };
  return {
    v: 1,
    runId: 'run-1',
    userId: 'u1',
    projectDir: '/home/dev/imagine/turnos-lola/',
    request: 'Turnos',
    kind: null,
    status: 'running',
    plan: {
      brief: { title: 'Turnos Lola', summary: '', audience: '', goals: [], outOfScope: [] },
      team: [
        { role: 'product', reason: 'Define qué es terminado.' },
        { role: 'architect', reason: 'Contratos.' },
        { role: 'frontend', reason: 'La interfaz.' },
        { role: 'backend', reason: 'La API.' },
        { role: 'qa', reason: 'Prueba de punta a punta.' },
        { role: 'reviewer', reason: 'Revisa el código.' },
        { role: 'release', reason: 'Publica.' },
      ],
      tasks: [],
      approvals: {},
    },
    tasks,
    order: ['req', 'arch', 'fe', 'be', 'qa', 'rev', 'ship', 'fe.fix1', 'qa.r1'],
    gate: { status: 'open', rounds: 1 },
    approvals: [
      {
        id: 'ship:publish:abc',
        kind: 'publish',
        taskId: 'ship',
        summary: 'Publicar la app en turnos-lola.r8e.org',
        status: 'pending',
        at: 1,
      },
    ],
    budget: {
      limits: { maxTokens: 1_000_000, maxCostUsd: 15, maxMinutes: 100 },
      usage: { inputTokens: 300_000, outputTokens: 100_000, elapsedMs: 50 * 60_000, costUsd: 1 },
      stop: null,
    },
    preview: { port: 5173 },
    startedAt: 0,
    updatedAt: 0,
    revision: 10,
    ...over,
  };
}
