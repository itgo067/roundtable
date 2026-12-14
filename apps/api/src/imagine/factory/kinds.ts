import type { EvidenceKind, RoleId } from './types';
import type { DesignMode } from './roles/design';
import { PATHS, PORTS } from './roles/conventions';

/**
 * The kinds of project the factory builds (docs/imagine.md, «Fábrica: roles
 * y diseño»). Each kind brings its default team (the planner may trim or add
 * with a reason), a boring, well-known stack, and acceptance-criteria
 * templates whose backtick specs the runtime runs itself
 * (runtime/checks.ts `checkFromText`). The v1 engine's `kinds.json` stays
 * as it is: it describes static single-page apps, not these projects.
 */

export type FactoryKindId =
  | 'landing'
  | 'webapp'
  | 'dashboard'
  | 'api'
  | 'cli'
  | 'native'
  | 'game'
  | 'data-ai';

export interface CriterionTemplate {
  role: RoleId;
  id: string;
  /** In Spanish; the planner translates the prose (never the backtick specs). */
  text: string;
  evidence: EvidenceKind;
}

export interface FactoryKind {
  id: FactoryKindId;
  name: { es: string; en: string };
  /** The design register of the main surface; null when there is no UI. */
  mode: DesignMode | null;
  /** Phrases that point to the kind (accents and case folded). */
  detect: { es: string[]; en: string[] };
  /** The default team; every role must exist in the registry. */
  team: RoleId[];
  stack: string[];
  criteria: CriterionTemplate[];
}

const W = PORTS.web;
const A = PORTS.api;

// Shared templates, by role.
const product: CriterionTemplate = {
  role: 'product',
  id: 'brief',
  text: '`docs/product.md` contiene `## Core flows`',
  evidence: 'file',
};
const uxui: CriterionTemplate[] = [
  {
    role: 'uxui',
    id: 'design-system',
    text: `\`${PATHS.designSystem}\` contiene \`## Direction\``,
    evidence: 'file',
  },
  {
    role: 'uxui',
    id: 'tokens',
    text: `\`${PATHS.tokens}\` contiene \`--color-primary\``,
    evidence: 'file',
  },
  {
    role: 'uxui',
    id: 'dark',
    text: `\`${PATHS.tokens}\` contiene \`prefers-color-scheme: dark\``,
    evidence: 'file',
  },
];
const webBuild: CriterionTemplate = {
  role: 'frontend',
  id: 'web-build',
  text: '`cd web && npm run build` sale con 0',
  evidence: 'command',
};
const webServes: CriterionTemplate = {
  role: 'frontend',
  id: 'web-serves',
  text: `\`GET :${W}/\` responde 200`,
  evidence: 'http',
};
const shots = (role: RoleId, path = '/'): CriterionTemplate[] => [
  {
    role,
    id: 'shot-desktop',
    text: `captura de \`:${W}${path}\` en escritorio`,
    evidence: 'screenshot',
  },
  { role, id: 'shot-mobile', text: `captura de \`:${W}${path}\` en móvil`, evidence: 'screenshot' },
];
const contract: CriterionTemplate[] = [
  {
    role: 'architect',
    id: 'openapi',
    text: `\`${PATHS.openapi}\` contiene \`openapi: 3.1\``,
    evidence: 'file',
  },
  { role: 'architect', id: 'decisions', text: `\`${PATHS.decisions}\` existe`, evidence: 'file' },
];
const backend: CriterionTemplate[] = [
  {
    role: 'backend',
    id: 'api-tests',
    text: '`cd api && npm test` sale con 0',
    evidence: 'command',
  },
  {
    role: 'backend',
    id: 'api-health',
    text: `\`GET :${A}/api/health\` responde 200 con \`ok\``,
    evidence: 'http',
  },
];
const proxied: CriterionTemplate = {
  role: 'frontend',
  id: 'web-proxy',
  text: `\`GET :${W}/api/health\` responde 200 con \`ok\` (el frontend llega al backend por el proxy)`,
  evidence: 'http',
};
const e2e: CriterionTemplate = {
  role: 'qa',
  id: 'e2e',
  text: '`npx playwright test` sale con 0 (flujos principales, móvil y escritorio)',
  evidence: 'command',
};
const review: CriterionTemplate = {
  role: 'reviewer',
  id: 'code-review',
  text: 'El código cumple el contrato y no tiene defectos bloqueantes',
  evidence: 'review',
};
const audit: CriterionTemplate = {
  role: 'auditor',
  id: 'matches-request',
  text: 'El resultado hace lo que pediste, con la calidad visual acordada',
  evidence: 'review',
};
const security: CriterionTemplate = {
  role: 'security',
  id: 'deps',
  text: '`cd api && npm audit --omit=dev --audit-level=high` sale con 0',
  evidence: 'command',
};
const readme = (pattern: string): CriterionTemplate => ({
  role: 'docs',
  id: 'readme',
  text: `\`${PATHS.readme}\` contiene \`${pattern}\``,
  evidence: 'file',
});

