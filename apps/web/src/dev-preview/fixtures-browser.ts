/*
 * DEV-ONLY browser agent fixtures for the preview (design system ProximaFase,
 * «Agente con navegador»). The captures are of a fake local store page.
 *   scenario=live-browser&route=/c/demo-browser-live            working: «Paso 4 de 7»
 *   scenario=live-browser&route=/c/demo-browser-live&hold=needs  Te necesita: pay 89,90 USD
 *   route=/c/demo-browser                                        done: collapsed + result card
 *   route=/c/demo-browser-fail                                   the site blocked the browser
 */
import { SHOT_CART, SHOT_CHECKOUT } from './fixtures-browser-shots';

const REQUEST =
  'Compara el precio de estas zapatillas en 3 tiendas y cómpralas donde estén más baratas';

const PLAN = [
  'Buscar las zapatillas en 3 tiendas',
  'Abrir cada ficha',
  'Leer precio y envío',
  'Comparar precios en 3 tiendas',
  'Elegir la más barata',
  'Ir al carrito',
  'Pagar (con tu permiso)',
];

const SITES = ['corre.example', 'deportes.example', 'tienda.example'];

const page = (url: string, step: number, extra: Record<string, unknown> = {}) => ({
  status: 'ok',
  step,
  total: PLAN.length,
  url,
  title: 'Zapatillas Trail 42',
  text: 'Zapatillas Trail 42 · precio y envío',
  elements: [],
  ...extra,
});

/** The calls of the run up to step 4 (each with its live events). */
function callsUpTo(step: number) {
  const out: Array<{ name: string; args: Record<string, unknown>; result?: unknown }> = [];
  SITES.forEach((host, i) => {
    out.push({
      name: 'browse',
      args: {
        action: 'navigate',
        url: `https://${host}/p/trail-42`,
        intent: `Abriendo ${host}`,
        ...(i === 0 ? { plan: PLAN } : {}),
        step: Math.min(i + 1, step),
      },
      result: page(`https://${host}/p/trail-42`, Math.min(i + 1, step), { actions: i + 1 }),
    });
  });
  return out;
}

const ev = (name: string, data: Record<string, unknown>) => ({
  type: 'tool.event',
  tool: 'browse',
  name,
  data: { toolName: 'browse', runId: 'r1', ...data },
});

function liveEvents(hold: string | null): Array<[number, Record<string, unknown>]> {
  const out: Array<[number, Record<string, unknown>]> = [
    [40, { type: 'model.selected', provider: 'google', model: 'gemini-3-flash' }],
  ];
  const prior = callsUpTo(3);
  prior.forEach((c, i) => {
    out.push([120, { type: 'tool.call', name: 'browse', args: c.args }]);
    if (i === 0) out.push([20, ev('browser.opened', {})]);
    const host = SITES[i]!;
    out.push([
      20,
      ev('browser.step', {
        step: i + 1,
        total: PLAN.length,
        label: `Abriendo ${host}`,
        url: `https://${host}/p/trail-42`,
        host,
        action: 'navigate',
      }),
    ]);
    out.push([
      60,
      ev('browser.frame', {
        step: i + 1,
        total: PLAN.length,
        label: `Abriendo ${host}`,
        url: `https://${host}/p/trail-42`,
        host,
        shot: SHOT_CART,
      }),
    ]);
    out.push([60, { type: 'tool.result', name: 'browse', result: c.result }]);
  });
  if (hold === 'needs') {
    const words =
      'Encontré el mejor precio en tienda.example (89,90 USD con envío). Antes de pagar necesito tu permiso.';
    words.split(' ').forEach((w, i) => out.push([i ? 30 : 100, { token: `${i ? ' ' : ''}${w}` }]));
    const args = {
      action: 'click',
      ref: 'e14',
      intent: 'Pagando en tienda.example',
      step: 7,
      sensitive: {
        kind: 'payment',
        what: 'Comprar «Zapatillas Trail 42» por 89,90 USD con la tarjeta terminada en 4417.',
        cost: '89,90 USD',
      },
    };
    out.push([120, { type: 'tool.call', name: 'browse', args }]);
    out.push([
      20,
      ev('browser.step', {
        step: 7,
        total: PLAN.length,
        label: 'Pagando en tienda.example',
        url: 'https://tienda.example/pago',
        host: 'tienda.example',
        action: 'click',
      }),
    ]);
    out.push([
      20,
      ev('browser.frame', {
        step: 7,
        total: PLAN.length,
        label: 'Pagando en tienda.example',
        url: 'https://tienda.example/pago',
        host: 'tienda.example',
        shot: SHOT_CHECKOUT,
      }),
    ]);
    out.push([
      40,
      ev('approval.request', {
        callId: 'ap-browser-1',
        conversationId: 'demo-browser-live',
        server: 'tienda.example',
        tool: 'browse',
        destructive: true,
        argsSummary:
          'action: "click", site: "tienda.example", element: "Pagar 89,90 USD", cost: "89,90 USD"',
        browser: {
          kind: 'payment',
          what: 'Comprar «Zapatillas Trail 42» por 89,90 USD con la tarjeta terminada en 4417.',
          cost: '89,90 USD',
          host: 'tienda.example',
          url: 'https://tienda.example/pago',
          element: 'Pagar 89,90 USD',
        },
      }),
    ]);
    return out;
  }
  // Working: step 4, comparing (the call is in flight).
  const args = { action: 'extract', intent: 'Comparando precios en 3 tiendas', step: 4 };
  out.push([120, { type: 'tool.call', name: 'browse', args }]);
  out.push([
    20,
    ev('browser.step', {
      step: 4,
      total: PLAN.length,
      label: 'Comparando precios en 3 tiendas',
      url: 'https://tienda.example/carrito',
      host: 'tienda.example',
      action: 'extract',
    }),
  ]);
  out.push([
    20,
    ev('browser.frame', {
      step: 4,
      total: PLAN.length,
      label: 'Comparando precios en 3 tiendas',
      url: 'https://tienda.example/carrito',
      host: 'tienda.example',
      shot: SHOT_CART,
    }),
  ]);
  return out;
}

