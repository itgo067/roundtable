import type { ChatRequest, TaskClassification, TaskType } from '@chat/sdk';

/**
 * Deterministic task classifier for Auto (no model call). Reads only the LAST
 * user message (earlier turns would keep a conversation "complex" forever),
 * its attachments and a leading `/skill` command. Cues are Spanish + English,
 * matched accent-insensitively.
 *
 * Each rule adds weight to one task type; the heaviest is the primary type
 * and any other type with weight >= 2 becomes a secondary (max 2).
 */

/** Tie-break when two types weigh the same: the more demanding one first. */
const PRIORITY: readonly TaskType[] = [
  'documents',
  'coding',
  'data',
  'reasoning',
  'research',
  'writing',
  'translation',
  'summarization',
  'assistant',
  'vision',
  'chat',
];

interface Rule {
  task: TaskType;
  weight: number;
  signal: string;
  test: (text: string) => boolean;
}

const VERB =
  /\b(haz|hazme|hagas|crea|creame|crear|genera|generame|generar|redacta|redactame|escribe|escribeme|elabora|elaborame|prepara|preparame|arma|armame|exporta|exportar|convierte|convertir|pasa|pasalo|disena|make|create|generate|write|draft|build|export|convert|produce|prepare|design|turn)\b/;
const FILE_FORMAT =
  /\b(pdf|word|docx|excel|xlsx|pptx|powerpoint|csv|markdown|archivo|documento|descargable|file|document|downloadable)\b/;
const DELIVERABLE =
  /\b(ensayo|informe|reporte|monografia|tesis|articulo|presentacion|diapositivas|hoja de calculo|propuesta|manual|essay|report|presentation|slides|deck|spreadsheet|whitepaper|proposal|paper|thesis)\b/;

const rx = (re: RegExp) => (text: string) => re.test(text);

