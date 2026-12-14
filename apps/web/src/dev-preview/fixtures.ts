import { respondSettings } from './fixtures-settings';
import { adminFixture } from './fixtures-admin';
import { respondUsage } from './fixtures-usage';
import { respondTasks } from './fixtures-tasks';
import { respondAuth, respondAuthStatus } from './fixtures-auth';
import { respondContacts } from './fixtures-contacts';
import { withReceipts } from './fixtures-receipts';
import { respondAgenda } from './fixtures-agenda';
import { liveImagineStream, respondImagine } from './fixtures-imagine';
import { factoryStream, respondFactory } from './fixtures-factory';
import { liveBrowserStream, respondBrowser } from './fixtures-browser';
import { respondLiveApprove, respondMesa, respondMesaStatus } from './fixtures-mesa';
/* DEV-ONLY fixtures for preview.html (see main.tsx). Not shipped. */

const now = Date.now();
/** ISO of a local time N days from today (for date-aware cards). */
const inDays = (days: number, h: number, m: number) => {
  const d = new Date(now);
  d.setDate(d.getDate() + days);
  d.setHours(h, m, 0, 0);
  return d.toISOString();
};
const ago = (min: number) => new Date(now - min * 60_000).toISOString();
const yesterday = (h: number) => {
  const d = new Date(now);
  d.setDate(d.getDate() - 1);
  d.setHours(h, 12, 0, 0);
  return d.toISOString();
};

const base = {
  running: false,
  needs: null,
  results: [],
  plan: null,
  council: null,
  suggestion: null,
  model: { provider: 'anthropic', id: 'claude-sonnet-4-5' },
  counts: { files: 0, reminders: 0 },
};

const researchCalls = [
  {
    name: 'todo_write',
    args: {},
    result: {
      todos: [
        { id: '1', content: 'Buscar CRMs para equipos pequeños', status: 'done' },
        { id: '2', content: 'Comparar precios y funciones', status: 'done' },
        { id: '3', content: 'Redactar la recomendación', status: 'done' },
      ],
    },
  },
  {
    name: 'web_search',
    args: { query: 'mejor CRM equipo de 5 personas 2026' },
    result: {
      query: 'mejor CRM equipo de 5 personas 2026',
      results: [
        { title: 'HubSpot CRM gratuito', url: 'https://www.hubspot.es/products/crm', snippet: '' },
        { title: 'Pipedrive precios', url: 'https://www.pipedrive.com/es/pricing', snippet: '' },
        { title: 'Comparativa 2026', url: 'https://www.capterra.es/crm', snippet: '' },
      ],
    },
  },
  {
    name: 'create_file',
    args: { filename: 'comparativa-crm.pdf', format: 'pdf' },
    result: {
      id: 'd-1',
      filename: 'comparativa-crm.pdf',
      format: 'pdf',
      mimeType: 'application/pdf',
      size: 48213,
    },
  },
  {
    name: 'suggest_mode',
    args: { mode: 'council', reason: 'Es una decisión con impacto en presupuesto' },
    result: { suggested: true, mode: 'council' },
  },
];

const ACTIVITY = [
  {
    ...base,
    id: 'demo-week',
    title: 'Prepara mi semana',
    createdAt: ago(60),
    updatedAt: ago(2),
    mode: 'single',
    status: 'done',
    request: 'Prepara mi semana',
    answer: 'Listo.',
    counts: { files: 2, reminders: 2 },
    seats: [
      { modelId: 'claude-sonnet-4-5', provider: 'anthropic', weight: 3 },
      { modelId: 'gpt-5', provider: 'openai', weight: 1 },
    ],
  },
  {
    ...base,
    id: 'demo-running',
    title: 'Plan de lanzamiento de la nueva web',
    createdAt: ago(3),
    updatedAt: ago(1),
    mode: 'single',
    running: true,
    status: 'running',
    request: 'Prepara el plan de lanzamiento: tareas, fechas y un documento para el equipo',
    answer: null,
    results: [{ name: 'web_search', args: { query: 'checklist lanzamiento sitio web' } }],
    plan: {
      items: [
        { id: '1', content: 'Revisar el calendario del equipo', status: 'done' },
        { id: '2', content: 'Investigar buenas prácticas de lanzamiento', status: 'in_progress' },
        { id: '3', content: 'Redactar el plan con fechas', status: 'pending' },
        { id: '4', content: 'Crear el documento para el equipo', status: 'pending' },
      ],
    },
  },
  {
    ...base,
    id: 'demo-question',
    title: 'Recordatorio para la reunión con Andrea',
    createdAt: ago(80),
    updatedAt: ago(42),
    mode: 'single',
    status: 'needs_you',
    // A real pending item: the reminder tool came back needs_clarification.
    needs: { kind: 'question', text: '¿A qué hora te aviso el jueves?' },
    request: 'Recuérdame la reunión con Andrea el jueves',
    answer: 'Para crear el recordatorio necesito la hora. ¿A qué hora te aviso el jueves?',
    results: [
      {
        name: 'create_reminder',
        args: { text: 'Reunión con Andrea' },
        result: { status: 'needs_clarification', message: 'When should I remind you?' },
      },
    ],
  },
  {
    ...base,
    // A plain conversational question: done, never «Te necesita».
    id: 'demo-hola',
    title: 'Hola',
    createdAt: ago(31),
    updatedAt: ago(30),
    mode: 'single',
    status: 'done',
    request: 'Hola',
    answer: 'Hola, ¿qué necesitas?',
  },
  {
    ...base,
    id: 'demo-failed',
    title: 'Resumen del informe trimestral',
    createdAt: ago(300),
    updatedAt: ago(290),
    mode: 'single',
    status: 'failed',
    needs: { kind: 'failed', text: null },
    request: 'Resume el informe trimestral adjunto',
    answer: null,
    seats: [],
  },
  {
    ...base,
    id: 'demo-approval',
    title: 'Publicar la nota en Notion',
    createdAt: ago(20),
    updatedAt: ago(6),
    mode: 'single',
    running: true,
    status: 'needs_you',
    needs: { kind: 'approval', text: null },
    request: 'Pasa las notas de la reunión a la página del proyecto en Notion',
    answer: null,
  },
  {
    ...base,
    id: 'demo-research',
    title: 'Comparativa de CRM para el equipo',
    counts: { files: 1, reminders: 0 },
    model: { provider: 'google', id: 'gemini-2.5-pro' },
    createdAt: ago(130),
    updatedAt: ago(95),
    mode: 'single',
    status: 'done',
    request: 'Investiga las mejores opciones de CRM para un equipo de 5 y compáralas',
    answer:
      'HubSpot es la mejor opción para empezar sin coste; Pipedrive gana si el foco es el embudo de ventas. Te dejé la comparativa completa en PDF con precios por usuario.',
    results: researchCalls,
    suggestion: { mode: 'council', reason: 'Es una decisión con impacto en presupuesto' },
  },
  {
    ...base,
    id: 'demo-reminder',
    title: 'Recordatorio: enviar la propuesta',
    counts: { files: 0, reminders: 1 },
    createdAt: ago(200),
    updatedAt: ago(190),
    mode: 'single',
    status: 'done',
    request: 'Recuérdame mañana a las 9 enviar la propuesta a Andrea',
    answer: 'Listo. Te aviso mañana a las 09:00.',
    results: [
      {
        name: 'create_reminder',
        result: {
          status: 'created',
          reminder: { id: 'r1', text: 'Enviar la propuesta a Andrea', dueAtLocal: 'mañana, 09:00' },
        },
      },
      {
        name: 'create_note',
        result: {
          status: 'created',
          note: { id: 'n1', content: 'Propuesta: incluir el anexo de precios y el cronograma.' },
        },
      },
    ],
  },
  {
    ...base,
    id: 'demo-council',
    title: '¿Contratamos un diseñador o una agencia?',
    createdAt: yesterday(18),
    updatedAt: yesterday(18),
    mode: 'council',
    status: 'done',
    request: '¿Nos conviene contratar un diseñador interno o trabajar con una agencia este año?',
    answer: null,
    model: { provider: 'council', id: 'council' },
    council: {
      winnerModelId: 'claude-sonnet-4-5',
      tallyFor: 3,
      tallyTotal: 4,
      consensus: false,
      confidence: 'high',
      answer:
        'Contrata un diseñador interno a media jornada y reserva a la agencia para el rediseño de marca: cubre el día a día con menor coste y deja el trabajo puntual a especialistas.',
      voices: [
        { modelId: 'claude-sonnet-4-5', provider: 'anthropic', vote: 'for', isWinner: true },
        { modelId: 'gpt-5', provider: 'openai', vote: 'for', isWinner: false },
        { modelId: 'gemini-2.5-pro', provider: 'google', vote: 'for', isWinner: false },
        { modelId: 'deepseek-v4', provider: 'deepseek', vote: 'against', isWinner: false },
      ],
    },
  },
  {
    ...base,
    id: 'demo-python',
    title: 'Análisis de ventas del trimestre',
    createdAt: yesterday(11),
    updatedAt: yesterday(11),
    mode: 'mixin',
    status: 'done',
    request: 'Calcula el crecimiento mensual con estos datos y dime qué destaca',
    answer:
      'Las ventas crecieron un 18 % en el trimestre; septiembre concentra la mitad del crecimiento por la campaña de vuelta a clases.',
    model: { provider: 'mixin', id: 'gpt-5' },
    seats: [
      { modelId: 'gpt-5', provider: 'openai', weight: 2 },
      { modelId: 'claude-sonnet-4-5', provider: 'anthropic', weight: 2 },
      { modelId: 'llama-4-maverick', provider: 'groq', weight: 1 },
    ],
    results: [
      {
        name: 'run_python',
        result: { stdout: 'jul  12.400\nago  13.100  +5.6%\nsep  14.630  +11.7%' },
      },
    ],
  },
];

