/**
 * DEV-ONLY fixtures for the Settings screens (see fixtures.ts). Return
 * undefined to let the next responder answer.
 * Settings: /preview.html?route=/settings?tab=providers (or connectors, …).
 */
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();

const tool = (
  name: string,
  description: string,
  readOnly: boolean,
  extra: Partial<Record<'autoApproved' | 'destructive' | 'enabled', boolean>> = {}
) => {
  const enabled = extra.enabled ?? true;
  const autoApproved = extra.autoApproved ?? false;
  return {
    name,
    title: null,
    description,
    exposedName: `mcp__x__${name}`,
    readOnly,
    destructive: extra.destructive ?? false,
    enabled,
    autoApproved,
    offered: enabled,
    needsApproval: enabled && !readOnly && !autoApproved,
  };
};

const MCP_SERVERS = [
  {
    id: 'srv-notion',
    name: 'Notion',
    slug: 'notion',
    url: 'https://mcp.notion.com/mcp',
    transport: 'auto',
    enabled: true,
    catalogId: 'notion',
    auth: { type: 'oauth', headerName: null, masked: null },
    toolsFetchedAt: ago(90),
    lastError: null,
    tools: [
      tool('search', 'Busca páginas y bases de datos de tu espacio.', true),
      tool('create_page', 'Crea una página nueva en una base de datos.', false, {
        autoApproved: true,
      }),
      tool('update_page', 'Cambia propiedades o contenido de una página.', false),
      tool('delete_block', 'Elimina un bloque de una página.', false, { destructive: true }),
    ],
  },
  {
    id: 'srv-linear',
    name: 'Linear',
    slug: 'linear',
    url: 'https://mcp.linear.app/sse',
    transport: 'sse',
    enabled: false,
    auth: { type: 'none', headerName: null, masked: null },
    toolsFetchedAt: ago(60 * 24 * 3),
    lastError: null,
    tools: [tool('list_issues', 'Lista issues de tus equipos.', true)],
  },
];

const entry = (
  id: string,
  name: string,
  mark: string,
  category: string,
  es: string,
  connected?: { serverId: string; tools: number }
) => ({
  id,
  name,
  mark,
  category,
  description: { es, en: es },
  url: `https://mcp.${id}.example/mcp`,
  docs: `https://${id}.example/docs/mcp`,
  adminApproval: false,
  serverId: connected?.serverId ?? null,
  toolCount: connected?.tools ?? 0,
  enabledToolCount: connected?.tools ?? 0,
  lastError: null,
});

const DIRECTORY = (empty: boolean) => [
  entry(
    'notion',
    'Notion',
    'N',
    'docs',
    'Lee, busca y crea páginas y bases de datos.',
    empty ? undefined : { serverId: 'srv-notion', tools: 4 }
  ),
  entry('linear', 'Linear', 'Li', 'projects', 'Issues, proyectos y ciclos del equipo.'),
  entry('asana', 'Asana', 'As', 'projects', 'Tareas, proyectos y objetivos.'),
  entry('atlassian', 'Atlassian', 'At', 'projects', 'Issues de Jira y páginas de Confluence.'),
  entry('sentry', 'Sentry', 'Se', 'dev', 'Errores, eventos y trazas de tus apps.'),
  entry('supabase', 'Supabase', 'Sb', 'data', 'Proyectos Postgres: SQL, migraciones y registros.'),
  entry('stripe', 'Stripe', 'St', 'payments', 'Pagos, clientes y facturación.'),
  entry('canva', 'Canva', 'Ca', 'design', 'Crea y edita diseños.'),
  // Community entries (MCP Registry): long names, long publishers, long text.
  {
    ...entry(
      'reg:affiliate',
      'Affiliate Networks Reporting for Agencies',
      'AN',
      'other',
      'Affiliate network reporting in your AI client. Bring your own keys. Most adapters experimental, and this description keeps going well past three lines on a narrow card.'
    ),
    source: 'registry' as const,
    publisher: 'agenticaffiliate-reporting.ai',
  },
  {
    ...entry(
      'reg:agentdm',
      'AgentDM: Agent to agent messaging',
      'AD',
      'productivity',
      'Agent communication platform for agent to agent messaging via MCP.'
    ),
    source: 'registry' as const,
    publisher: 'agentdm.ai',
  },
];

/**
 * Ajustes → Computadora: ?scenario=computer-capped (default: a capped pool,
 * on), computer-self-on, computer-self-off, computer-desktop
 * (route=/settings?tab=computer).
 */
