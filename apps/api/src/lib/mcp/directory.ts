/**
 * Connectors directory (Ajustes → Conectores): remote MCP servers that
 * implement the MCP authorization spec (OAuth 2.1 + PKCE, protected resource
 * metadata, dynamic client registration), so the user connects them in a
 * popup without pasting keys.
 *
 * Curation rule: an entry is listed only when its public remote endpoint is
 * documented by the vendor AND its authorization server advertises a
 * `registration_endpoint` (checked 2026-11-09; the doc URL of each entry is
 * the source). GitHub is the exception: it uses our own GitHub App
 * (static-clients.ts) and is listed only when its keys are set. Services that
 * need a pre-registered OAuth app (HubSpot, Box, Dropbox), only accept allowlisted clients (Figma, Vercel,
 * Intercom's redirect allowlist) or whose documented endpoint did not answer
 * (PayPal) are left out: they can still be added with «Agregar por URL» or as
 * a custom connector with a token. See docs/connectors.md.
 *
 * The MCP Registry sync (registry.ts) adds verified entries behind these
 * (`source: 'registry'`, ids `reg:<slug>`); curated entries win for the same
 * host or vendor domain.
 *
 * Logos: the web draws Simple Icons marks; `icon` covers the rest.
 * `scopes` empty = request what the server advertises.
 */

export type DirectoryCategory =
  | 'projects'
  | 'docs'
  | 'dev'
  | 'data'
  | 'payments'
  | 'design'
  | 'web'
  | 'productivity'
  | 'automation'
  /** Registry entries whose metadata matches no other category. */
  | 'other';

/** Where a directory entry comes from: this file or the MCP Registry sync. */
export type DirectorySource = 'curated' | 'registry';

/**
 * Logo sent to the web (ConnectorLogo): a Simple Icons path or an image URL
 * (our own icon route, never a third-party URL).
 */
export type DirectoryLogo =
  | { kind: 'svg'; path: string; hex: string }
  | { kind: 'img'; url: string };

export interface DirectoryEntry {
  /** Stable id stored on McpServer.catalogId. */
  id: string;
  name: string;
  /** One or two letters drawn as the monochrome mark. */
  mark: string;
  category: DirectoryCategory;
  /** Short neutral description, Spanish (the UI locale fallback). */
  description: { es: string; en: string };
  url: string;
  scopes: string[];
  /** Vendor documentation that lists the endpoint. */
  docs: string;
  /** Workspace admins may have to allow the connection first. */
  adminApproval?: boolean;
  /**
   * Vendor's own raster icon, served through GET /mcp/directory/:id/icon, for
   * brands whose mark is not in Simple Icons (the web draws the rest).
   */
  icon?: string;
  /**
   * Env vars that must be set for the entry to be listed and connectable: our
   * own OAuth app for servers without dynamic registration (static-clients.ts).
   */
  requiresEnv?: string[];
  /** Absent = 'curated'. */
  source?: DirectorySource;
  /** Registry entries: who runs the server (its domain), shown on the card. */
  publisher?: string;
  /** Registry entries: 'oauth' (popup) or 'none' (no sign-in needed). Curated = 'oauth'. */
  auth?: 'oauth' | 'none';
  logo?: DirectoryLogo;
}