/* The hero frame made real: one request, a skill, the live plan, results
   (reminder, note, research with sources, a .docx), then a clarification
   question and a Council decision. Prose stays short (act, then show). */
const weekCalls = [
  {
    name: 'load_skill',
    args: { name: 'deep-research' },
    result: {
      name: 'deep-research',
      title: 'Investigación profunda',
      description: 'Busca en varias fuentes y cita cada dato.',
    },
  },
  {
    name: 'load_skill',
    args: { name: 'deep-research' },
    result: { name: 'deep-research', title: 'Investigación profunda' },
  },
  {
    name: 'todo_write',
    args: {},
    result: {
      todos: [
        { id: '1', content: 'Crear un recordatorio para la reunión', status: 'done' },
        { id: '2', content: 'Guardar los objetivos de la semana', status: 'done' },
        { id: '3', content: 'Investigar cómo bajar el costo de envío', status: 'done' },
        { id: '4', content: 'Redactar la propuesta para el proveedor', status: 'done' },
      ],
    },
  },
  {
    name: 'create_reminder',
    args: { text: 'Reunión con el proveedor' },
    result: {
      status: 'created',
      reminder: {
        id: 'r1',
        text: 'Reunión con el proveedor',
        dueAt: inDays(3, 9, 30),
        dueAtLocal: 'Jue · 09:30',
      },
    },
  },
  {
    name: 'create_note',
    result: {
      status: 'created',
      note: {
        id: 'n1',
        content:
          'Objetivos de la semana\n- Bajar el costo por envío\n- Revisar los tiempos de entrega\n- Cerrar precio con el proveedor',
      },
    },
  },
  {
    name: 'web_search',
    args: { query: 'cómo bajar el costo de envío' },
    result: {
      results: [
        {
          title: 'Shipping rates for small stores',
          url: 'https://www.shopify.com/blog/shipping',
          snippet: 'Negociar una tarifa por volumen baja el costo por paquete.',
        },
        {
          title: 'Cut logistics costs',
          url: 'https://hbr.org/logistics',
          snippet: 'Ofrecer retiro en punto elimina la última milla, el tramo más caro.',
        },
        {
          title: 'The last mile',
          url: 'https://www.mckinsey.com/last-mile',
          snippet: 'Agrupar pedidos de la misma zona llena cada ruta.',
        },
        { title: 'Envíos para pymes', url: 'https://www.enviaflores.com/blog', snippet: '' },
        { title: 'Costos logísticos 2026', url: 'https://www.logisticamx.com/costos', snippet: '' },
      ],
    },
  },
  {
    name: 'web_search',
    args: { query: 'tarifa por volumen envíos pymes' },
    result: { results: [{ title: 'Volume rates', url: 'https://hbr.org/logistics', snippet: '' }] },
  },
  {
    name: 'create_file',
    args: { filename: 'Propuesta-proveedor.docx', format: 'docx' },
    result: {
      id: 'd-2',
      filename: 'Propuesta-proveedor.docx',
      format: 'docx',
      mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      size: 22480,
    },
  },
  {
    name: 'suggest_mode',
    args: { mode: 'council', reason: 'Elegir proveedor afecta el margen del año' },
    result: { suggested: true },
  },
];

const COUNCIL_TURN = {
  winnerModelId: 'claude-sonnet-4-5',
  tallyFor: 2,
  tallyTotal: 3,
  consensus: false,
  confidence: 'high',
  answer:
    'Lanza el plan anual con descuento, pero primero con un grupo pequeño: adelantas caja sin arriesgar el margen y mides las bajas antes de abrirlo a todos.',
  voices: [
    {
      modelId: 'gpt-5',
      provider: 'openai',
      displayName: 'GPT-5',
      approachLabel: 'Anual con descuento: adelanta caja y reduce las bajas.',
      vote: 'for',
    },
    {
      modelId: 'claude-sonnet-4-5',
      provider: 'anthropic',
      displayName: 'Claude Sonnet 4.5',
      approachLabel: 'Anual, pero pruébalo antes con un grupo pequeño para cuidar el margen.',
      vote: 'for',
    },
    {
      modelId: 'gemini-2.5-pro',
      provider: 'google',
      displayName: 'Gemini 2.5 Pro',
      approachLabel: 'Mantener el mensual: el producto todavía cambia cada mes.',
      vote: 'against',
    },
  ],
};

const CONVERSATION = {
  id: 'demo-week',
  title: 'Prepara mi semana',
  isStreaming: false,
  contextCompaction: null,
  messages: [
    {
      id: 'w1',
      role: 'user',
      content:
        'Prepara mi semana. El jueves me reúno con el proveedor y quiero bajar el costo de los envíos.',
    },
    {
      id: 'w2',
      role: 'assistant',
      content:
        'Listo. Te aviso el jueves a las 09:30, guardé los objetivos y te dejé la propuesta en Word. Lo que más se repite para bajar el envío: **tarifa por volumen**, retiro en punto y agrupar pedidos por zona.',
      providerId: 'anthropic',
      modelId: 'claude-sonnet-4-5',
      toolCalls: weekCalls,
    },
    {
      id: 'w3',
      role: 'user',
      content: 'Calcula el crecimiento mensual con ventas.csv y agenda la revisión con Ana.',
    },
    {
      id: 'w4',
      role: 'assistant',
      content:
        'Octubre cierra con **+12 %**, el mejor mes del trimestre. Para la revisión con Ana me falta un dato.',
      providerId: 'anthropic',
      modelId: 'claude-sonnet-4-5-20250929',
      reasoning:
        'El usuario quiere el crecimiento mensual. Leo el CSV, calculo pct_change y luego agendo.',
      toolCalls: [
        {
          name: 'list_files',
          args: { query: 'ventas', mesaId: 'demo-week' },
          result: { files: [] },
        },
        {
          name: 'read_file',
          args: { id: 'up-1' },
          result: { id: 'up-1', name: 'ventas.csv', format: 'csv', text: 'Mes,Ventas' },
        },
        {
          name: 'run_python',
          args: {
            code: 'df = pd.read_csv("ventas.csv")\ndf["var"] = df.ventas.pct_change()\nprint(df.to_string(index=False))',
          },
          result: {
            stdout:
              'Mes  Ventas  Cambio\nJulio  8 420  +4 %\nAgosto  9 105  +8 %\nSeptiembre  8 870  −3 %\nOctubre  9 960  +12 %',
          },
        },
        {
          name: 'create_file',
          args: { filename: 'informe-ventas.pdf', format: 'pdf' },
          result: { error: 'renderer crashed while drawing the chart' },
        },
        {
          name: 'create_file',
          args: { filename: 'informe-ventas.pdf', format: 'pdf' },
          result: {
            id: 'd-4',
            filename: 'informe-ventas.pdf',
            format: 'pdf',
            mimeType: 'application/pdf',
            size: 84213,
          },
        },
        {
          name: 'ask_user',
          args: {},
          result: {
            status: 'needs_clarification',
            message: '¿Cuándo prefieres la revisión con Ana y cuánto dura?',
            options: ['Mar 10:00', 'Jue 15:00', '30 min', '60 min'],
            multi: true,
          },
        },
      ],
    },
    { id: 'w4b', role: 'user', content: 'Jue 15:00, 60 min. Y pásale el informe por el CRM.' },
    {
      id: 'w4c',
      role: 'assistant',
      content: 'Agendé la revisión. Para actualizar el contacto en el CRM necesito tu OK.',
      providerId: 'anthropic',
      modelId: 'claude-sonnet-4-5',
      toolCalls: [
        {
          name: 'create_calendar_event',
          args: { summary: 'Revisión de ventas con Ana' },
          result: {
            status: 'created',
            event: {
              id: 'ev1',
              summary: 'Revisión de ventas con Ana',
              start: inDays(4, 15, 0),
              end: inDays(4, 16, 0),
              location: 'Google Meet',
            },
          },
        },
        {
          name: 'mcp__crm__update_contact',
          args: { id: 'c_2481', stage: 'won' },
          events: [
            {
              name: 'approval.request',
              data: {
                callId: 'call-1',
                conversationId: 'demo-week',
                server: 'crm',
                tool: 'update_contact',
                destructive: false,
                argsSummary: 'id: "c_2481", stage: "won"',
              },
            },
          ],
        },
      ],
    },
    {
      id: 'w5',
      role: 'user',
      content: '¿Lanzamos un plan anual con descuento o mantenemos solo el mensual?',
    },
    {
      id: 'w6',
      role: 'assistant',
      content: COUNCIL_TURN.answer,
      providerId: 'council',
      modelId: 'council',
      councilTurn: COUNCIL_TURN,
    },
    { id: 'w7', role: 'user', content: 'Escribe un eslogan para una panadería de barrio.' },
    {
      id: 'w8',
      role: 'assistant',
      content: 'Tu barrio, horneado fresco cada mañana.',
      providerId: 'mixin',
      modelId: 'gpt-5',
    },
  ],
};