const CAPABILITIES = (scenario: string) => {
  if (scenario === 'computer-self-on')
    return {
      edition: 'self_host',
      computer: true,
      computerKind: 'self',
      computerPool: true,
    };
  if (scenario === 'computer-self-off')
    return {
      edition: 'self_host',
      computer: false,
      computerKind: 'self',
      computerPool: false,
    };
  if (scenario === 'computer-desktop')
    return {
      edition: 'desktop',
      computer: false,
      computerKind: 'local',
      computerPool: false,
    };
  return {
    edition: 'self_host',
    computer: true,
    computerKind: 'self',
    computerPool: true,
  };
};

const GiB = 1024 ** 3;
const MiB = 1024 ** 2;

const COMPUTER = (scenario: string) =>
  scenario === 'computer-self-on'
    ? {
        available: true,
        state: 'asleep',
        resources: {
          id: 'pool',
          vcpu: 1,
          ramGb: 2,
          diskGb: 10,
          persistent: true,
          idleMinutes: 15,
          monthlyHours: null,
        },
        usage: null,
        lastActiveAt: ago(60 * 5),
        hours: {
          period: '2026-11',
          usedSeconds: 6 * 3600,
          limitSeconds: null,
          planHours: null,
          resetsAt: '2026-12-01T00:00:00.000Z',
          exhausted: false,
        },
      }
    : {
        available: true,
        state: 'awake',
        resources: {
          id: 'pool',
          vcpu: 1,
          ramGb: 1,
          diskGb: 2,
          persistent: false,
          idleMinutes: 10,
          monthlyHours: 40,
        },
        usage: {
          cpuPercent: 18.6,
          memory: { usedBytes: 340 * MiB, limitBytes: GiB },
          disk: { usedBytes: 0.6 * GiB, limitBytes: 2 * GiB, overQuota: false },
        },
        lastActiveAt: ago(1),
        hours: {
          period: '2026-11',
          usedSeconds: 12.5 * 3600,
          limitSeconds: 40 * 3600,
          planHours: 40,
          resetsAt: '2026-12-01T00:00:00.000Z',
          exhausted: false,
        },
      };

export function respondSettings(path: string, scenario: string): unknown {
  const empty = scenario === 'empty';
  if (path.startsWith('/capabilities')) return CAPABILITIES(scenario);
  if (path === '/computer' || path.startsWith('/computer/')) return COMPUTER(scenario);
  if (path.startsWith('/mcp/directory')) return { entries: DIRECTORY(empty) };
  if (path.startsWith('/providers/health'))
    return {
      health: {
        anthropic: { ok: true, checkedAt: ago(2) },
        openai: {
          ok: false,
          error: 'You exceeded your current quota, please check your plan and billing details.',
          checkedAt: ago(2),
        },
      },
    };
  if (path === '/integrations/google')
    return {
      available: true,
      gmailAvailable: false,
      connected: !empty,
      email: empty ? null : 'ana@example.com',
      connectedAt: empty ? null : ago(60 * 24 * 12),
      calendar: !empty,
      gmail: false,
      needsReconnect: false,
    };
  if (path.startsWith('/mcp/servers'))
    return { servers: empty ? [] : MCP_SERVERS, allowPrivateNetworks: false };
  if (path.startsWith('/memory'))
    return empty
      ? []
      : [
          {
            id: 'm1',
            content: 'Prefiere respuestas breves y en español neutro.',
            tags: ['preferencia'],
            createdAt: ago(60 * 24 * 20),
            updatedAt: ago(60 * 24 * 20),
          },
          {
            id: 'm2',
            content: 'Trabaja en el lanzamiento de la nueva web para diciembre.',
            tags: ['proyecto', 'web'],
            createdAt: ago(60 * 24 * 3),
            updatedAt: ago(60 * 24 * 3),
          },
        ];
  if (path.startsWith('/auth/sessions'))
    return {
      sessions: [
        {
          id: 's1',
          userAgent: 'Mozilla/5.0 (Macintosh) Chrome/131.0',
          ip: '190.95.12.4',
          lastSeenAt: ago(1),
          createdAt: ago(60 * 24 * 2),
          expiresAt: ago(-60 * 24 * 28),
        },
        {
          id: 's2',
          userAgent: 'Mozilla/5.0 (iPhone) Safari/605.1',
          ip: '190.95.12.4',
          lastSeenAt: ago(60 * 5),
          createdAt: ago(60 * 24 * 9),
          expiresAt: ago(-60 * 24 * 21),
        },
      ],
    };
  if (path.startsWith('/council/config'))
    return empty
      ? null
      : { mode: 'manual', modelIds: ['anthropic:claude-sonnet-4-5', 'openai:gpt-5'] };
  return undefined;
}