export const CONNECTOR_DIRECTORY: readonly DirectoryEntry[] = [
  {
    // GitHub's official remote MCP server. Its authorization server has no
    // dynamic registration, so it signs in with our GitHub App
    // («Roundtable by wonder.red», static-clients.ts); hidden without its keys.
    id: 'github',
    name: 'GitHub',
    mark: 'GH',
    category: 'dev',
    description: {
      es: 'Repositorios, issues y pull requests.',
      en: 'Repositories, issues and pull requests.',
    },
    url: 'https://api.githubcopilot.com/mcp/',
    scopes: [],
    docs: 'https://github.com/github/github-mcp-server',
    requiresEnv: ['GITHUB_CONNECTOR_CLIENT_ID', 'GITHUB_CONNECTOR_CLIENT_SECRET'],
  },
  {
    id: 'linear',
    name: 'Linear',
    mark: 'Li',
    category: 'projects',
    description: {
      es: 'Issues, proyectos y ciclos del equipo.',
      en: 'Issues, projects and cycles for your team.',
    },
    url: 'https://mcp.linear.app/mcp',
    scopes: [],
    docs: 'https://linear.app/docs/mcp',
  },
  {
    id: 'notion',
    name: 'Notion',
    mark: 'N',
    category: 'docs',
    description: {
      es: 'Lee, busca y crea páginas y bases de datos.',
      en: 'Read, search and create pages and databases.',
    },
    url: 'https://mcp.notion.com/mcp',
    scopes: [],
    docs: 'https://developers.notion.com/docs/mcp',
  },
  {
    id: 'atlassian',
    name: 'Atlassian',
    mark: 'At',
    category: 'projects',
    description: {
      es: 'Issues de Jira y páginas de Confluence.',
      en: 'Jira issues and Confluence pages.',
    },
    url: 'https://mcp.atlassian.com/v2/mcp',
    scopes: [],
    docs: 'https://support.atlassian.com/',
    adminApproval: true,
  },
  {
    id: 'asana',
    name: 'Asana',
    mark: 'As',
    category: 'projects',
    description: { es: 'Tareas, proyectos y objetivos.', en: 'Tasks, projects and goals.' },
    url: 'https://mcp.asana.com/v2/mcp',
    scopes: [],
    docs: 'https://developers.asana.com/docs/using-asanas-mcp-server',
  },
  {
    id: 'clickup',
    name: 'ClickUp',
    mark: 'Cu',
    category: 'projects',
    description: { es: 'Tareas, docs y espacios de trabajo.', en: 'Tasks, docs and workspaces.' },
    url: 'https://mcp.clickup.com/mcp',
    scopes: [],
    docs: 'https://developer.clickup.com/',
  },
  {
    id: 'monday',
    name: 'monday.com',
    mark: 'mo',
    category: 'projects',
    description: {
      es: 'Tableros, elementos y flujos de trabajo.',
      en: 'Boards, items and workflows.',
    },
    url: 'https://mcp.monday.com/mcp',
    scopes: [],
    docs: 'https://developer.monday.com/api-reference/docs/integrate-with-monday-mcp',
    icon: 'https://cdn.prod.website-files.com/656da6fea306219773d04208/65af6bd6e742d497b5f23f69_645898132bbaac20f1963919_256x256.png',
    adminApproval: true,
  },
  {
    id: 'todoist',
    name: 'Todoist',
    mark: 'Td',
    category: 'productivity',
    description: { es: 'Tareas y proyectos personales.', en: 'Personal tasks and projects.' },
    url: 'https://ai.todoist.net/mcp',
    scopes: [],
    docs: 'https://github.com/Doist/todoist-mcp',
  },
  {
    id: 'granola',
    name: 'Granola',
    mark: 'Gr',
    category: 'productivity',
    description: {
      es: 'Busca en tus notas y transcripciones de reuniones.',
      en: 'Search your meeting notes and transcripts.',
    },
    url: 'https://mcp.granola.ai/mcp',
    scopes: [],
    docs: 'https://docs.granola.ai/',
    icon: 'https://www.granola.ai/favicon/apple-touch-icon.png',
  },
  {
    id: 'airtable',
    name: 'Airtable',
    mark: 'Ai',
    category: 'data',
    description: { es: 'Bases, tablas y registros.', en: 'Bases, tables and records.' },
    url: 'https://mcp.airtable.com/mcp',
    scopes: [],
    docs: 'https://airtable.com/developers',
    adminApproval: true,
  },
  {
    id: 'supabase',
    name: 'Supabase',
    mark: 'Sb',
    category: 'data',
    description: {
      es: 'Proyectos Postgres: SQL, migraciones y registros.',
      en: 'Postgres projects: SQL, migrations and logs.',
    },
    url: 'https://mcp.supabase.com/mcp',
    scopes: [],
    docs: 'https://supabase.com/docs/guides/getting-started/mcp',
  },
  {
    id: 'neon',
    name: 'Neon',
    mark: 'Ne',
    category: 'data',
    description: {
      es: 'Postgres serverless: proyectos, ramas y consultas.',
      en: 'Serverless Postgres: projects, branches and queries.',
    },
    url: 'https://mcp.neon.tech/mcp',
    scopes: [],
    docs: 'https://neon.com/docs/ai/neon-mcp-server',
  },
  {
    id: 'huggingface',
    name: 'Hugging Face',
    mark: 'HF',
    category: 'data',
    description: {
      es: 'Busca modelos, datasets, Spaces y papers.',
      en: 'Search models, datasets, Spaces and papers.',
    },
    url: 'https://huggingface.co/mcp',
    scopes: [],
    docs: 'https://huggingface.co/docs/hub/hf-mcp-server',
  },
  {
    id: 'sentry',
    name: 'Sentry',
    mark: 'Se',
    category: 'dev',
    description: {
      es: 'Errores, eventos y trazas de tus apps.',
      en: 'Errors, events and traces from your apps.',
    },
    url: 'https://mcp.sentry.dev/mcp',
    scopes: [],
    docs: 'https://mcp.sentry.dev',
  },
  {
    id: 'cloudflare',
    name: 'Cloudflare',
    mark: 'Cf',
    category: 'dev',
    description: {
      es: 'Recursos de tu cuenta de Cloudflare.',
      en: 'Your Cloudflare account resources.',
    },
    url: 'https://mcp.cloudflare.com/mcp',
    scopes: [],
    docs: 'https://developers.cloudflare.com/agents/model-context-protocol/mcp-servers-for-cloudflare/',
  },
  {
    id: 'netlify',
    name: 'Netlify',
    mark: 'Nf',
    category: 'dev',
    description: {
      es: 'Sitios, despliegues y configuración.',
      en: 'Sites, deploys and configuration.',
    },
    url: 'https://mcp.netlify.com/mcp',
    scopes: [],
    docs: 'https://docs.netlify.com/build/build-with-ai/netlify-mcp-server/',
  },
  {
    id: 'stripe',
    name: 'Stripe',
    mark: 'St',
    category: 'payments',
    description: {
      es: 'Pagos, clientes y facturación.',
      en: 'Payments, customers and billing.',
    },
    url: 'https://mcp.stripe.com',
    scopes: [],
    docs: 'https://docs.stripe.com/mcp',
  },
  {
    id: 'square',
    name: 'Square',
    mark: 'Sq',
    category: 'payments',
    description: {
      es: 'Pagos, catálogo, pedidos y clientes.',
      en: 'Payments, catalog, orders and customers.',
    },
    url: 'https://mcp.squareup.com/mcp',
    scopes: [],
    docs: 'https://developer.squareup.com/docs/mcp',
  },
  {
    id: 'canva',
    name: 'Canva',
    mark: 'Ca',
    category: 'design',
    description: { es: 'Crea y edita diseños.', en: 'Create and edit designs.' },
    url: 'https://mcp.canva.com/mcp',
    scopes: [],
    docs: 'https://www.canva.dev/docs/mcp/',
    icon: 'https://static.canva.com/static/images/apple-touch-180x180-1.png',
  },
  {
    id: 'miro',
    name: 'Miro',
    mark: 'Mi',
    category: 'design',
    description: {
      es: 'Tableros, diagramas y notas adhesivas.',
      en: 'Boards, diagrams and sticky notes.',
    },
    url: 'https://mcp.miro.com',
    scopes: [],
    docs: 'https://developers.miro.com/docs/miro-mcp',
  },
  {
    id: 'webflow',
    name: 'Webflow',
    mark: 'Wf',
    category: 'web',
    description: {
      es: 'Sitios, colecciones CMS y páginas.',
      en: 'Sites, CMS collections and pages.',
    },
    url: 'https://mcp.webflow.com/mcp',
    scopes: [],
    docs: 'https://developers.webflow.com/mcp',
  },
  {
    id: 'wix',
    name: 'Wix',
    mark: 'Wx',
    category: 'web',
    description: { es: 'Tus sitios y su contenido.', en: 'Your sites and their content.' },
    url: 'https://mcp.wix.com/mcp',
    scopes: [],
    docs: 'https://dev.wix.com/',
  },
  {
    id: 'zapier',
    name: 'Zapier',
    mark: 'Za',
    category: 'automation',
    description: {
      es: 'Acciones en miles de apps.',
      en: 'Actions across thousands of apps.',
    },
    url: 'https://mcp.zapier.com/api/v1/connect',
    scopes: [],
    docs: 'https://docs.zapier.com/mcp',
  },
];

/** Whether an entry's own OAuth app is configured (always true without `requiresEnv`). */
export function isEntryAvailable(
  entry: DirectoryEntry,
  env: NodeJS.ProcessEnv = process.env
): boolean {
  return (entry.requiresEnv ?? []).every((name) => Boolean(env[name]?.trim()));
}

/** The curated entries this instance can connect (listed in the directory). */
export function availableCuratedEntries(env: NodeJS.ProcessEnv = process.env): DirectoryEntry[] {
  return CONNECTOR_DIRECTORY.filter((e) => isEntryAvailable(e, env));
}

export function findDirectoryEntry(id: string): DirectoryEntry | undefined {
  const entry = CONNECTOR_DIRECTORY.find((e) => e.id === id);
  return entry && isEntryAvailable(entry) ? entry : undefined;
}