// A question answered inside the same frame; the continuation's tool failed
// (broken JSON input), so the frame shows ONE «Reintentar».
const ANSWERED_CONVERSATION = {
  id: 'demo-answered',
  title: 'Informe de ventas',
  isStreaming: false,
  contextCompaction: null,
  messages: [
    { id: 'b1', role: 'user', content: 'Prepárame el informe de ventas de octubre.' },
    {
      id: 'b2',
      role: 'assistant',
      content: 'Tengo los datos de octubre. Antes de armarlo:',
      providerId: 'anthropic',
      modelId: 'claude-sonnet-4-5',
      toolCalls: [
        {
          name: 'ask_user',
          args: {},
          result: {
            status: 'needs_clarification',
            message: '¿En qué formato lo quieres?',
            options: ['PDF, sin datos de autor', 'Word editable', 'Hoja de cálculo'],
            multi: false,
          },
        },
      ],
    },
    { id: 'b3', role: 'user', content: 'PDF, sin datos de autor' },
    {
      id: 'b4',
      role: 'assistant',
      content: 'Armé el informe, pero no pude guardar el PDF.',
      providerId: 'anthropic',
      modelId: 'claude-sonnet-4-5',
      toolCalls: [
        {
          name: 'run_python',
          args: { code: 'for r in rows:\n    print(r.url, r.sha256)' },
          result: {
            stdout: Array.from(
              { length: 14 },
              (_, i) =>
                `https://storage.example.com/exports/2026/10/ventas_octubre_region_${i}_final_v3.csv?signature=9f2c4e0b7a1d3f5e8c6b2a4d9e7f1c3b5a7d9e1f3c5b7a9d 3b8f1e6c2d9a4f7e0b5c8d1a6f3e9b2c7d4a1f8e5b0c3d6a9f2e7b4c1d8a5f`
            ).join('\n'),
          },
        },
        {
          name: 'create_file',
          args: { filename: 'ventas_octubre.pdf' },
          result: {
            error:
              'AI_InvalidToolInputError: Invalid input for tool create_file: JSON parsing failed: Text: {"filename":"ventas_octubre.pdf","content":"# Ventas',
          },
        },
      ],
    },
  ],
};

// A mesa whose latest turn asks (the question card is live and tappable).
const ASK_CONVERSATION = {
  id: 'demo-ask',
  title: 'Reunión con Ana',
  isStreaming: false,
  contextCompaction: null,
  messages: [
    { id: 'a1', role: 'user', content: 'Agenda una reunión con Ana la próxima semana.' },
    {
      id: 'a2',
      role: 'assistant',
      content: 'Necesito dos datos para agendarla.',
      providerId: 'anthropic',
      modelId: 'claude-sonnet-4-5',
      toolCalls: [
        {
          name: 'ask_user',
          args: {},
          result: {
            status: 'needs_clarification',
            message: '¿Qué día te viene mejor y cuánto dura?',
            options: ['Mar 10:00', 'Jue 15:00', '30 min', '60 min'],
            multi: true,
          },
        },
      ],
    },
  ],
};

/**
 * demo-trip: several details missing at once → ONE form in the composer
 * (ask_user with `questions`); demo-trip-answered: the same turn once the form
 * was sent («Te preguntó» with one row per answer).
 */
const TRIP_FORM = {
  status: 'needs_clarification',
  message:
    '¿Qué conferencia es y dónde es? · ¿Cuándo regresas? · ¿Desde qué ciudad sales? · ¿Presupuesto o preferencias?',
  options: [],
  multi: false,
  questions: [
    {
      id: 'event',
      label: 'Conferencia',
      question: '¿Qué conferencia es y dónde es?',
      options: [],
      multi: false,
      placeholder: 'Nombre y lugar, p. ej. Web Summit, FIL',
    },
    {
      id: 'return',
      label: 'Regreso',
      question: '¿Cuándo regresas?',
      options: ['16 nov', '17 nov', '18 nov', 'Decídelo tú'],
      multi: false,
    },
    {
      id: 'from',
      label: 'Salida',
      question: '¿Desde qué ciudad sales?',
      options: ['Quito', 'Guayaquil', 'Bogotá'],
      multi: false,
      placeholder: 'Ciudad o aeropuerto',
    },
    {
      id: 'prefs',
      label: 'Preferencias',
      question: '¿Alguna preferencia para hotel y vuelo?',
      options: ['Cerca del evento', 'Vuelo directo', 'Lo más económico', 'Sin preferencia'],
      multi: true,
    },
  ],
};
const TRIP_REQUEST = {
  id: 't1',
  role: 'user',
  content: 'Prepárame el viaje a Lisboa para la conferencia del 13 de noviembre.',
};
const TRIP_ASK = {
  id: 't2',
  role: 'assistant',
  content: 'Con eso preparo vuelo y hotel.',
  providerId: 'anthropic',
  modelId: 'claude-sonnet-4-5',
  toolCalls: [{ name: 'ask_user', args: {}, result: TRIP_FORM }],
};
const TRIP_CONVERSATION = {
  id: 'demo-trip',
  title: 'Viaje a Lisboa',
  isStreaming: false,
  contextCompaction: null,
  messages: [TRIP_REQUEST, TRIP_ASK],
};
const TRIP_ANSWERED_CONVERSATION = {
  id: 'demo-trip-answered',
  title: 'Viaje a Lisboa',
  isStreaming: false,
  contextCompaction: null,
  messages: [
    TRIP_REQUEST,
    TRIP_ASK,
    {
      id: 't3',
      role: 'user',
      content:
        'Conferencia: Web Summit, FIL Lisboa · Regreso: 18 nov · Salida: Quito · Preferencias: Cerca del evento, Vuelo directo',
    },
    {
      id: 't4',
      role: 'assistant',
      content:
        'Listo: busqué vuelos Quito → Lisboa con regreso el 18 de noviembre y hoteles a menos de 15 minutos de la FIL.',
      providerId: 'anthropic',
      modelId: 'claude-sonnet-4-5',
    },
  ],
};

const notConnected = {
  name: 'list_calendar_events',
  args: {},
  result: { status: 'needs_google', reason: 'not_connected' },
};