const WEB_STACK = `Frontend: Vite + React + TypeScript in ${PATHS.web}/, CSS with the design tokens (no UI kit that imposes its own look), lucide-react icons, @fontsource fonts.`;
const API_STACK = `Backend: Node 24 + TypeScript in ${PATHS.api}/, Express or Hono, zod validation at the edges, routes under /api, run with tsx.`;
const DB_STACK = `Data: SQLite through node:sqlite (schema in ${PATHS.schema}); Postgres only if the request needs it.`;
const TEST_STACK = 'Tests: Vitest for units, @playwright/test for end-to-end (computer Chromium).';

export const FACTORY_KINDS: readonly FactoryKind[] = [
  {
    id: 'landing',
    name: { es: 'Landing', en: 'Landing page' },
    mode: 'persuade',
    detect: {
      es: ['landing', 'página de aterrizaje', 'sitio web', 'página web', 'portafolio'],
      en: ['landing', 'website', 'homepage', 'portfolio', 'marketing site'],
    },
    team: ['product', 'uxui', 'frontend', 'qa', 'auditor'],
    stack: [
      WEB_STACK,
      'No backend; a contact form posts nowhere unless the request names a service.',
      TEST_STACK,
    ],
    criteria: [product, ...uxui, webBuild, webServes, ...shots('frontend'), e2e, audit],
  },
  {
    id: 'webapp',
    name: { es: 'App web con backend', en: 'Web app with backend' },
    mode: 'operate',
    detect: {
      es: [
        'app web',
        'aplicación web',
        'aplicación',
        'plataforma',
        'gestor',
        'sistema de',
        'con login',
        'con backend',
      ],
      en: ['web app', 'application', 'platform', 'manager', 'with login', 'with backend', 'saas'],
    },
    team: ['product', 'architect', 'uxui', 'backend', 'frontend', 'qa', 'reviewer', 'auditor'],
    stack: [WEB_STACK, API_STACK, DB_STACK, TEST_STACK],
    criteria: [
      product,
      ...contract,
      ...uxui,
      ...backend,
      webBuild,
      webServes,
      proxied,
      ...shots('frontend'),
      e2e,
      review,
      audit,
    ],
  },
  {
    id: 'dashboard',
    name: { es: 'Panel de datos', en: 'Dashboard' },
    mode: 'operate',
    detect: {
      es: ['dashboard', 'panel', 'tablero', 'métricas', 'indicadores', 'reportes', 'kpi'],
      en: ['dashboard', 'metrics', 'analytics', 'kpi', 'reports', 'admin panel'],
    },
    team: [
      'product',
      'architect',
      'uxui',
      'data',
      'backend',
      'frontend',
      'qa',
      'reviewer',
      'auditor',
    ],
    stack: [
      WEB_STACK,
      'Charts: Observable Plot or Recharts, colored from the tokens; tables with tabular figures, sorting and empty states.',
      API_STACK,
      DB_STACK,
      TEST_STACK,
    ],
    criteria: [
      product,
      ...contract,
      ...uxui,
      {
        role: 'data',
        id: 'schema',
        text: `\`${PATHS.schema}\` contiene \`CREATE TABLE\``,
        evidence: 'file',
      },
      ...backend,
      webBuild,
      proxied,
      ...shots('frontend'),
      e2e,
      review,
      audit,
    ],
  },
  {
    id: 'api',
    name: { es: 'Servicio API', en: 'API service' },
    mode: null,
    detect: {
      es: ['api', 'servicio rest', 'endpoint', 'microservicio', 'webhook'],
      en: ['api', 'rest service', 'endpoint', 'microservice', 'webhook'],
    },
    team: ['product', 'architect', 'backend', 'qa', 'security', 'reviewer', 'docs', 'auditor'],
    stack: [
      API_STACK,
      DB_STACK,
      'Tests: Vitest + supertest for routes; @playwright/test request fixture for end-to-end contract tests.',
    ],
    criteria: [
      product,
      ...contract,
      ...backend,
      e2e,
      security,
      review,
      readme('/api/health'),
      audit,
    ],
  },
  {
    id: 'cli',
    name: { es: 'Herramienta de línea de comandos', en: 'CLI tool' },
    mode: null,
    detect: {
      es: ['cli', 'línea de comandos', 'terminal', 'script', 'comando'],
      en: ['cli', 'command line', 'command-line', 'terminal', 'script'],
    },
    team: ['product', 'architect', 'backend', 'qa', 'reviewer', 'docs', 'auditor'],
    stack: [
      'Node 24 + TypeScript at the project root, commander for arguments, a `bin` entry in package.json, built with tsc to dist/.',
      'Clear --help, exit codes (0 ok, 1 usage error, 2 failure), errors on stderr, NO_COLOR respected.',
      'Tests: Vitest, including running the built binary on sample input.',
    ],
    criteria: [
      product,
      ...contract.filter((c) => c.id === 'decisions'),
      { role: 'backend', id: 'build', text: '`npm run build` sale con 0', evidence: 'command' },
      {
        role: 'backend',
        id: 'help',
        text: '`node dist/cli.js --help` sale con 0',
        evidence: 'command',
      },
      { role: 'qa', id: 'tests', text: '`npm test` sale con 0', evidence: 'command' },
      review,
      readme('--help'),
      audit,
    ],
  },
  {
    id: 'native',
    name: { es: 'App móvil o de escritorio (web)', en: 'Mobile or desktop app (web tech)' },
    mode: 'operate',
    detect: {
      es: [
        'app móvil',
        'aplicación móvil',
        'app de escritorio',
        'android',
        'iphone',
        'ios',
        'instalable',
        'pwa',
      ],
      en: [
        'mobile app',
        'desktop app',
        'android',
        'iphone',
        'ios',
        'installable',
        'pwa',
        'electron',
      ],
    },
    team: ['product', 'architect', 'uxui', 'frontend', 'native', 'qa', 'reviewer', 'auditor'],
    stack: [
      WEB_STACK,
      'Native: an installable PWA (web app manifest, icons, service worker with an offline shell) built mobile-first; Capacitor or Electron configuration only when the request asks for a store or desktop binary (their builds need SDKs the computer lacks: prepare the config and document the build).',
      TEST_STACK,
    ],
    criteria: [
      product,
      ...contract.filter((c) => c.id === 'decisions'),
      ...uxui,
      webBuild,
      ...shots('frontend'),
      {
        role: 'native',
        id: 'manifest',
        text: '`web/public/manifest.webmanifest` contiene `"display"`',
        evidence: 'file',
      },
      {
        role: 'native',
        id: 'manifest-served',
        text: `\`GET :${W}/manifest.webmanifest\` responde 200`,
        evidence: 'http',
      },
      e2e,
      review,
      audit,
    ],
  },
  {
    id: 'game',
    name: { es: 'Juego', en: 'Game' },
    mode: 'experience',
    detect: {
      es: ['juego', 'videojuego', 'arcade', 'puzzle', 'trivia', 'puntaje'],
      en: ['game', 'arcade', 'puzzle', 'platformer', 'score'],
    },
    team: ['product', 'uxui', 'frontend', 'qa', 'auditor'],
    stack: [
      'Vite + TypeScript in web/; Canvas 2D with a fixed-timestep loop (Phaser only when sprites and physics are heavy); input for keyboard, pointer and touch; pause, restart and a visible score.',
      'Sound only after a user gesture, with a mute control; prefers-reduced-motion lowers effects.',
      TEST_STACK,
    ],
    criteria: [product, ...uxui.slice(0, 2), webBuild, ...shots('frontend'), e2e, audit],
  },
  {
    id: 'data-ai',
    name: { es: 'App de datos o IA', en: 'Data or AI app' },
    mode: 'operate',
    detect: {
      es: [
        'inteligencia artificial',
        'ia',
        'chatbot',
        'asistente',
        'resumir',
        'clasificar',
        'análisis de datos',
        'csv',
      ],
      en: ['ai', 'llm', 'chatbot', 'assistant', 'summarize', 'classify', 'data analysis', 'csv'],
    },
    team: [
      'product',
      'architect',
      'uxui',
      'data',
      'backend',
      'integrations',
      'frontend',
      'qa',
      'security',
      'reviewer',
      'auditor',
    ],
    stack: [
      WEB_STACK,
      API_STACK,
      DB_STACK,
      'AI: the model provider is called ONLY from the backend, its key read from process.env and listed in .env.example; without a key the backend answers from a deterministic mock so the app still works; streaming answers rendered progressively; timeouts and retries.',
      TEST_STACK,
    ],
    criteria: [
      product,
      ...contract,
      ...uxui,
      {
        role: 'data',
        id: 'schema',
        text: `\`${PATHS.schema}\` contiene \`CREATE TABLE\``,
        evidence: 'file',
      },
      ...backend,
      {
        role: 'integrations',
        id: 'env-example',
        text: '`.env.example` contiene `_API_KEY`',
        evidence: 'file',
      },
      webBuild,
      proxied,
      ...shots('frontend'),
      e2e,
      security,
      review,
      audit,
    ],
  },
];

