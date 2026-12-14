/*
 * DEV-ONLY Imagine fixtures for the preview (design system ImagineEntrada /
 * ImagineEquipo / ImagineConstruyendo / ImaginePublicado). The generated app
 * is a data: URL so the sandboxed frame renders without an API.
 *   route=/c/demo-imagine        Te necesita: the publish approval (v3 replaces v2)
 *   route=/c/demo-imagine-pub    Publicado + GitHub + the receipt
 *   route=/c/demo-imagine-fail   Falló: Construye in danger, the failure card
 *   route=/c/demo-imagine-ask    a single reply suggesting «¿Lo construyo con Imagine?»
 *   scenario=live-imagine&route=/c/demo-imagine-live  the team working (holds
 *     with Construye at work on v3; `&hold=review`: Revisa sent 2 changes back;
 *     `&hold=plan` stops while planning; `&hold=ask`: Planifica asks the name
 *     with options in the composer, «Te necesita»)
 * Imagine v1.1 on the same routes: demo-imagine shows Revisa's checklist with
 * a claim to fix and one unverified, «3 supuestos» under the Plan, «Decidí
 * por ti» and «Solo preguntar»; demo-imagine-pub «Todo verificado»; the live
 * run's working seat says «… · 42 s».
 * Run vite with VITE_IMAGINE_ENABLED=true to see the mode in «Modo».
 */

const CHECKS_NEEDS = [
  {
    id: 'static',
    passed: false,
    claims: [
      {
        id: 'js-syntax',
        title: 'El JavaScript no tiene errores de sintaxis',
        passed: true,
        detail: '',
        must: true,
      },
      {
        id: 'imports',
        title: 'Los import apuntan a archivos del proyecto o a CDN permitidos',
        passed: true,
        detail: '',
        must: true,
      },
      {
        id: 'storage',
        title: 'No depende de almacenamiento que el entorno bloquea',
        passed: true,
        detail: '',
        must: true,
      },
      { id: 'viewport', title: 'Se adapta al móvil (meta viewport)', passed: true, detail: '' },
      {
        id: 'img-alt',
        title: 'Las imágenes tienen texto alternativo',
        passed: false,
        detail: 'index.html: <img src="logo.svg"> sin alt.',
      },
    ],
    unknowns: [],
    note: '',
  },
  {
    id: 'tokens',
    passed: true,
    claims: [
      {
        id: 'vars-defined',
        title: 'Cada var(--…) que usa el CSS está declarada',
        passed: true,
        detail: '',
      },
    ],
    unknowns: [],
    note: '',
    score: 0.86,
  },
  {
    id: 'runtime',
    passed: false,
    claims: [],
    unknowns: ['No se pudo observar en ejecución'],
    note: '',
  },
  {
    id: 'review',
    passed: true,
    claims: [
      { id: 'does-what-asked', title: 'Hace lo que pediste', passed: true, detail: '' },
      { id: 'phone-layout', title: 'Funciona en un teléfono de 390 px', passed: true, detail: '' },
    ],
    unknowns: [],
    note: '',
  },
];

const CHECKS_GOOD = CHECKS_NEEDS.map((c) => ({
  ...c,
  passed: true,
  unknowns: [],
  claims:
    c.id === 'runtime'
      ? [
          { id: 'no-errors', title: 'Corre sin errores de JavaScript', passed: true, detail: '' },
          {
            id: 'no-overflow',
            title: 'No se desborda a lo ancho (390px)',
            passed: true,
            detail: '',
          },
        ]
      : c.claims.map((x) => ({ ...x, passed: true, detail: '' })),
}));

const ASSUMPTIONS = [
  { role: 'plan', text: 'Horario: martes a sábado, de 9:00 a 18:00', severity: 'high' },
  { role: 'design', text: 'Turnos de 30 minutos', severity: 'low' },
  {
    role: 'build',
    text: 'La confirmación se muestra en pantalla (sin correo: no hay servidor)',
    severity: 'high',
  },
];

const DECISIONS = [
  {
    role: 'design',
    question: '¿Qué estilo prefieres?',
    choice: 'Claro y sobrio',
    why: 'Es lo más legible para reservar desde el teléfono.',
    options: ['Claro y sobrio', 'Oscuro elegante', 'Colorido'],
    at: 1,
  },
];