/**
 * demo-long: the whole demo-week Mesa, then a calendar question with Google
 * not connected (four identical results, one line on the card) and a
 * question waiting in the composer. Reviews the full-bleed frame: both
 * columns scroll, nothing hides behind the floating composer.
 */
const LONG_CONVERSATION = {
  ...CONVERSATION,
  id: 'demo-long',
  title: 'Semana del proveedor y reunión con Ana',
  messages: [
    ...CONVERSATION.messages,
    { id: 'l1', role: 'user', content: '¿Qué tengo en el calendario el jueves?' },
    {
      id: 'l2',
      role: 'assistant',
      content:
        'Google Calendar no está conectado, así que no puedo ver tu agenda. Puedes conectarlo en Ajustes > Conectores.\n\nMientras tanto, dime qué tienes el jueves y lo anoto.',
      providerId: 'anthropic',
      modelId: 'claude-sonnet-4-5',
      toolCalls: [notConnected, notConnected, notConnected, notConnected],
    },
    ...ASK_CONVERSATION.messages.map((m) => ({ ...m, id: `l-${m.id}` })),
  ],
};

/** The demo-story plan at one moment (each update is its own todo_write). */
const storyPlan = (...status: string[]) => ({
  name: 'todo_write',
  args: {},
  result: {
    todos: [
      'Investigar por qué se viralizan los memes',
      'Redactar el ensayo en PDF',
      'Contar las palabras del ensayo',
    ].map((content, i) => ({ id: String(i + 1), content, status: status[i] })),
  },
});

/**
 * demo-story: one request told as a story on the board (the order the user
 * asked for): «Tú», the question with its answer in ONE card, the plan, the
 * work as it happened (Python with a bare number, research), the document,
 * the final answer last. Reviews the row-major board and the card widths.
 */
const STORY_CONVERSATION = {
  id: 'demo-story',
  title: 'Ensayo sobre memes',
  isStreaming: false,
  contextCompaction: null,
  messages: [
    {
      id: 's1',
      role: 'user',
      content:
        'Escribe un ensayo corto sobre por qué los memes se vuelven virales y dime cuántas palabras tiene.',
    },
    {
      id: 's2',
      role: 'assistant',
      content: 'Espero tu respuesta para empezar.',
      providerId: 'deepseek',
      modelId: 'deepseek-v4.1-flash',
      toolCalls: [
        {
          name: 'ask_user',
          args: {},
          result: {
            status: 'needs_clarification',
            message: '¿En qué formato lo quieres?',
            options: ['PDF', 'Word editable'],
            multi: false,
          },
        },
      ],
    },
    { id: 's3', role: 'user', content: 'PDF' },
    {
      id: 's4',
      role: 'assistant',
      content:
        'Listo: el ensayo tiene **2483 palabras** y está en el PDF. Se apoya en tres ideas que se repiten en las fuentes: los memes son fáciles de copiar y cambiar, premian la identidad de grupo y viajan mejor cuando el formato ya es conocido.',
      providerId: 'deepseek',
      modelId: 'deepseek-v4.1-flash',
      toolCalls: [
        storyPlan('in_progress', 'pending', 'pending'),
        {
          name: 'web_search',
          args: { query: 'por qué los memes se vuelven virales' },
          result: {
            query: 'por qué los memes se vuelven virales',
            results: [
              { title: 'Why memes spread', url: 'https://www.wired.com/memes', snippet: '' },
              { title: 'Memetics', url: 'https://en.wikipedia.org/wiki/Memetics', snippet: '' },
              {
                title: 'Internet memes',
                url: 'https://www.nature.com/articles/memes',
                snippet: '',
              },
            ],
          },
        },
        storyPlan('done', 'in_progress', 'pending'),
        {
          name: 'create_file',
          args: { filename: 'ensayo-memes.pdf' },
          result: {
            id: 'f-memes',
            filename: 'ensayo-memes.pdf',
            format: 'pdf',
            mimeType: 'application/pdf',
            size: 48200,
          },
        },
        storyPlan('done', 'done', 'in_progress'),
        {
          name: 'run_python',
          args: { code: 'texto = open_text()\nprint(len(texto.split()))' },
          result: { stdout: '2483\n' },
        },
        storyPlan('done', 'done', 'done'),
      ],
    },
  ],
};

/**
 * demo-council: a real-looking Council turn as it comes from the API (raw
 * model ids, two members, full proposals, votes with risk / improvement and
 * a long consensus memo with headings and a table). Reviews the Council
 * frame: question header, member columns with pretty names, the votes + a
 * short «Síntesis», and the full answer as its own card after the frame.
 */
const COUNCIL_MEMO = [
  'Empieza con un chatbot que responda las preguntas repetidas y deja una vía clara para hablar con una persona: resuelve el volumen hoy y te muestra qué necesitas antes de contratar.',
  '',
  '## Por qué',
  '',
  'El 60 % de los tickets son preguntas de envío y devoluciones. Un chatbot las cubre desde el primer día y te da datos reales para decidir la contratación.',
  '',
  '| Opción | Costo mensual | Tiempo hasta funcionar |',
  '|---|---|---|',
  '| Chatbot | 120 USD | 1 semana |',
  '| Segunda persona | 1.800 USD | 6 semanas |',
  '',
  '## Pasos',
  '',
  '1. Exporta las 50 preguntas más frecuentes.',
  '2. Configura el chatbot con esas respuestas y un botón «Hablar con una persona».',
  '3. Revisa en 30 días cuántos casos escalan; si pasan de 40 al día, contrata.',
].join('\n');

const COUNCIL_REAL = {
  winnerModelId: 'claude-haiku-5-5',
  tallyFor: 2,
  tallyTotal: 3,
  consensus: true,
  confidence: 'medium',
  answer: COUNCIL_MEMO,
  voices: [
    {
      modelId: 'claude-haiku-5-5',
      provider: 'anthropic',
      displayName: 'claude-haiku-5-5',
      approachLabel:
        'Un chatbot primero, con una salida clara hacia una persona, y medir 30 días antes de contratar. Además conviene revisar las macros del equipo actual.',
      vote: 'for',
      targetModelId: 'claude-haiku-5-5',
      proposalText:
        '## Chatbot primero\n\nEl volumen está dominado por preguntas repetidas. Un chatbot con las 50 respuestas más frecuentes y un botón para hablar con una persona resuelve hoy el cuello de botella.\n\n- Costo: 120 USD al mes.\n- Riesgo: respuestas genéricas si no se revisan.',
      voteReason: 'Es la opción que resuelve el volumen hoy sin comprometer presupuesto.',
      voteImprovement:
        'Definir desde el inicio un umbral claro de escalamiento a una persona, por ejemplo cuando el cliente repite la pregunta dos veces o menciona un reembolso, para que el chatbot nunca se vuelva un muro entre el cliente y el equipo.',
      confidence: 'high',
      risk: 'Si las respuestas no se actualizan cada mes, el chatbot repetirá información vieja sobre plazos de envío y generará más tickets de los que evita, justo en temporada alta.',
    },
    {
      modelId: 'deepseek-flash',
      provider: 'deepseek',
      displayName: 'deepseek-flash',
      approachLabel:
        'Contratar ya a una segunda persona: la calidad de la respuesta es lo que los clientes recuerdan y el chatbot puede esperar.',
      vote: 'for',
      targetModelId: 'claude-haiku-5-5',
      proposalText:
        '## Contratar ahora\n\nLa experiencia del cliente depende de respuestas humanas en los casos difíciles. Una segunda persona cubre los picos y mejora la satisfacción.',
      voteReason: 'El chatbot con salida a una persona cubre mi preocupación por la calidad.',
      voteImprovement: 'Medir la satisfacción después de cada conversación con el chatbot.',
      confidence: 'medium',
      risk: 'Escalar tarde.',
    },
    {
      modelId: 'gpt-5.6-luna',
      provider: 'openai',
      displayName: 'gpt-5.6-luna',
      approachLabel:
        'Contratar a medio tiempo y sumar el chatbot después, cuando haya datos de qué se repite.',
      vote: 'changed',
      targetModelId: 'deepseek-flash',
      proposalText:
        '## Medio tiempo primero\n\nUna persona a medio tiempo cubre los picos de la tarde mientras se reúnen datos para el chatbot.',
      voteReason: 'La calidad humana pesa más en los casos de reembolso.',
      confidence: 'low',
      risk: 'Costo fijo antes de saber el volumen real.',
    },
  ],
};

