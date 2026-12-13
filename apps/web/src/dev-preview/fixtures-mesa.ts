/**
 * DEV-ONLY fixtures for the Mesa states the UX review needs (see fixtures.ts):
 *
 * - `/c/demo-hola`: a simple chat (the light spine) with a long answer
 *   (headings, a list, a table, code) and a long request bubble;
 * - `/c/demo-failed`: a request that got no reply (the run died before its
 *   first word, as the API leaves it: an empty saved reply), and an older
 *   request whose reply never came (the user stopped it);
 * - `/c/demo-gone`: a mesa that no longer exists (404);
 * - `/c/demo-offline`: a mesa that could not be loaded (500);
 * - `?scenario=live-approve&route=/c/demo-approve`: a live run paused on a
 *   connector's Permitir / Denegar;
 * - `/skills`: the real built-in skills, so «/» in the composer lists them.
 *
 * Return undefined to let the next responder answer.
 */

const HOLA = {
  id: 'demo-hola',
  title: 'Hola',
  isStreaming: false,
  contextCompaction: null,
  messages: [
    { id: 'h1', role: 'user', content: 'Hola' },
    {
      id: 'h2',
      role: 'assistant',
      content: '¡Hola! ¿En qué te ayudo hoy?',
      providerId: 'anthropic',
      modelId: 'claude-haiku-4-5',
    },
    {
      id: 'h3',
      role: 'user',
      content:
        'Tengo una tienda online pequeña de café de especialidad, vendemos unas 300 bolsas al mes y casi todo sale por Instagram. Quiero subir el ticket promedio sin bajar el margen. ¿Qué me recomiendas probar primero y cómo lo mido?',
    },
    {
      id: 'h4',
      role: 'assistant',
      content: [
        'Empieza por lo que ya funciona: **tus clientes ya compran**, así que sube el valor de cada compra antes de buscar más tráfico.',
        '',
        '## Qué probar primero',
        '',
        '1. **Paquete de dos orígenes** con un 8 % menos que comprarlos por separado. Sube el ticket sin tocar el precio de la bolsa.',
        '2. **Envío gratis desde un monto** un poco por encima de tu ticket actual (si hoy es 18 USD, ponlo en 25 USD).',
        '3. **Suscripción mensual** con la bolsa del mes: menos ventas sueltas, más ingresos previsibles.',
        '',
        '## Cómo medirlo',
        '',
        '| Prueba | Métrica | Cuánto tiempo |',
        '| --- | --- | --- |',
        '| Paquete | Ticket promedio | 3 semanas |',
        '| Envío gratis | % de pedidos sobre el monto | 3 semanas |',
        '| Suscripción | Suscriptores activos | 2 meses |',
        '',
        'Prueba una cosa a la vez y compara con las tres semanas anteriores. Si quieres, armo el texto de las publicaciones de Instagram para cada prueba.',
      ].join('\n'),
      providerId: 'anthropic',
      modelId: 'claude-sonnet-4-5',
    },
  ],
};

const FAILED = {
  id: 'demo-failed',
  title: 'Resumen del informe trimestral',
  isStreaming: false,
  contextCompaction: null,
  messages: [
    { id: 'f1', role: 'user', content: 'Resume el informe trimestral en cinco puntos.' },
    {
      id: 'f2',
      role: 'assistant',
      content: '',
      providerId: 'openai',
      modelId: 'gpt-5',
    },
  ],
};

const APPROVE = {
  id: 'demo-approve',
  title: 'Publicar la nota en Notion',
  isStreaming: true,
  contextCompaction: null,
  messages: [
    {
      id: 'p1',
      role: 'user',
      content: 'Publica en Notion la nota de la reunión de hoy, en la página «Equipo».',
    },
    { id: 'p2', role: 'assistant', content: '' },
  ],
};

const SKILLS = {
  builtin: [
    ['deep-research', 'Investigación profunda', 'Deep research', 'Investiga un tema en varias búsquedas y entrega un informe con citas verificables.', 'Researches a topic across several searches and delivers a report with verifiable citations.'],
    ['data-analysis', 'Análisis de datos con Python', 'Data analysis with Python', 'Analiza datos ejecutando Python real (estadística, agregaciones, tendencias) y explica los resultados.', 'Analyzes data by running real Python (statistics, aggregations, trends) and explains the results.'],
    ['docx', 'Documentos Word (DOCX)', 'Word documents (DOCX)', 'Crea documentos Word con portada, índice, tablas, imágenes, gráficos y citas APA.', 'Creates Word documents with cover, contents, tables, images, charts and APA citations.'],
    ['draft-message', 'Redactar correo o mensaje', 'Email / message drafting', 'Redacta correos y mensajes claros con el tono, la extensión y el formato adecuados.', 'Drafts clear emails and messages with the right tone, length and format.'],
    ['meeting-notes', 'Notas de reunión', 'Meeting notes', 'Convierte una reunión en notas con decisiones y próximos pasos.', 'Turns a meeting into notes with decisions and next steps.'],
  ].map(([name, es, en, des, den]) => ({
    name,
    title: { es, en },
    description: { es: des, en: den },
    instructions: '',
  })),
  user: [],
};

export function respondMesa(path: string): unknown {
  if (path.startsWith('/skills')) return SKILLS;
  if (/^\/conversations\/demo-hola(\?|$)/.test(path)) return HOLA;
  if (/^\/conversations\/demo-failed(\?|$)/.test(path)) return FAILED;
  return undefined;
}

/** Responses that are not a 200 body (missing / broken mesas), or undefined. */
export function respondMesaStatus(path: string): Response | undefined {
  const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  if (/^\/conversations\/demo-gone(\?|$)/.test(path))
    return json(404, { error: 'Conversation not found' });
  if (/^\/conversations\/demo-offline(\?|$)/.test(path))
    return json(500, { error: 'Failed to fetch conversation' });
  return undefined;
}

/** ?scenario=live-approve: the run is paused on a connector's approval. */
export function respondLiveApprove(path: string): Response | undefined {
  if (/^\/conversations\/demo-approve(\?|$)/.test(path))
    return new Response(JSON.stringify(APPROVE), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  if (!/^\/chat\/stream\/demo-approve\/live/.test(path)) return undefined;
  const events: Array<[number, Record<string, unknown>]> = [
    [0, { type: 'conversation.created', conversationId: 'demo-approve' }],
    [50, { type: 'model.selected', provider: 'anthropic', model: 'claude-sonnet-4-5' }],
    [
      200,
      {
        type: 'tool.call',
        name: 'mcp__notion__create_page',
        args: { parent: 'Equipo', title: 'Reunión de hoy' },
      },
    ],
    [
      100,
      {
        type: 'tool.event',
        tool: 'mcp__notion__create_page',
        name: 'approval.request',
        data: {
          callId: 'ap-notion-1',
          conversationId: 'demo-approve',
          server: 'notion',
          tool: 'create_page',
          destructive: false,
          argsSummary: 'parent: "Equipo", title: "Reunión de hoy"',
        },
      },
    ],
  ];
  const enc = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      for (const [delay, ev] of events) {
        await new Promise((r) => setTimeout(r, delay));
        controller.enqueue(enc.encode(`data: ${JSON.stringify(ev)}\n\n`));
      }
      // Waits for Permitir / Denegar: the stream stays open.
    },
  });
  return new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } });
}