const APP = `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>
body{margin:0;font:15px/1.4 system-ui,-apple-system,Segoe UI,sans-serif;color:#1d1b18;background:#fff}
main{padding:18px;display:grid;gap:12px}h1{margin:0;font-size:20px;letter-spacing:-.02em}p{margin:0;color:#5c5852;font-size:13px}
.row{display:flex;flex-wrap:wrap;gap:6px}.row span{font-size:12px;padding:6px 10px;border:1px solid #e6e1d8;border-radius:999px}
.on{background:#1d1b18;color:#fff;border-color:#1d1b18!important}.x{opacity:.5;text-decoration:line-through}
button{justify-self:start;font:600 13px system-ui;padding:9px 14px;border:0;border-radius:8px;background:#1d1b18;color:#fff}
</style></head><body><main><div><h1>Peluquería Lola</h1><p>Reserva tu turno</p></div>
<div class="row"><span>Lun 16</span><span class="on">Mar 17</span><span>Mié 18</span><span>Jue 19</span><span>Vie 20</span></div>
<div class="row"><span class="x">09:00</span><span>09:30</span><span class="x">10:00</span><span class="on">10:30</span><span>11:00</span><span class="x">11:30</span><span>12:00</span><span>15:00</span></div>
<button>Reservar mar 17 · 10:30</button></main></body></html>`;

export const APP_URL = `data:text/html;charset=utf-8,${encodeURIComponent(APP)}`;

const REQUEST =
  'Hazme una página para reservar turnos en mi peluquería, con confirmación por correo';

const PLAN = [
  'Calendario de la semana',
  'Turnos libres por día',
  'Formulario de reserva',
  'Confirmación en pantalla',
  'Panel para la dueña',
  'Prueba en móvil y escritorio',
];

const MODELS = {
  plan: { provider: 'anthropic', modelId: 'claude-sonnet-4-5' },
  design: { provider: 'google', modelId: 'gemini-3-pro' },
  build: { provider: 'anthropic', modelId: 'claude-sonnet-4-5' },
  review: { provider: 'openai', modelId: 'gpt-5.6' },
  publish: { provider: 'deepseek', modelId: 'deepseek-v4.1-flash' },
} as const;

type Role = keyof typeof MODELS;
const LINES: Record<Role, string> = {
  plan: 'Plan de 6 pasos',
  design: 'Paleta, tipografía y 3 pantallas',
  build: 'Calendario y confirmación por correo',
  review: 'Prueba en móvil y escritorio',
  publish: 'turnos-lola.r8e.org',
};

const FILES = [
  'index.html',
  'styles.css',
  'app.js',
  'calendar.js',
  'booking.js',
  'admin.html',
  'admin.js',
  'data.json',
  'icons.svg',
  'manifest.webmanifest',
  'README.md',
  'favicon.svg',
].map((path, i) => ({ path, size: 1200 + i * 310 }));

function team(status: Partial<Record<Role, string>>, lines: Partial<Record<Role, string>> = {}) {
  return (Object.keys(MODELS) as Role[]).map((role) => ({
    role,
    status: status[role] ?? 'wait',
    line: lines[role] ?? LINES[role],
    ...(status[role] && status[role] !== 'wait' ? { model: MODELS[role] } : {}),
  }));
}

function state(over: Record<string, unknown>) {
  return {
    projectId: 'p-need',
    title: 'Turnos Lola',
    slug: 'turnos-lola',
    phase: 'done',
    team: team({ plan: 'done', design: 'done', build: 'done', review: 'done', publish: 'done' }),
    plan: PLAN.map((text) => ({ text, status: 'done' })),
    reviewRounds: 1,
    returned: 2,
    version: 3,
    change: { role: 'build', text: 'Cambió el calendario', at: 1 },
    files: FILES,
    followUps: [],
    question: null,
    answers: [],
    kind: 'form',
    selfRepaired: false,
    decideForMe: false,
    decisions: [],
    assumptions: [],
    checks: [],
    good: null,
    unverified: [],
    awaiting: null,
    notWorkingStreak: 0,
    startedAt: 0,
    durationMs: 6 * 60 * 1000 + 12_000,
    publish: { status: 'pending', version: 3 },
    ...over,
  };
}

const RECEIPT = {
  models: [
    {
      provider: 'anthropic',
      modelId: 'claude-sonnet-4-5',
      inputTokens: 48210,
      outputTokens: 21876,
      costUsd: 0.4729,
    },
    {
      provider: 'google',
      modelId: 'gemini-3-pro',
      inputTokens: 3120,
      outputTokens: 640,
      costUsd: 0.0103,
    },
    {
      provider: 'openai',
      modelId: 'gpt-5.6',
      inputTokens: 30512,
      outputTokens: 1210,
      costUsd: 0.0502,
    },
    {
      provider: 'deepseek',
      modelId: 'deepseek-v4.1-flash',
      inputTokens: 2410,
      outputTokens: 180,
      costUsd: 0.0004,
    },
  ],
  inputTokens: 84252,
  outputTokens: 23906,
  costUsd: 0.5338,
  durationMs: 6 * 60 * 1000 + 12_000,
};