const COUNCIL_CONVERSATION = {
  id: 'demo-council',
  title: 'Soporte: chatbot o contratar',
  isStreaming: false,
  contextCompaction: null,
  messages: [
    {
      id: 'c1',
      role: 'user',
      content: '¿Contratamos una segunda persona de soporte o empezamos con un chatbot?',
    },
    {
      id: 'c2',
      role: 'assistant',
      content: COUNCIL_MEMO,
      providerId: 'council',
      modelId: 'claude-haiku-5-5',
      councilTurn: COUNCIL_REAL,
    },
  ],
};

/**
 * demo-mix: a Mixing turn with each model's own answer persisted
 * (`mixinMembers`), a short combined answer inside the frame; then a second
 * Mixing turn whose combined answer is long (its own card after the frame)
 * and one model that did not answer.
 */
const MIX_CONVERSATION = {
  id: 'demo-mix',
  title: 'Eslogan para la panadería',
  isStreaming: false,
  contextCompaction: null,
  messages: [
    { id: 'm1', role: 'user', content: 'Escribe un eslogan para una panadería de barrio.' },
    {
      id: 'm2',
      role: 'assistant',
      content: 'Tu barrio, horneado fresco cada mañana.',
      providerId: 'mixin',
      modelId: 'gpt-5.6-luna',
      mixinMembers: [
        {
          modelId: 'gpt-5.6-luna',
          provider: 'openai',
          answer: 'Pan fresco cada mañana, a dos calles de casa.',
        },
        {
          modelId: 'claude-haiku-5-5',
          provider: 'anthropic',
          answer: 'Tu barrio, horneado a diario.',
        },
        {
          modelId: 'gemini-3-flash',
          provider: 'google',
          answer: 'Recién salido del horno, cerca de ti.',
        },
        {
          modelId: 'deepseek-flash',
          provider: 'deepseek',
          answer:
            'Aquí tienes varias opciones según el tono que busques: «Pan hecho aquí, cada mañana», si quieres algo directo y cercano; «El olor de tu calle a las 7 de la mañana», si prefieres algo evocador; o «Hecho a mano, a la vuelta de la esquina», si quieres destacar lo artesanal.',
        },
      ],
    },
    { id: 'm3', role: 'user', content: '¿Cómo la promociono en redes con poco presupuesto?' },
    {
      id: 'm4',
      role: 'assistant',
      content:
        'Publica a diario lo que sale del horno a la misma hora y apóyate en tus vecinos: es gratis y es lo que mejor funciona para un negocio de barrio.\n\n## Plan de cuatro semanas\n\n1. **Semana 1**: abre Instagram y Google Maps con fotos reales del local.\n2. **Semana 2**: una historia diaria a las 7:00 con el primer pan del día.\n3. **Semana 3**: pide a tus clientes que etiqueten a la panadería y comparte sus fotos.\n4. **Semana 4**: un sorteo de una docena de medialunas entre quienes compartan.\n\n## Presupuesto\n\n| Concepto | Costo |\n|---|---|\n| Anuncios locales | 30 USD |\n| Sorteo | 15 USD |',
      providerId: 'mixin',
      modelId: 'gpt-5.6-luna',
      mixinMembers: [
        {
          modelId: 'gpt-5.6-luna',
          provider: 'openai',
          answer: 'Historias diarias a la misma hora con el pan recién hecho.',
        },
        {
          modelId: 'claude-haiku-5-5',
          provider: 'anthropic',
          answer: 'Apóyate en los vecinos: que etiqueten a la panadería y compártelo.',
        },
        { modelId: 'gemini-3-flash', provider: 'google', failed: true },
      ],
    },
  ],
};

/**
 * demo-thread: a Mesa in «Columna + tarjetas». A greeting and a factual
 * question are the spine only (bubble right, prose left), then a task (plan,
 * research, a document) adds its board of result cards under its prose, then
 * a plain follow-up is the spine again.
 */
const THREAD_CONVERSATION = {
  id: 'demo-thread',
  title: 'El basilisco de Roko',
  isStreaming: false,
  contextCompaction: null,
  messages: [
    { id: 't1', role: 'user', content: 'Hola' },
    {
      id: 't2',
      role: 'assistant',
      content: '¡Hola! ¿En qué te ayudo?',
      providerId: 'deepseek',
      modelId: 'deepseek-v4.1-flash',
    },
    { id: 't3', role: 'user', content: '¿Qué es el basilisco de Roko?' },
    {
      id: 't4',
      role: 'assistant',
      content:
        'Es un **experimento mental** publicado en 2010 en el foro LessWrong. Plantea que una futura superinteligencia, diseñada para hacer el mayor bien posible, podría tener motivos para castigar a quienes supieron que podía existir y no ayudaron a crearla.\n\nLa idea mezcla teoría de la decisión con un chantaje hacia el pasado: el simple hecho de conocerla te volvería «responsable». Por eso se la llamó *basilisco*, como la criatura cuya mirada mata.\n\nHoy se considera más una curiosidad filosófica que un riesgo real: casi todos los críticos señalan que el razonamiento falla en varios supuestos, empezando por que una IA no gana nada castigando después de existir.',
      providerId: 'deepseek',
      modelId: 'deepseek-v4.1-flash',
    },
    {
      id: 't5',
      role: 'user',
      content: 'Investiga las principales críticas y hazme un resumen en PDF.',
    },
    {
      id: 't6',
      role: 'assistant',
      content:
        'Listo: el resumen está en el PDF. Las críticas se agrupan en tres: la teoría de la decisión que usa es discutible, el castigo no le sirve a la IA una vez que existe y el argumento depende de supuestos que nadie puede comprobar.',
      providerId: 'deepseek',
      modelId: 'deepseek-v4.1-flash',
      toolCalls: [
        {
          name: 'todo_write',
          args: {},
          result: {
            todos: [
              { id: '1', content: 'Buscar las críticas principales', status: 'done' },
              { id: '2', content: 'Redactar el resumen en PDF', status: 'done' },
            ],
          },
        },
        {
          name: 'web_search',
          args: { query: 'basilisco de Roko críticas' },
          result: {
            query: 'basilisco de Roko críticas',
            results: [
              {
                title: "Roko's basilisk",
                url: 'https://en.wikipedia.org/wiki/Roko%27s_basilisk',
                snippet: '',
              },
              {
                title: 'The most terrifying thought experiment',
                url: 'https://slate.com/basilisk',
                snippet: '',
              },
              {
                title: 'Decision theory FAQ',
                url: 'https://www.lesswrong.com/decision-theory',
                snippet: '',
              },
            ],
          },
        },
        {
          name: 'create_file',
          args: { filename: 'criticas-basilisco.pdf', format: 'pdf' },
          result: {
            id: 'f-basilisk',
            filename: 'criticas-basilisco.pdf',
            format: 'pdf',
            mimeType: 'application/pdf',
            size: 38912,
          },
        },
      ],
    },
    { id: 't7', role: 'user', content: '¿Y quién lo propuso?' },
    {
      id: 't8',
      role: 'assistant',
      content:
        'Un usuario de LessWrong con el seudónimo **Roko**. Eliezer Yudkowsky, fundador del foro, borró la publicación y prohibió el tema durante años, lo que paradójicamente la hizo más famosa.',
      providerId: 'deepseek',
      modelId: 'deepseek-v4.1-flash',
    },
  ],
};

/**
 * demo-spine: every kind of exchange in ONE Mesa, all in «Columna +
 * tarjetas»: «Hola», a question and its answer, a task with ask_user, a plan,
 * research, Python and a document, then a Council turn and a Mixing turn
 * (question as the bubble, synthesis as prose, per-model cards under it).
 */
const SPINE_CONVERSATION = {
  id: 'demo-spine',
  title: 'Memes, soporte y eslogan',
  isStreaming: false,
  contextCompaction: null,
  messages: [
    ...THREAD_CONVERSATION.messages.slice(0, 4).map((m) => ({ ...m, id: `sp-${m.id}` })),
    ...STORY_CONVERSATION.messages.map((m) => ({ ...m, id: `sp-${m.id}` })),
    ...COUNCIL_CONVERSATION.messages.map((m) => ({ ...m, id: `sp-${m.id}` })),
    ...MIX_CONVERSATION.messages.slice(0, 2).map((m) => ({ ...m, id: `sp-${m.id}` })),
  ],
};

