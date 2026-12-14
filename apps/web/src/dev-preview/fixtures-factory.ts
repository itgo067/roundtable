import { APP_URL } from './fixtures-imagine';

/*
 * DEV-ONLY fixtures of Imagine's factory in the Mesa (docs/imagine.md,
 * «Fábrica: la Mesa»). A realistic run of a team of 8 building a booking app
 * with frontend and backend:
 *   route=/c/demo-imagine-factory        mid-run, re-attached live: the plan
 *     half done, QA failed once (a correction round: Frontend and Backend fix,
 *     QA tests again), evidence (command output, HTTP, a capture), the app
 *     running in «App en vivo», and Backend waiting for an approval to reset
 *     the development database. The stream sends an OLDER revision after the
 *     newest one: the Mesa must ignore it.
 *   route=/c/demo-imagine-factory-spent  the run ended «presupuesto agotado»
 *     (saved as the API saves it, `{ kind: 'factory', state }`)
 * The approval, the raised limit and the live preview answer from here.
 */

const RUN = 'run-factory-1';
const at = Date.UTC(2026, 10, 14, 15, 0, 0);

const SHOT = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="200" viewBox="0 0 320 200"><rect width="320" height="200" fill="#fff"/><rect x="16" y="16" width="140" height="14" rx="3" fill="#1d1b18"/><rect x="16" y="36" width="90" height="8" rx="2" fill="#a8a29a"/><g fill="none" stroke="#e6e1d8"><rect x="16" y="60" width="44" height="22" rx="11"/><rect x="66" y="60" width="44" height="22" rx="11"/><rect x="166" y="60" width="44" height="22" rx="11"/><rect x="216" y="60" width="44" height="22" rx="11"/></g><rect x="116" y="60" width="44" height="22" rx="11" fill="#1d1b18"/><g fill="#f3f0ea"><rect x="16" y="96" width="60" height="22" rx="11"/><rect x="82" y="96" width="60" height="22" rx="11"/><rect x="148" y="96" width="60" height="22" rx="11"/></g><rect x="16" y="140" width="150" height="30" rx="8" fill="#1d1b18"/></svg>`
)}`;

type Ev = { criterionId: string; ok: boolean; kind: string; detail: string; artifact?: string };

function task(
  id: string,
  role: string,
  title: string,
  dependsOn: string[],
  status: string,
  acceptance: Array<[string, string, string]>,
  evidence: Ev[] = [],
  extra: Record<string, unknown> = {}
) {
  return {
    contract: {
      id,
      role,
      title,
      dependsOn,
      inputs: [],
      outputs: [],
      acceptance: acceptance.map(([cid, text, kind]) => ({ id: cid, text, evidence: kind })),
      budget: { maxSteps: 40, maxTokens: 200_000, maxMinutes: 15 },
    },
    status,
    attempts: status === 'pending' ? 0 : 1,
    round: 0,
    evidence: evidence.map((e) => ({ ...e, at })),
    usage: { steps: 0, inputTokens: 0, outputTokens: 0 },
    ...extra,
  };
}

const TEAM = [
  {
    role: 'product',
    reason: 'Convierte el pedido en criterios claros: qué es «reservar» y qué es «confirmar».',
  },
  {
    role: 'architect',
    reason: 'Hay frontend y backend: alguien define el contrato de la API y los datos.',
  },
  {
    role: 'uxui',
    reason: 'La reserva se hace desde el teléfono: hace falta un sistema de diseño legible.',
  },
  { role: 'frontend', reason: 'El calendario de turnos y el formulario de reserva.' },
  { role: 'backend', reason: 'Guarda los turnos y envía el correo de confirmación.' },
  { role: 'qa', reason: 'Prueba la reserva de punta a punta contra la app corriendo.' },
  { role: 'reviewer', reason: 'Revisa el código con otro modelo antes de entregar.' },
  { role: 'auditor', reason: 'Compara el resultado con tu pedido original.' },
];

const QA_FAIL_OUT = `> turnos@0.1.0 test
> vitest run

 ✓ src/calendar.test.ts (6)
 ✓ src/slots.test.ts (4)
 ✗ e2e/booking.test.ts > reserva un turno y recibe la confirmación
   AssertionError: expected 500 to be 201
 Test Files  1 failed | 2 passed (3)
      Tests  1 failed | 10 passed (11)`;