function conversation(id: string, title: string, reply: Record<string, unknown>) {
  return {
    id,
    title,
    isStreaming: false,
    contextCompaction: null,
    messages: [
      { id: `${id}-1`, role: 'user', content: REQUEST, providerId: 'user', modelId: 'user' },
      {
        id: '0b7c2e7a-1d7e-4a51-9a3f-6a3b1c0d9e01',
        role: 'assistant',
        providerId: 'imagine',
        modelId: 'imagine',
        receipt: RECEIPT,
        ...reply,
      },
    ],
  };
}

const NEEDS = conversation('demo-imagine', 'Turnos Lola', {
  content:
    'La página está lista y probada en móvil y escritorio. Para publicarla necesito tu permiso. Supuse 3 cosas sin preguntarte (están en el Plan). No pude verificar: no se pudo observar en ejecución.',
  imagine: state({
    checks: CHECKS_NEEDS,
    good: false,
    selfRepaired: true,
    unverified: ['No se pudo observar en ejecución'],
    assumptions: ASSUMPTIONS,
    decideForMe: true,
    decisions: DECISIONS,
  }),
});

const PUBLISHED = conversation('demo-imagine-pub', 'Turnos Lola', {
  content:
    'Listo: tu página de reservas está publicada. Tiene calendario de turnos, confirmación en pantalla y un panel para ti. Si quieres cambios, dímelo aquí y publico una versión nueva.',
  imagine: state({
    projectId: 'p-pub',
    publish: { status: 'published', version: 3, url: 'https://turnos-lola.r8e.org/' },
    checks: CHECKS_GOOD,
    good: true,
    assumptions: ASSUMPTIONS.slice(0, 1),
  }),
});

const FAILED = conversation('demo-imagine-fail', 'Turnos Lola', {
  content:
    'Construye no pudo completar su paso. La versión 2 sigue en la vista previa; reintenta o pídeme otro enfoque.',
  imagine: state({
    projectId: 'p-fail',
    phase: 'failed',
    version: 2,
    publish: null,
    team: team(
      { plan: 'done', design: 'done', build: 'fail' },
      { build: 'No pudo completar su paso' }
    ),
    plan: PLAN.map((text, i) => ({
      text,
      status: i < 2 ? 'done' : i === 2 ? 'in_progress' : 'pending',
    })),
    error: 'Los archivos no cumplen los límites del proyecto (calendar.js).',
  }),
});

const ASK = {
  id: 'demo-imagine-ask',
  title: 'Página de reservas',
  isStreaming: false,
  contextCompaction: null,
  messages: [
    { id: 'ia1', role: 'user', content: REQUEST, providerId: 'user', modelId: 'user' },
    {
      id: 'ia2',
      role: 'assistant',
      content:
        'Puedo ayudarte a pensarla aquí, pero esto parece una app: un equipo de agentes puede construirla, probarla y publicarla.',
      providerId: 'anthropic',
      modelId: 'claude-sonnet-4-5',
      toolCalls: [
        {
          name: 'suggest_mode',
          args: {
            mode: 'imagine',
            reason: 'Parece una app: un equipo de agentes la construye, la prueba y la publica',
          },
          result: { ok: true },
        },
      ],
    },
  ],
};

const LIVE = {
  id: 'demo-imagine-live',
  title: 'Turnos Lola',
  isStreaming: true,
  contextCompaction: null,
  messages: [
    { id: 'il1', role: 'user', content: REQUEST, providerId: 'user', modelId: 'user' },
    { id: 'il2', role: 'assistant', content: '', providerId: 'imagine', modelId: 'imagine' },
  ],
};

function project(id: string, published: number | null) {
  return {
    id,
    title: 'Turnos Lola',
    slug: 'turnos-lola',
    published:
      published === null
        ? null
        : {
            version: published,
            at: new Date(Date.now() - 60_000).toISOString(),
            url: 'https://turnos-lola.r8e.org/',
            path: '/s/turnos-lola/',
            label: 'turnos-lola.r8e.org',
          },
    versions: [
      { n: 3, change: 'Calendario por semana', size: 18400, files: 12, createdAt: '' },
      { n: 2, change: 'Confirmación en pantalla', size: 16100, files: 11, createdAt: '' },
      { n: 1, change: 'Primera versión', size: 9800, files: 7, createdAt: '' },
    ],
    latest: 3,
    domain: 'r8e.org',
    preview: { n: 3, path: APP_URL },
    decideForMe: id === 'p-need',
    asks: [
      {
        q: '¿Dónde quedan guardados los turnos?',
        a: 'En la memoria de la página mientras está abierta: no hay servidor, así que al recargar se vacían. Para guardarlos de verdad hace falta un backend (v2).',
        at: '',
      },
    ],
  };
}