export function factoryKindById(id: unknown): FactoryKind | null {
  return typeof id === 'string' ? (FACTORY_KINDS.find((k) => k.id === id) ?? null) : null;
}

const fold = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

/** The kind a request reads as (most phrase hits; earlier kinds win ties), or null. */
export function detectFactoryKind(request: string): FactoryKind | null {
  const text = fold(request).replace(/\s+/g, ' ');
  let best: { kind: FactoryKind; hits: number } | null = null;
  for (const kind of FACTORY_KINDS) {
    const hits = [...kind.detect.es, ...kind.detect.en].filter((p) =>
      new RegExp(
        `(^|[^a-z0-9])${fold(p).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^a-z0-9])`
      ).test(text)
    ).length;
    if (hits > 0 && (!best || hits > best.hits)) best = { kind, hits };
  }
  return best?.kind ?? null;
}

/** The kind as the planner reads it: team, stack and criteria templates. */
export function kindForPlanner(kind: FactoryKind): string {
  return [
    `Tipo «${kind.id}» (${kind.name.es}).`,
    `Equipo por defecto: ${kind.team.join(', ')}. Quita roles que este pedido no necesita y agrega otros solo con una razón concreta.`,
    'Stack (preferido, conocido y aburrido):',
    ...kind.stack.map((s) => `- ${s}`),
    'Plantillas de criterios (adáptalas al pedido; copia las especificaciones entre backticks tal cual):',
    ...kind.criteria.map((c) => `- ${c.role} [${c.evidence}] ${c.text}`),
  ].join('\n');
}