function tasks(withCorrection: boolean, statusOver: Record<string, string> = {}) {
  const s = (id: string, d: string) => statusOver[id] ?? d;
  const out: Record<string, unknown> = {
    req: task(
      'req',
      'product',
      'Requisitos y criterios de aceptación',
      [],
      s('req', 'done'),
      [
        ['req-doc', 'docs/requisitos.md describe reservar, cancelar y confirmar', 'file'],
        ['req-ok', 'Cada requisito tiene un criterio verificable', 'review'],
      ],
      [
        {
          criterionId: 'req-doc',
          ok: true,
          kind: 'file',
          detail: 'docs/requisitos.md · 42 líneas',
        },
        {
          criterionId: 'req-ok',
          ok: true,
          kind: 'review',
          detail: 'Los 7 requisitos se pueden probar.',
        },
      ]
    ),
    arch: task(
      'arch',
      'architect',
      'Arquitectura y contrato de la API',
      ['req'],
      s('arch', 'done'),
      [
        ['api', 'contracts/openapi.yaml define /turnos y /reservas', 'file'],
        ['lint', 'El contrato pasa el linter', 'command'],
      ],
      [
        { criterionId: 'api', ok: true, kind: 'file', detail: 'contracts/openapi.yaml · 4 rutas' },
        {
          criterionId: 'lint',
          ok: true,
          kind: 'command',
          detail:
            '$ npx @redocly/cli lint contracts/openapi.yaml\nWoohoo! Your API description is valid. 🎉',
        },
      ]
    ),
    ds: task(
      'ds',
      'uxui',
      'Sistema de diseño: tokens, tipografía y componentes',
      ['req'],
      s('ds', 'done'),
      [
        ['tokens', 'design/tokens.css declara color, espacio y tipografía', 'file'],
        ['look', 'La dirección visual es sobria y legible en el teléfono', 'review'],
      ],
      [
        {
          criterionId: 'tokens',
          ok: true,
          kind: 'file',
          detail: 'design/tokens.css · 38 variables',
        },
        {
          criterionId: 'look',
          ok: true,
          kind: 'review',
          detail: 'Contraste AA, botones de 44 px.',
        },
      ]
    ),
    fe: task(
      'fe',
      'frontend',
      'Calendario de turnos y formulario de reserva',
      ['arch', 'ds'],
      s('fe', 'done'),
      [
        ['build', 'npm run build sale con 0', 'command'],
        ['shot', 'La pantalla de reserva se ve bien en escritorio y móvil', 'screenshot'],
      ],
      [
        {
          criterionId: 'build',
          ok: true,
          kind: 'command',
          detail:
            '$ npm run build\nvite v6.3.5 building for production...\n✓ 48 modules transformed.\n✓ built in 1.84s',
        },
        {
          criterionId: 'shot',
          ok: true,
          kind: 'screenshot',
          detail: 'Jerarquía clara.',
          artifact: SHOT,
        },
      ]
    ),
    be: task(
      'be',
      'backend',
      'API de turnos y correo de confirmación',
      ['arch'],
      s('be', 'done'),
      [
        ['api-up', 'GET /api/turnos responde 200', 'http'],
        ['tests', 'Las pruebas del servidor pasan', 'command'],
      ],
      [
        {
          criterionId: 'api-up',
          ok: true,
          kind: 'http',
          detail: 'GET /api/turnos → 200 · 18 turnos',
        },
        {
          criterionId: 'tests',
          ok: true,
          kind: 'command',
          detail: '$ npm test -- server\n ✓ server/turnos.test.ts (5)\n Tests  5 passed (5)',
        },
      ]
    ),
    qa: task(
      'qa',
      'qa',
      'Prueba de punta a punta de la reserva',
      ['fe', 'be'],
      s('qa', withCorrection ? 'failed' : 'pending'),
      [
        ['e2e', 'Reservar un turno crea la reserva (201)', 'http'],
        ['tests', 'npm test pasa completo', 'command'],
        ['mobile', 'La reserva funciona en móvil', 'screenshot'],
      ],
      withCorrection
        ? [
            { criterionId: 'e2e', ok: false, kind: 'http', detail: 'POST /api/reservas → 500' },
            { criterionId: 'tests', ok: false, kind: 'command', detail: QA_FAIL_OUT },
            {
              criterionId: 'mobile',
              ok: true,
              kind: 'screenshot',
              detail: 'Se ve bien.',
              artifact: SHOT,
            },
          ]
        : [],
      withCorrection
        ? { supersededBy: 'qa.r1', error: 'La reserva devuelve 500: falta la tabla de reservas.' }
        : {}
    ),
    rev: task(
      'rev',
      'reviewer',
      'Revisión del código',
      ['fe', 'be'],
      s('rev', 'done'),
      [['diff', 'Sin problemas graves en el diff', 'review']],
      [
        {
          criterionId: 'diff',
          ok: true,
          kind: 'review',
          detail: 'Dos sugerencias menores, nada que bloquee.',
        },
      ]
    ),
    audit: task(
      'audit',
      'auditor',
      'Auditoría contra el pedido original',
      [withCorrection ? 'qa.r1' : 'qa', 'rev'],
      s('audit', 'pending'),
      [
        ['asked', 'Se puede reservar un turno', 'review'],
        ['mail', 'Llega la confirmación por correo', 'review'],
      ]
    ),
  };
  if (withCorrection) {
    out['fe.fix1'] = task(
      'fe.fix1',
      'frontend',
      'Corregir: Calendario de turnos y formulario de reserva',
      ['fe'],
      s('fe.fix1', 'running'),
      [
        ['build', 'npm run build sale con 0', 'command'],
        ['shot', 'La pantalla de reserva se ve bien en escritorio y móvil', 'screenshot'],
      ],
      [
        {
          criterionId: 'build',
          ok: true,
          kind: 'command',
          detail: '$ npm run build\n✓ 49 modules transformed.\n✓ built in 1.91s',
        },
      ],
      { round: 1, correctionOf: 'fe' }
    );
    out['be.fix1'] = task(
      'be.fix1',
      'backend',
      'Corregir: API de turnos y correo de confirmación',
      ['be'],
      s('be.fix1', 'awaiting_approval'),
      [
        ['api-up', 'GET /api/turnos responde 200', 'http'],
        ['tests', 'Las pruebas del servidor pasan', 'command'],
      ],
      [],
      { round: 1, correctionOf: 'be' }
    );
    out['qa.r1'] = task(
      'qa.r1',
      'qa',
      'Prueba de punta a punta de la reserva',
      ['fe.fix1', 'be.fix1'],
      s('qa.r1', 'pending'),
      [
        ['e2e', 'Reservar un turno crea la reserva (201)', 'http'],
        ['tests', 'npm test pasa completo', 'command'],
        ['mobile', 'La reserva funciona en móvil', 'screenshot'],
      ],
      [],
      { round: 1, correctionOf: 'qa' }
    );
  }
  return out;
}