export function respondImagine(path: string): unknown {
  if (path.startsWith('/imagine/usage')) return { runtime: 'static', resources: null };
  const m = /^\/imagine\/projects\/([^/?]+)/.exec(path);
  if (m) return project(m[1]!, m[1] === 'p-need' ? 2 : m[1] === 'p-pub' ? 3 : null);
  const conv = /^\/conversations\/(demo-imagine[a-z-]*)(\?|$)/.exec(path)?.[1];
  if (conv === 'demo-imagine-pub') return PUBLISHED;
  if (conv === 'demo-imagine-fail') return FAILED;
  if (conv === 'demo-imagine-ask') return ASK;
  if (conv === 'demo-imagine-live') return LIVE;
  if (conv === 'demo-imagine') return NEEDS;
  if (/^\/chat\/imagine\/[^/]+\/queue/.test(path)) return { queued: true };
  return undefined;
}

/** The team at work, as the API streams it (each event carries the whole state). */
function liveEvents(hold: string | null): Array<[number, Record<string, unknown>]> {
  const at = Date.now();
  const out: Array<[number, Record<string, unknown>]> = [];
  const plan = (doneUpTo: number) =>
    PLAN.map((text, i) => ({
      text,
      status: i < doneUpTo ? 'done' : i === doneUpTo ? 'in_progress' : 'pending',
    }));
  const snap = (over: Record<string, unknown>) =>
    state({
      projectId: 'p-live',
      phase: 'plan',
      publish: null,
      reviewRounds: 0,
      returned: 0,
      version: null,
      change: null,
      startedAt: at - 68_000,
      durationMs: 68_000,
      ...over,
    });
  out.push([
    60,
    {
      type: 'imagine.member',
      role: 'plan',
      status: 'run',
      state: snap({ team: team({ plan: 'run' }, { plan: 'Leyendo tu pedido' }), plan: [] }),
    },
  ]);
  if (hold === 'plan') return out;
  if (hold === 'ask') {
    out.push([
      300,
      {
        type: 'imagine.ask',
        role: 'plan',
        state: snap({
          durationMs: 9_000,
          team: team({ plan: 'run' }, { plan: 'Te hace una pregunta' }),
          plan: [],
          question: {
            role: 'plan',
            text: '¿Cómo se llama la peluquería? Va en el título y en la dirección.',
            options: ['Peluquería Lola', 'Lola Estilistas', 'Estudio Lola'],
            multi: false,
            at,
          },
        }),
      },
    ]);
    return out;
  }
  out.push([
    300,
    {
      token:
        'Voy con un equipo: planificamos, diseñamos, construimos y lo probamos antes de publicarlo. Ya puedes ver la vista previa en vivo; si algo no te gusta, dímelo aquí mientras trabajamos.',
      provider: 'imagine',
      model: 'imagine',
      isFinished: false,
    },
  ]);
  out.push([
    200,
    {
      type: 'imagine.member',
      role: 'design',
      status: 'run',
      state: snap({ phase: 'design', team: team({ plan: 'done', design: 'run' }), plan: plan(0) }),
    },
  ]);
  out.push([
    200,
    {
      type: 'imagine.preview',
      version: 2,
      state: snap({
        phase: 'review',
        version: 2,
        team: team({ plan: 'done', design: 'done', build: 'done', review: 'run' }),
        plan: plan(3),
        change: { role: 'build', text: 'Cambió el calendario', at: at - 4_000 },
      }),
    },
  ]);
  out.push([
    200,
    {
      type: 'imagine.member',
      role: 'build',
      status: 'run',
      state: snap({
        phase: 'build',
        version: 3,
        reviewRounds: hold === 'review' ? 1 : 0,
        returned: hold === 'review' ? 2 : 0,
        durationMs: 80_000,
        team: team(
          { plan: 'done', design: 'done', build: 'run' },
          { build: 'Calendario y confirmación por correo' }
        ).map((s) => (s.role === 'build' ? { ...s, since: 38_000 } : s)),
        plan: plan(3),
        change: { role: 'build', text: 'Cambió el calendario', at: at - 4_000 },
        followUps: [{ text: 'Que los domingos no se pueda reservar', at, takenBy: null }],
      }),
    },
  ]);
  return out;
}

export function liveImagineStream(hold: string | null): Response {
  const enc = new TextEncoder();
  const events = liveEvents(hold);
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      for (const [delay, ev] of events) {
        await new Promise((r) => setTimeout(r, delay));
        controller.enqueue(enc.encode(`data: ${JSON.stringify(ev)}\n\n`));
      }
      // The team keeps working: the stream stays open.
    },
  });
  return new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } });
}