// The Mesa panel for demo-week: what the server knows (a cancelled earlier
// reminder too, so the panel shows real state, not only this session).
const ARTIFACTS = {
  files: [
    {
      id: 'd-2',
      filename: 'Propuesta-proveedor.docx',
      format: 'docx',
      mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      size: 22480,
    },
    {
      id: 'd-3',
      filename: 'costos-envio-2026.csv',
      format: 'csv',
      mimeType: 'text/csv',
      size: 3900,
    },
  ],
  reminders: [
    { id: 'r1', text: 'Reunión con el proveedor', dueAtLocal: 'Jue · 09:30', status: 'pending' },
    {
      id: 'r0',
      text: 'Pedir cotización a Envíos Ya',
      dueAtLocal: 'Lun · 10:00',
      status: 'cancelled',
    },
  ],
  notes: [
    {
      id: 'n1',
      content:
        'Objetivos de la semana\n- Bajar el costo por envío\n- Revisar los tiempos de entrega\n- Cerrar precio con el proveedor',
    },
  ],
  sources: [
    {
      title: 'Shipping rates for small stores',
      url: 'https://www.shopify.com/blog/shipping',
      host: 'shopify.com',
    },
    { title: 'Cut logistics costs', url: 'https://hbr.org/logistics', host: 'hbr.org' },
    { title: 'The last mile', url: 'https://www.mckinsey.com/last-mile', host: 'mckinsey.com' },
  ],
};

const MODELS = [
  {
    id: 'deepseek-v4.1-flash',
    name: 'DeepSeek V4.1 Flash',
    provider: 'deepseek',
    description: 'text + tools, 128K context',
    contextWindow: 128000,
    capabilities: ['text'],
  },
  {
    id: 'claude-sonnet-4-5',
    name: 'Claude Sonnet 4.5',
    provider: 'anthropic',
    description: 'text + image + pdf + reasoning + tools, 200K context',
    contextWindow: 200000,
    capabilities: ['text'],
  },
  {
    id: 'gpt-5',
    name: 'GPT-5',
    provider: 'openai',
    description: 'text + image + reasoning + tools, 400K context',
    contextWindow: 200000,
    capabilities: ['text'],
  },
  {
    id: 'gemini-2.5-pro',
    name: 'Gemini 2.5 Pro',
    provider: 'google',
    description: 'text + image + audio + reasoning + tools, 1M context',
    contextWindow: 1000000,
    capabilities: ['text'],
  },
  // The Council of demo-council sits these (a reopened mesa keeps its seats).
  {
    id: 'claude-haiku-5-5',
    name: 'Claude Haiku 5.5',
    provider: 'anthropic',
    description: 'text + image + tools, 200K context',
    contextWindow: 200000,
    capabilities: ['text'],
  },
  {
    id: 'deepseek-flash',
    name: 'DeepSeek Flash',
    provider: 'deepseek',
    description: 'text + tools, 128K context',
    contextWindow: 128000,
    capabilities: ['text'],
  },
  {
    id: 'gpt-5.6-luna',
    name: 'GPT-5.6 Luna',
    provider: 'openai',
    description: 'text + image + reasoning + tools, 400K context',
    contextWindow: 400000,
    capabilities: ['text'],
  },
];

function respond(path: string, scenario: string): unknown {
  for (const area of [
    respondMesa,
    respondSettings,
    respondUsage,
    respondContacts,
    respondAgenda,
    respondTasks,
    respondAuth,
    respondFactory,
    respondImagine,
    respondBrowser,
  ]) {
    const hit = area(path, scenario);
    if (hit !== undefined) return hit;
  }
  if (path.startsWith('/home/preferences'))
    return { enabled: true, dismissedCount: 0, mutedKinds: [] };
  if (path.startsWith('/home/suggestions'))
    return {
      items:
        scenario === 'empty'
          ? [
              {
                id: 'starter:reminder',
                key: 'starter:reminder',
                kind: 'starter',
                starter: 'reminder',
              },
              {
                id: 'starter:research',
                key: 'starter:research',
                kind: 'starter',
                starter: 'research',
              },
              {
                id: 'starter:document',
                key: 'starter:document',
                kind: 'starter',
                starter: 'document',
              },
            ]
          : [
              {
                id: 'needs:demo-question',
                key: 'needs_you:conversation:demo-question',
                kind: 'needs_you',
                conversationId: 'demo-question',
                title: 'Recordatorio para la reunión con Andrea',
                need: 'question',
                question: '¿A qué hora te aviso el jueves?',
              },
              {
                id: 'reminder:r9',
                key: 'reminder:reminder:r9',
                kind: 'reminder',
                reminderId: 'r9',
                text: 'Llamar a Ana',
                dueAt: inDays(0, 16, 0),
                overdue: false,
              },
              {
                id: 'event:e1',
                key: 'calendar:event:e1',
                kind: 'calendar',
                summary: 'Reunión con el proveedor',
                start: inDays(0, 15, 0),
              },
              {
                id: 'file:d-4',
                key: 'followup:file:d-4',
                kind: 'file',
                fileId: 'd-4',
                filename: 'ensayo_memes.pdf',
                format: 'pdf',
              },
            ],
    };
  if (/^\/conversations\/[^/]+\/artifacts/.test(path)) return scenario === 'empty' ? {} : ARTIFACTS;
  if (path.startsWith('/conversations/activity'))
    return { items: scenario === 'empty' ? [] : ACTIVITY, nextCursor: null };
  if (path.startsWith('/conversations/demo-trip-answered')) return TRIP_ANSWERED_CONVERSATION;
  if (path.startsWith('/conversations/demo-trip')) return TRIP_CONVERSATION;
  if (path.startsWith('/conversations/demo-ask')) return ASK_CONVERSATION;
  if (path.startsWith('/conversations/demo-answered')) return ANSWERED_CONVERSATION;
  if (path.startsWith('/conversations/demo-long')) return LONG_CONVERSATION;
  if (path.startsWith('/conversations/demo-story')) return STORY_CONVERSATION;
  if (path.startsWith('/conversations/demo-thread')) return THREAD_CONVERSATION;
  if (path.startsWith('/conversations/demo-spine')) return SPINE_CONVERSATION;
  if (path.startsWith('/conversations/demo-council')) return COUNCIL_CONVERSATION;
  if (path.startsWith('/conversations/demo-mix')) return MIX_CONVERSATION;
  if (path.startsWith('/conversations/')) return CONVERSATION;
  if (path.startsWith('/providers/connected'))
    return scenario === 'empty'
      ? { models: [], providers: [] }
      : {
          models: MODELS,
          // «N de M activos» per connected provider (Ajustes → Modelos activos).
          providers: [
            { id: 'anthropic', enabled: true, total: 8, active: 8, allActive: true },
            { id: 'openai', enabled: true, total: 24, active: 6, allActive: false },
          ],
        };
  if (path === '/providers')
    return scenario === 'empty'
      ? []
      : [
          { id: 'p1', providerId: 'anthropic', maskedKey: 'sk-…', isActive: true },
          { id: 'p2', providerId: 'openai', maskedKey: 'sk-…', isActive: true },
        ];
  if (path.startsWith('/auth/profile'))
    return {
      id: 'u1',
      email: 'ana@example.com',
      name: 'Ana Torres',
      displayName: 'Ana',
      country: null,
      timezone: null,
      language: 'es',
    };
  if (path.startsWith('/auth/sessions')) return { sessions: [] };
  if (path.startsWith('/assistant/notifications/unread-count')) return { count: 2 };
  if (path.startsWith('/assistant/notifications')) return { items: [], unreadCount: 2 };
  if (path.startsWith('/skills')) return { skills: [] };
  if (path.startsWith('/council/config')) return councilConfig;
  if (path.startsWith('/admin')) return Promise.reject(new Error('403'));
  return {};
}

/* A live turn for the preview (?scenario=live&route=/c/demo-live): the
   conversation reports a running generation and the re-attach stream plays
   the hero's sequence (plan, tool calls, results, prose) over ~9 seconds. */