const RULES: readonly Rule[] = [
  // Documents / files to produce (create_file): a production verb + a format.
  {
    task: 'documents',
    weight: 5,
    signal: 'deliverable:file',
    test: (t) => VERB.test(t) && FILE_FORMAT.test(t),
  },
  { task: 'writing', weight: 3, signal: 'deliverable:long-form', test: rx(DELIVERABLE) },
  {
    task: 'writing',
    weight: 3,
    signal: 'writing:compose',
    test: (t) =>
      VERB.test(t) &&
      /\b(correo|email|e-mail|mail|carta|post|publicacion|historia|cuento|discurso|blog|guion|poema|letter|story|speech|script for|poem|cover letter|bio)\b/.test(
        t
      ),
  },
  {
    task: 'writing',
    weight: 1,
    signal: 'writing:citations',
    test: rx(/\b(apa|mla|chicago|ieee|bibliografia|referencias|citas|citations|references)\b/),
  },
  // Coding.
  { task: 'coding', weight: 4, signal: 'code:fence', test: (t) => t.includes('```') },
  {
    task: 'coding',
    weight: 3,
    signal: 'code:keywords',
    test: rx(
      /\b(codigo|code|funcion|function|script|programa|programar|programming|bug|debug|depura|depurar|refactor|refactoriza|compila|compile|stack ?trace|typescript|javascript|python|java|rust|golang|kotlin|swift|c\+\+|c#|sql|regex|endpoint|react|vue|html|css|node|npm|algoritmo|algorithm|api|backend|frontend|git|docker)\b/
    ),
  },
  // Data analysis.
  {
    task: 'data',
    weight: 4,
    signal: 'data:analysis',
    test: rx(
      /\b(analiza|analizar|analisis de|analyze|analyse|analysis of)\b.{0,40}\b(datos|data|tabla|table|csv|excel|ventas|sales|metricas|metrics|numeros|numbers)\b/
    ),
  },
  {
    task: 'data',
    weight: 3,
    signal: 'data:keywords',
    test: rx(
      /\b(csv|dataset|tabla dinamica|pivot|estadistic\w*|statistic\w*|regresion|regression|grafic\w*|chart|histograma|histogram|desviacion|correlacion|correlation|pandas|dataframe)\b/
    ),
  },
  // Math / logic / reasoning.
  {
    task: 'reasoning',
    weight: 4,
    signal: 'reasoning:math',
    test: rx(
      /\b(demuestra|demostracion|demostrar|teorema|proof|prove|theorem|ecuacion|equation|integral|derivada|derivative|calcula|calcular|calculate|resuelve|resolver|solve|probabilidad|probability|logica|logic|acertijo|puzzle|matematic\w*|math\w*|algebra|geometri\w*|irracional|irrational)\b/
    ),
  },
  {
    task: 'reasoning',
    weight: 2,
    signal: 'reasoning:operators',
    test: rx(/\d\s*[-+*/^=×÷]\s*\d/),
  },
  {
    task: 'reasoning',
    weight: 2,
    signal: 'reasoning:explain',
    test: rx(
      /\b(por que|porque razon|why|explica|explicame|explain|razona|reason about|compara|comparar|compare|pros y contras|ventajas y desventajas|pros and cons|trade-?offs?)\b/
    ),
  },
  // Research with the web.
  {
    task: 'research',
    weight: 4,
    signal: 'research:web',
    test: rx(
      /\b(investiga|investigar|investigacion|research|busca en (internet|la web|google)|search the web|look up|fuentes|sources|ultimas noticias|noticias de hoy|latest news|estado del arte|state of the art)\b/
    ),
  },
  { task: 'research', weight: 2, signal: 'research:search', test: rx(/\b(busca|buscar|search)\b/) },
  // Personal assistant (agenda, tasks, reminders): tool-heavy, short output.
  {
    task: 'assistant',
    weight: 4,
    signal: 'assistant:agenda',
    test: rx(
      /\b(agenda|agendar|agendame|reunion|meeting|cita|recordatorio|recuerdame|remind me|reminder|pendiente|pendientes|to-?do|calendario|calendar|alarma|evento|event|schedule|programa una|programame|lista de (compras|tareas|pendientes)|anota|apunta)\b/
    ),
  },
  // Native assistant phase 2: people (contacts, birthdays) and the user's notes.
  {
    task: 'assistant',
    weight: 4,
    signal: 'assistant:people-notes',
    test: rx(
      /\b(contacto|contactos|contacts?|agenda de contactos|cumpleanos|cumple|birthdays?|llama a|llamar a|llamale|telefono de|numero de|phone number|correo de|email of|anote|anotado|anotaste|mis notas|la nota|una nota|nota de|notas de|my notes|the note|etiqueta|etiquetas)\b/
    ),
  },
  {
    task: 'assistant',
    weight: 2,
    signal: 'assistant:when',
    test: rx(
      /\b(lunes|martes|miercoles|jueves|viernes|sabado|domingo|manana a las|a las \d|monday|tuesday|wednesday|thursday|friday|saturday|sunday|tomorrow at|at \d{1,2}(:\d\d)? ?(am|pm))\b/
    ),
  },
  // Translation.
  {
    task: 'translation',
    weight: 5,
    signal: 'translation',
    test: rx(
      /\b(traduce|traducir|traduceme|traduccion|translate|translation|al (ingles|espanol|frances|aleman|italiano|portugues)|(to|into) (english|spanish|french|german|italian|portuguese))\b/
    ),
  },
  // Summaries.
  {
    task: 'summarization',
    weight: 4,
    signal: 'summary',
    test: rx(
      /\b(resume|resumeme|resumen|resumir|summarize|summarise|summary|tl;?dr|sintetiza|sintesis|puntos clave|key points|ideas principales)\b/
    ),
  },
  // Plain conversation.
  {
    task: 'chat',
    weight: 3,
    signal: 'chat:greeting',
    test: (t) =>
      t.length <= 60 &&
      /^(hola|holi|buenas|buenos dias|buenas tardes|buenas noches|hey|hi|hello|gracias|muchas gracias|thanks|thank you|ok|vale|genial|perfecto|que tal|como estas|how are you)\b/.test(
        t
      ),
  },
];

/** Leading `/skill` command → the task it implies. */
const SKILL_TASKS: Readonly<Record<string, { task: TaskType; weight: number }>> = {
  docx: { task: 'documents', weight: 6 },
  pdf: { task: 'documents', weight: 6 },
  pptx: { task: 'documents', weight: 6 },
  xlsx: { task: 'documents', weight: 6 },
  'canvas-design': { task: 'documents', weight: 6 },
  'theme-factory': { task: 'documents', weight: 4 },
  'deep-research': { task: 'research', weight: 6 },
  'data-analysis': { task: 'data', weight: 6 },
  'code-review': { task: 'coding', weight: 6 },
  'frontend-design': { task: 'coding', weight: 6 },
  'project-plan': { task: 'writing', weight: 4 },
  'draft-message': { task: 'writing', weight: 4 },
  'meeting-notes': { task: 'summarization', weight: 4 },
};

/** Lower-cases and strips accents so «presentación» matches `presentacion`. */
export function normalizeForCues(text: string): string {
  return text.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
}

const LONG_INPUT_CHARS = 4000;

export function classifyTask(request: ChatRequest): TaskClassification {
  const lastUser = [...request.messages].reverse().find((m) => m.role === 'user');
  const raw = lastUser?.content ?? '';
  const text = normalizeForCues(raw).trim();
  const weights = new Map<TaskType, number>();
  const signals: string[] = [];
  const add = (task: TaskType, weight: number, signal: string) => {
    weights.set(task, (weights.get(task) ?? 0) + weight);
    signals.push(signal);
  };

  const skill = /^\/([a-z0-9-]+)/.exec(text)?.[1];
  if (skill && SKILL_TASKS[skill])
    add(SKILL_TASKS[skill].task, SKILL_TASKS[skill].weight, `skill:${skill}`);

  for (const rule of RULES) {
    if (rule.test(text)) add(rule.task, rule.weight, rule.signal);
  }

  const attachments = lastUser?.attachments ?? [];
  for (const type of new Set(attachments.map((a) => a.type))) {
    if (type === 'image') add('vision', 3, 'attachment:image');
    else if (type === 'pdf' || type === 'file') add('vision', 2, `attachment:${type}`);
  }
  if (attachments.length >= 3) add('summarization', 1, 'attachments:many');

  if (raw.length > LONG_INPUT_CHARS) {
    add('summarization', weights.size === 0 ? 3 : 1, 'input:long');
  }

  if (weights.size === 0) return { primary: 'chat', secondary: [], signals: ['default:chat'] };

  const ranked = [...weights.entries()].sort(
    (a, b) => b[1] - a[1] || PRIORITY.indexOf(a[0]) - PRIORITY.indexOf(b[0])
  );
  const primary = ranked[0]![0];
  const secondary = ranked
    .slice(1)
    .filter(([task, weight]) => weight >= 2 && task !== 'chat')
    .slice(0, 2)
    .map(([task]) => task);
  return { primary, secondary, signals };
}