function factoryState(over: {
  revision: number;
  status: string;
  withCorrection?: boolean;
  statusOver?: Record<string, string>;
  approvals?: unknown[];
  usage?: Record<string, number>;
  stop?: string | null;
  message?: string;
}) {
  const withCorrection = over.withCorrection ?? true;
  const t = tasks(withCorrection, over.statusOver);
  const order = ['req', 'arch', 'ds', 'fe', 'be', 'qa', 'rev', 'audit'];
  if (withCorrection) order.push('fe.fix1', 'be.fix1', 'qa.r1');
  return {
    v: 1,
    runId: RUN,
    userId: 'u1',
    projectDir: '/home/dev/imagine/turnos-lola/',
    request: 'Una página para reservar turnos en mi peluquería, con confirmación por correo',
    kind: 'webapp',
    status: over.status,
    plan: {
      brief: {
        title: 'Turnos Lola',
        summary: 'Reservas de turnos con confirmación por correo.',
        audience: 'Clientas de la peluquería',
        goals: [],
        outOfScope: [],
      },
      team: TEAM,
      tasks: [],
      approvals: {},
    },
    tasks: t,
    order,
    gate: { status: 'open', rounds: withCorrection ? 1 : 0 },
    approvals: over.approvals ?? [],
    budget: {
      limits: {
        maxTokens: 3_000_000,
        maxCostUsd: 15,
        maxMinutes: 120,
        maxSteps: 1500,
        maxIterations: 80,
        maxCorrectionRounds: 2,
      },
      usage: {
        inputTokens: 980_000,
        outputTokens: 262_000,
        costUsd: 4.1,
        unpricedCalls: 0,
        elapsedMs: 34 * 60_000,
        steps: 410,
        iterations: 14,
        ...over.usage,
      },
      stop: over.stop ?? null,
    },
    ...(over.message ? { message: over.message } : {}),
    startedAt: at,
    updatedAt: at + 34 * 60_000,
    revision: over.revision,
  };
}