const LIVE_CONVERSATION = {
  id: 'demo-live',
  title: 'Prepara mi semana',
  isStreaming: true,
  contextCompaction: null,
  messages: [
    {
      id: 'v1',
      role: 'user',
      content:
        'Prepara mi semana. El jueves me reúno con el proveedor y quiero bajar el costo de los envíos.',
    },
    {
      id: 'v2',
      role: 'assistant',
      content: '',
      providerId: 'anthropic',
      modelId: 'claude-sonnet-4-5',
    },
  ],
};

const STEPS = [
  'Crear un recordatorio para la reunión',
  'Guardar los objetivos de la semana',
  'Investigar cómo bajar el costo de envío',
  'Redactar la propuesta para el proveedor',
];
const todos = (done: number) =>
  STEPS.map((content, i) => ({
    id: String(i + 1),
    content,
    status: i < done ? 'done' : i === done ? 'in_progress' : 'pending',
  }));

function liveEvents(): Array<[number, Record<string, unknown>]> {
  const meta = { provider: 'anthropic', model: 'claude-sonnet-4-5' };
  const plan = (done: number): Array<[number, Record<string, unknown>]> => [
    [0, { type: 'tool.call', name: 'todo_write', args: { todos: todos(done) } }],
    [80, { type: 'tool.result', name: 'todo_write', result: { todos: todos(done) } }],
  ];
  const week = weekCalls;
  const byName = (n: string) => week.find((c) => c.name === n)!;
  return [
    ...plan(0),
    [
      900,
      { type: 'tool.call', name: 'create_reminder', args: { text: 'Reunión con el proveedor' } },
    ],
    [
      1300,
      { type: 'tool.result', name: 'create_reminder', result: byName('create_reminder').result },
    ],
    ...plan(1).map(([d, e]) => [d + 200, e] as [number, Record<string, unknown>]),
    [900, { type: 'tool.call', name: 'create_note', args: { content: 'Objetivos de la semana' } }],
    [1200, { type: 'tool.result', name: 'create_note', result: byName('create_note').result }],
    ...plan(2).map(([d, e]) => [d + 200, e] as [number, Record<string, unknown>]),
    [
      900,
      { type: 'tool.call', name: 'web_search', args: { query: 'cómo bajar el costo de envío' } },
    ],
    [1500, { type: 'tool.result', name: 'web_search', result: byName('web_search').result }],
    ...plan(3).map(([d, e]) => [d + 200, e] as [number, Record<string, unknown>]),
    [
      900,
      { type: 'tool.call', name: 'create_file', args: { filename: 'Propuesta-proveedor.docx' } },
    ],
    [1600, { type: 'tool.result', name: 'create_file', result: byName('create_file').result }],
    ...plan(4).map(([d, e]) => [d + 200, e] as [number, Record<string, unknown>]),
    ...'Listo. Te aviso el jueves a las 09:30, guardé los objetivos y te dejé la propuesta en Word.'
      .split(' ')
      .map(
        (w, i) =>
          [i === 0 ? 400 : 60, { token: `${i ? ' ' : ''}${w}`, ...meta }] as [
            number,
            Record<string, unknown>,
          ]
      ),
    [
      300,
      {
        type: 'run.receipt',
        receipt: {
          models: [
            {
              provider: 'anthropic',
              modelId: 'claude-sonnet-4-5',
              inputTokens: 6840,
              outputTokens: 1210,
              costUsd: 0.0387,
            },
          ],
          inputTokens: 6840,
          outputTokens: 1210,
          costUsd: 0.0387,
          durationMs: 9400,
        },
      },
    ],
    [600, { isFinished: true, conversationId: 'demo-live' }],
  ];
}

/* Running turns that hold still for review captures (?scenario=live-think
   with route=/c/demo-think, ?scenario=live-file with route=/c/demo-file): the
   server announces the model (Auto), then the model thinks for a long while;
   in the file one it starts writing create_file and its file name becomes
   readable (tool.preparing) long before the arguments finish. */
const HOLD_CONVERSATIONS: Record<string, { title: string; request: string }> = {
  'demo-think': {
    title: 'Ensayo sobre los memes',
    request:
      'Escribe un ensayo de 1500 palabras sobre cómo los memes cambiaron la conversación política. Con fuentes.',
  },
  'demo-file': {
    title: 'Ensayo sobre los memes',
    request:
      'Escribe un ensayo de 1500 palabras sobre cómo los memes cambiaron la conversación política. Con fuentes.',
  },
};

function holdConversation(id: string) {
  // ?scenario=live-chat with route=/c/demo-chat: a simple question still
  // thinking under its bubble, after a simple exchange (the light thread).
  if (id === 'demo-chat')
    return {
      id,
      title: 'El basilisco de Roko',
      isStreaming: true,
      contextCompaction: null,
      messages: [
        ...THREAD_CONVERSATION.messages.slice(0, 2),
        { id: `${id}-u1`, role: 'user', content: '¿Qué es el basilisco de Roko?' },
        { id: `${id}-a1`, role: 'assistant', content: '' },
      ],
    };
  const c = HOLD_CONVERSATIONS[id]!;
  return {
    id,
    title: c.title,
    isStreaming: true,
    contextCompaction: null,
    messages: [
      { id: `${id}-u1`, role: 'user', content: c.request },
      {
        id: `${id}-a1`,
        role: 'assistant',
        content: '',
        toolCalls: [
          {
            name: 'ask_user',
            result: {
              status: 'needs_clarification',
              message: '¿En qué formato lo quieres?',
              options: ['PDF', 'Word'],
            },
          },
        ],
      },
      { id: `${id}-u2`, role: 'user', content: 'PDF' },
      { id: `${id}-a2`, role: 'assistant', content: '' },
    ],
  };
}

function holdEvents(id: string): Array<[number, Record<string, unknown>]> {
  const events: Array<[number, Record<string, unknown>]> = [
    [0, { type: 'conversation.created', conversationId: id }],
    [50, { type: 'model.selected', provider: 'deepseek', model: 'deepseek-reasoner' }],
  ];
  if (id === 'demo-file')
    events.push(
      [
        300,
        {
          type: 'tool.call',
          name: 'web_search',
          args: { query: 'memes y conversación política' },
        },
      ],
      [200, { type: 'tool.result', name: 'web_search', result: researchResult() }],
      [200, { type: 'tool.preparing', toolCallId: 'call-essay', name: 'create_file' }],
      [
        400,
        {
          type: 'tool.preparing',
          toolCallId: 'call-essay',
          name: 'create_file',
          filename: 'ensayo-memes.pdf',
          format: 'pdf',
        },
      ]
    );
  return events;
}

function researchResult() {
  return weekCalls.find((c) => c.name === 'web_search')!.result;
}

/** A stream that plays its events and then stays open (the model is busy). */
function holdStream(id: string): Response {
  const enc = new TextEncoder();
  const events = holdEvents(id);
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

/** An incognito run (no conversation id): research, then the model keeps going. */
function incognitoStream(): Response {
  const enc = new TextEncoder();
  const events: Array<[number, Record<string, unknown>]> = [
    [50, { type: 'model.selected', provider: 'deepseek', model: 'deepseek-v4.1-flash' }],
    [300, { type: 'tool.call', name: 'web_search', args: { query: 'regalo para mi pareja' } }],
    [200, { type: 'tool.result', name: 'web_search', result: researchResult() }],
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

function liveStream(): Response {
  const enc = new TextEncoder();
  const events = liveEvents();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      for (const [delay, ev] of events) {
        await new Promise((r) => setTimeout(r, delay));
        controller.enqueue(enc.encode(`data: ${JSON.stringify(ev)}\n\n`));
      }
      controller.close();
    },
  });
  return new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } });
}

/* A live Council for the preview (?scenario=live-council&route=/c/demo-council-live):
   the conversation reports a running generation and the re-attach stream
   plays the Council's own events slowly, so La Ronda can be watched (and
   captured) in each phase: they deliberate (the cobalt arc turns, seats sit
   as proposals arrive, ~0.6–3 s), debate (~4 s), vote (arcs draw, ~5–7 s),
   one wins (~8 s), the decision streams as prose and the turn ends (~11 s).
   `&hold=<phase>` (deliberate | vote | won) stops the stream in that phase. */