export function liveBrowserStream(hold: string | null): Response {
  const enc = new TextEncoder();
  const events = liveEvents(hold);
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      for (const [delay, e] of events) {
        await new Promise((r) => setTimeout(r, delay));
        controller.enqueue(enc.encode(`data: ${JSON.stringify(e)}\n\n`));
      }
      // The agent keeps working (or waits for the user): the stream stays open.
    },
  });
  return new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } });
}

const LIVE = {
  id: 'demo-browser-live',
  title: 'Zapatillas al mejor precio',
  isStreaming: true,
  contextCompaction: null,
  messages: [
    { id: 'bl1', role: 'user', content: REQUEST },
    {
      id: 'bl2',
      role: 'assistant',
      content: '',
      providerId: 'google',
      modelId: 'gemini-3-flash',
    },
  ],
};

const DONE = {
  id: 'demo-browser',
  title: 'Zapatillas al mejor precio',
  isStreaming: false,
  contextCompaction: null,
  messages: [
    {
      id: 'bd1',
      role: 'user',
      content: REQUEST.replace(' y cómpralas donde estén más baratas', ''),
    },
    {
      id: 'bd2',
      role: 'assistant',
      providerId: 'google',
      modelId: 'gemini-3-flash',
      content:
        'La más barata está en tienda.example: 89,90 USD con envío. Si quieres, la compro ahí; te pediré permiso antes de pagar.',
      toolCalls: [
        ...callsUpTo(3),
        {
          name: 'browse',
          args: { action: 'extract', intent: 'Comparando precios en 3 tiendas', step: 4 },
          result: page('https://tienda.example/carrito', 4, { actions: 4 }),
        },
        {
          name: 'browse',
          args: {
            action: 'finish',
            intent: 'Listo',
            result: {
              title: 'Zapatillas Trail 42 en 3 tiendas',
              summary: 'tienda.example tiene el mejor precio final: 89,90 USD con envío estándar.',
              table: {
                columns: ['Tienda', 'Precio', 'Envío', 'Total'],
                rows: [
                  ['tienda.example', '79,90 USD', '10,00 USD', '89,90 USD'],
                  ['corre.example', '84,00 USD', 'Gratis', '84,00 USD*'],
                  ['deportes.example', '92,50 USD', '6,00 USD', '98,50 USD'],
                ],
              },
            },
          },
          result: {
            status: 'done',
            title: 'Zapatillas Trail 42 en 3 tiendas',
            summary:
              'tienda.example tiene el mejor precio final: 89,90 USD con envío estándar. *corre.example no tiene la talla 42.',
            table: {
              columns: ['Tienda', 'Precio', 'Envío', 'Total'],
              rows: [
                ['tienda.example', '79,90 USD', '10,00 USD', '89,90 USD'],
                ['corre.example', '84,00 USD', 'Gratis', 'Sin talla 42'],
                ['deportes.example', '92,50 USD', '6,00 USD', '98,50 USD'],
              ],
            },
            url: 'https://tienda.example/carrito',
            host: 'tienda.example',
            steps: 4,
            plan: PLAN.slice(0, 4),
            durationMs: 74_000,
            screenshot: SHOT_CART,
          },
          ms: 900,
        },
      ],
    },
  ],
};

const FAIL = {
  id: 'demo-browser-fail',
  title: 'Turno en el registro civil',
  isStreaming: false,
  contextCompaction: null,
  messages: [
    { id: 'bf1', role: 'user', content: 'Saca un turno en el registro civil para el martes' },
    {
      id: 'bf2',
      role: 'assistant',
      providerId: 'google',
      modelId: 'gemini-3-flash',
      content:
        'El sitio del registro pide resolver un CAPTCHA y el navegador no lo hace. Puedes sacar el turno tú en registro.example; te dejo el enlace directo a la agenda.',
      toolCalls: [
        {
          name: 'browse',
          args: {
            action: 'navigate',
            url: 'https://registro.example/turnos',
            intent: 'Abriendo registro.example',
            plan: ['Abrir la agenda', 'Elegir el martes', 'Reservar (con tu permiso)'],
            step: 1,
          },
          result: {
            status: 'blocked',
            error: 'The site asks for a CAPTCHA.',
            step: 1,
            total: 3,
            url: 'https://registro.example/turnos',
            title: 'Verificación',
            text: '',
            elements: [],
            actions: 1,
          },
        },
      ],
    },
  ],
};

export function respondBrowser(path: string): unknown {
  const conv = /^\/conversations\/(demo-browser[a-z-]*)(\?|$)/.exec(path)?.[1];
  if (conv === 'demo-browser') return DONE;
  if (conv === 'demo-browser-fail') return FAIL;
  if (conv === 'demo-browser-live') return LIVE;
  return undefined;
}