const APPROVAL = {
  id: 'be.fix1:destructive:3f9a1c20be',
  kind: 'destructive',
  taskId: 'be.fix1',
  summary: 'Borrar la base de datos de desarrollo y crearla de nuevo con la tabla de reservas.',
  command: 'rm -rf data/dev.sqlite && npm run db:migrate',
  status: 'pending',
  at,
};

const LIVE_STATE = factoryState({ revision: 57, status: 'running', approvals: [APPROVAL] });
/** An older snapshot (before QA ran): arrives late and must be ignored. */
const STALE_STATE = factoryState({
  revision: 41,
  status: 'running',
  withCorrection: false,
  statusOver: { fe: 'running', be: 'running', rev: 'pending' },
});

const REQUEST = 'Hazme una app para reservar turnos en mi peluquería, con confirmación por correo';

function conversation(id: string, reply: Record<string, unknown>, streaming: boolean) {
  return {
    id,
    title: 'Turnos Lola',
    isStreaming: streaming,
    contextCompaction: null,
    messages: [
      { id: `${id}-1`, role: 'user', content: REQUEST, providerId: 'user', modelId: 'user' },
      {
        id: `${id}-2`,
        role: 'assistant',
        providerId: 'imagine',
        modelId: 'imagine-factory',
        ...reply,
      },
    ],
  };
}

const LIVE = conversation('demo-imagine-factory', { content: '' }, true);

const SPENT = conversation(
  'demo-imagine-factory-spent',
  {
    content:
      'Me quedé sin presupuesto antes de terminar. Lo hecho está guardado; si amplías el límite, el equipo sigue desde aquí.',
    // Saved as the API saves it: `{ kind: 'factory', state }`.
    imagine: {
      kind: 'factory',
      state: factoryState({
        revision: 88,
        status: 'budget_exhausted',
        statusOver: { 'fe.fix1': 'done', 'be.fix1': 'pending' },
        usage: { inputTokens: 2_310_000, outputTokens: 690_000, elapsedMs: 96 * 60_000 },
        stop: 'tokens',
        message: 'Presupuesto agotado: se usaron los 3 M tokens del límite.',
      }),
    },
  },
  false
);

export function respondFactory(path: string): unknown {
  const conv = /^\/conversations\/(demo-imagine-factory[a-z-]*)(\?|$)/.exec(path)?.[1];
  if (conv === 'demo-imagine-factory') return LIVE;
  if (conv === 'demo-imagine-factory-spent') return SPENT;
  if (path.startsWith('/imagine/factory/live'))
    return { path: APP_URL, expiresAt: new Date(Date.now() + 60 * 60_000).toISOString() };
  if (/^\/chat\/imagine\/[^/]+\/factory\/(decide|limits|pause|resume|stop)/.test(path))
    return { ok: true };
  return undefined;
}

/** The re-attached run: the newest snapshot, then a late older one; it keeps working. */
export function factoryStream(path: string): Response | null {
  if (!/^\/chat\/stream\/demo-imagine-factory\/live/.test(path)) return null;
  const enc = new TextEncoder();
  const events: Array<[number, Record<string, unknown>]> = [
    [
      40,
      {
        token:
          'El equipo está corrigiendo lo que encontró QA. Backend necesita tu permiso para recrear la base de datos de desarrollo.',
        provider: 'imagine',
        model: 'imagine',
        isFinished: false,
      },
    ],
    [60, { type: 'imagine.factory.state', state: LIVE_STATE }],
    // Frontend (re)starts the dev server: the app's port for «App en vivo».
    [
      60,
      {
        type: 'imagine.factory.agent',
        taskId: 'fe.fix1',
        event: {
          type: 'task.tool.call',
          taskId: 'fe.fix1',
          tool: 'proc_start',
          input: { name: 'web', command: 'npm run dev', port: 5173 },
        },
        state: { ...LIVE_STATE, revision: 58 },
      },
    ],
    [120, { type: 'imagine.factory.task', taskId: 'fe', status: 'running', state: STALE_STATE }],
  ];
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      for (const [delay, ev] of events) {
        await new Promise((r) => setTimeout(r, delay));
        controller.enqueue(enc.encode(`data: ${JSON.stringify(ev)}\n\n`));
      }
    },
  });
  return new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } });
}