const LIVE_COUNCIL_CONVERSATION = {
  id: 'demo-council-live',
  title: 'Soporte: chatbot o contratar',
  isStreaming: true,
  contextCompaction: null,
  messages: [
    {
      id: 'lc1',
      role: 'user',
      content: '¿Contratamos una segunda persona de soporte o empezamos con un chatbot?',
    },
    { id: 'lc2', role: 'assistant', content: '', providerId: 'council', modelId: 'council' },
  ],
};

function liveCouncilEvents(hold: string | null): Array<[number, Record<string, unknown>]> {
  const voices = COUNCIL_REAL.voices;
  const members = voices.map((v) => ({
    modelId: v.modelId,
    provider: v.provider,
    displayName: v.displayName,
    color: '',
    tier: 'light',
  }));
  const out: Array<[number, Record<string, unknown>]> = [
    [0, { type: 'council.start', members, plannedRounds: 3 }],
    [100, { type: 'round.start', round: 1, kind: 'proposals' }],
  ];
  voices.forEach((v, i) =>
    out.push([
      i === 0 ? 700 : 900,
      {
        type: 'voice.proposal',
        modelId: v.modelId,
        approachLabel: v.approachLabel,
        proposalText: v.proposalText,
      },
    ])
  );
  if (hold === 'deliberate') return out.slice(0, 3);
  out.push([600, { type: 'round.start', round: 2, kind: 'debate' }]);
  voices.forEach((v) =>
    out.push([400, { type: 'voice.debate', modelId: v.modelId, debateText: v.voteReason }])
  );
  out.push([500, { type: 'round.start', round: 3, kind: 'vote' }]);
  voices.forEach((v) =>
    out.push([
      700,
      {
        type: 'vote.cast',
        modelId: v.modelId,
        vote: v.targetModelId === v.modelId ? 'for' : 'changed',
        targetModelId: v.targetModelId,
        reason: v.voteReason,
        improvement: v.voteImprovement,
        confidence: v.confidence,
        risk: v.risk,
      },
    ])
  );
  if (hold === 'vote') return out.slice(0, -1);
  out.push([
    800,
    {
      type: 'council.decision',
      winnerModelId: COUNCIL_REAL.winnerModelId,
      tally: { for: COUNCIL_REAL.tallyFor, total: COUNCIL_REAL.tallyTotal },
      consensus: false,
      confidence: 'medium',
    },
  ]);
  if (hold === 'won') return out;
  const words = COUNCIL_MEMO.split(' ');
  words.forEach((w, i) =>
    out.push([
      i === 0 ? 500 : 25,
      { type: 'council.answer.delta', textDelta: `${i ? ' ' : ''}${w}` },
    ])
  );
  out.push([300, { type: 'council.answer.done', summary: words.slice(0, 20).join(' ') }]);
  const receipt = withReceipts({
    messages: [{ role: 'assistant', content: COUNCIL_MEMO, councilTurn: COUNCIL_REAL }],
  }).messages[0] as { receipt?: unknown };
  out.push([100, { type: 'run.receipt', receipt: receipt.receipt }]);
  out.push([200, { isFinished: true, conversationId: 'demo-council-live' }]);
  return out;
}

function liveCouncilStream(hold: string | null): Response {
  const enc = new TextEncoder();
  const events = liveCouncilEvents(hold);
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      for (const [delay, ev] of events) {
        await new Promise((r) => setTimeout(r, delay));
        controller.enqueue(enc.encode(`data: ${JSON.stringify(ev)}\n\n`));
      }
      if (!hold) controller.close();
    },
  });
  return new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } });
}

/** The Council's seats, kept for the session so seating can be previewed. */
let councilConfig: unknown = null;

export function installFixtureApi(scenario: string) {
  const real = window.fetch.bind(window);
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const u = new URL(url, window.location.origin);
    if (!u.pathname.startsWith('/api/')) return real(input, init);
    const path = u.pathname.slice(4) + u.search;
    if (path.startsWith('/admin'))
      return adminFixture(path, init, scenario) ?? new Response('{}', { status: 403 });
    // ?scenario=error: every data call fails (the app shell, profile and
    // capabilities still answer), to review error states (e.g. Ajustes).
    // ?scenario=slow: data calls never answer, to review loading states.
    const shell = /^\/(auth\/profile|capabilities|assistant\/notifications)/.test(path);
    if (scenario === 'error' && !shell)
      return new Response(JSON.stringify({ error: 'Internal error' }), {
        status: 500,
        headers: { 'Content-Type': 'application/json' },
      });
    if (scenario === 'slow' && !shell) return new Promise<Response>(() => {});
    const status = respondMesaStatus(path);
    if (status) return status;
    // Imagine's factory: the re-attached run streams (any scenario).
    const factory = factoryStream(path);
    if (factory) return factory;
    if (scenario === 'live-approve') {
      const approve = respondLiveApprove(path);
      if (approve) return approve;
    }
    const hold =
      /^\/(?:chat\/stream|conversations)\/(demo-think|demo-file|demo-chat)(\/live)?(\?|$)/.exec(
        path
      );
    if (scenario.startsWith('live-') && hold) {
      if (hold[2]) return holdStream(hold[1]!);
      return new Response(JSON.stringify(holdConversation(hold[1]!)), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    // ?scenario=live-incognito: a request sent in incognito (POST /chat/stream)
    // runs and holds (Auto resolves, research lands, the model keeps working).
    if (scenario === 'live-incognito' && path === '/chat/stream' && init?.method === 'POST')
      return incognitoStream();
    if (scenario === 'live' && /^\/chat\/stream\/[^/]+\/live/.test(path)) return liveStream();
    if (scenario === 'live-imagine' && /^\/chat\/stream\/demo-imagine-live\/live/.test(path))
      return liveImagineStream(new URLSearchParams(window.location.search).get('hold'));
    if (scenario === 'live-browser' && /^\/chat\/stream\/demo-browser-live\/live/.test(path))
      return liveBrowserStream(new URLSearchParams(window.location.search).get('hold'));
    if (scenario === 'live-council' && /^\/chat\/stream\/demo-council-live\/live/.test(path))
      return liveCouncilStream(new URLSearchParams(window.location.search).get('hold'));
    if (scenario === 'live-council' && /^\/conversations\/demo-council-live(\?|$)/.test(path))
      return new Response(JSON.stringify(LIVE_COUNCIL_CONVERSATION), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    if (scenario === 'live' && /^\/conversations\/demo-live(\?|$)/.test(path)) {
      return new Response(JSON.stringify(LIVE_CONVERSATION), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (path.startsWith('/council/config') && init?.method === 'PUT') {
      const { modelIds, mode } = JSON.parse(String(init.body)) as {
        modelIds: string[];
        mode: string;
      };
      councilConfig = { id: 'cc', userId: 'u1', modelIds, mode, createdAt: '', updatedAt: '' };
    }
    // ?scenario=assistant-error: Pendientes and «Tus mesas» fail to load
    // (error states); ?scenario=assistant-slow: they never answer (loading
    // states); ?scenario=search-error: only the mesas search fails.
    const assistantPath = /^\/(assistant\/(?!status)|conversations\/(activity|search))/.test(path);
    if (scenario === 'assistant-error' && assistantPath)
      return new Response('{"error":"fixture"}', { status: 500 });
    if (scenario === 'assistant-slow' && assistantPath) return new Promise<Response>(() => {});
    if (scenario === 'search-error' && path.startsWith('/conversations/search'))
      return new Response('{"error":"fixture"}', { status: 500 });
    if (path.startsWith('/conversations/search')) {
      const q = (new URLSearchParams(path.split('?')[1] ?? '').get('q') ?? '').toLowerCase();
      const results = ACTIVITY.filter((a) => (a.title ?? '').toLowerCase().includes(q)).map(
        (a) => ({ id: a.id, title: a.title })
      );
      return new Response(JSON.stringify({ results }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    // Failure scenarios of sign in, the first run and the bell (fixtures-auth.ts).
    const failure = respondAuthStatus(path, scenario, (init?.method ?? 'GET').toUpperCase());
    if (failure) return failure;
    // «empty-badkey», «empty-down»: the first run plus one failure.
    const raw = respond(path, scenario.startsWith('empty-') ? 'empty' : scenario);
    // Saved replies carry their run's receipt (Recibo) in the preview.
    const body = /^\/conversations\/(?!activity|search)[^/?]+(\?|$)/.test(path)
      ? withReceipts(raw)
      : raw;
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };
}
