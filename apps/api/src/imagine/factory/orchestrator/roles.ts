import type { RoleId, RoleSpec, ToolId } from '../types';

/**
 * The factory's 18 roles (design §4): phase, tools (permissions), whether the
 * role is an independent verifier, and the model tier the model router aims
 * for. Each role carries a one-line purpose; the full prompts are phase 2.
 *
 * Tool mapping from the design's table: «lectura» = fs_read + fs_list;
 * «fs_*» = fs_read, fs_write, fs_edit, fs_list; «proc_*» = proc_start,
 * proc_stop, proc_logs; «preview_*» = preview_fetch, preview_screenshot;
 * «git» = git_checkpoint + git_diff. research's «web» has no runtime tool yet
 * (design §2 lists none), so it reads and runs read-only commands. data is
 * «design/build»: it is registered in `design` (its contracts come before the
 * builders), and the planner may still give it build tasks.
 *
 * Phase 2 (docs/imagine.md, «Fábrica: roles y diseño»): product and release
 * also write files (product: docs/product.md; release: CHANGELOG.md and the
 * release notes). Tasks only hand work on through the repository, so a role
 * that cannot write would lose everything it decided.
 */

const READ: ToolId[] = ['fs_read', 'fs_list'];
const FS: ToolId[] = ['fs_read', 'fs_write', 'fs_edit', 'fs_list'];
const PROC: ToolId[] = ['proc_start', 'proc_stop', 'proc_logs'];
const PREVIEW: ToolId[] = ['preview_fetch', 'preview_screenshot'];
const GIT: ToolId[] = ['git_checkpoint', 'git_diff'];

export interface RoleEntry extends RoleSpec {
  /** One line: what the role is for (the planner and the Mesa show it). */
  purpose: string;
}

export const ROLE_REGISTRY: Readonly<Record<RoleId, RoleEntry>> = {
  product: {
    id: 'product',
    phase: 'discovery',
    tools: [...READ, 'fs_write', 'fs_edit', 'ask_human'],
    tier: 'light',
    purpose: 'Entiende el pedido, el público y qué significa «terminado».',
  },
  requirements: {
    id: 'requirements',
    phase: 'discovery',
    tools: [...READ, 'fs_write'],
    tier: 'light',
    purpose: 'Convierte el pedido en requisitos y criterios de aceptación verificables.',
  },
  research: {
    id: 'research',
    phase: 'discovery',
    tools: [...READ, 'exec'],
    tier: 'light',
    purpose: 'Investiga referencias, librerías y restricciones antes de decidir.',
  },
  architect: {
    id: 'architect',
    phase: 'design',
    tools: [...FS, 'exec'],
    tier: 'advanced',
    purpose: 'Define la estructura, el stack y los contratos (API, datos) que siguen los demás.',
  },
  uxui: {
    id: 'uxui',
    phase: 'design',
    tools: [...FS, ...PREVIEW],
    tier: 'advanced',
    purpose: 'Define el sistema de diseño (tokens, tipografía, componentes) y las pantallas.',
  },
  data: {
    id: 'data',
    phase: 'design',
    tools: [...FS, 'exec'],
    tier: 'advanced',
    purpose: 'Diseña el esquema de datos, las migraciones y los datos de ejemplo.',
  },
  backend: {
    id: 'backend',
    phase: 'build',
    tools: [...FS, 'exec', ...PROC, 'preview_fetch'],
    tier: 'advanced',
    purpose: 'Construye la API y la lógica del servidor contra el contrato.',
  },
  frontend: {
    id: 'frontend',
    phase: 'build',
    tools: [...FS, 'exec', ...PROC, ...PREVIEW],
    tier: 'advanced',
    purpose: 'Construye la interfaz siguiendo el sistema de diseño y el contrato.',
  },
  native: {
    id: 'native',
    phase: 'build',
    tools: [...FS, 'exec'],
    tier: 'advanced',
    purpose: 'Construye la app móvil o de escritorio cuando el proyecto la pide.',
  },
  integrations: {
    id: 'integrations',
    phase: 'build',
    tools: [...FS, 'exec', ...PROC],
    tier: 'advanced',
    purpose: 'Conecta servicios externos (pagos, correo, autenticación) de forma segura.',
  },
  qa: {
    id: 'qa',
    phase: 'verify',
    tools: ['exec', ...PROC, ...PREVIEW],
    independent: true,
    tier: 'light',
    purpose: 'Prueba la app en marcha contra los criterios de aceptación.',
  },
  security: {
    id: 'security',
    phase: 'verify',
    tools: ['fs_read', 'exec'],
    independent: true,
    tier: 'advanced',
    purpose: 'Audita dependencias, secretos y entradas inseguras.',
  },
  performance: {
    id: 'performance',
    phase: 'verify',
    tools: ['exec', 'preview_fetch'],
    independent: true,
    tier: 'light',
    purpose: 'Mide tiempos de carga y respuesta y señala los cuellos de botella.',
  },
  reviewer: {
    id: 'reviewer',
    phase: 'verify',
    tools: ['fs_read', 'git_diff'],
    independent: true,
    tier: 'advanced',
    purpose: 'Revisa el código y los cambios contra el contrato y las buenas prácticas.',
  },
  devops: {
    id: 'devops',
    phase: 'deliver',
    tools: [...FS, 'exec', ...PROC],
    tier: 'light',
    purpose: 'Deja la app corriendo en la vista previa y preparada para desplegar.',
  },
  docs: {
    id: 'docs',
    phase: 'deliver',
    tools: [...FS],
    tier: 'light',
    purpose: 'Escribe el README y cómo usar, configurar y continuar el proyecto.',
  },
  release: {
    id: 'release',
    phase: 'deliver',
    tools: [...READ, 'fs_write', 'fs_edit', ...GIT, 'ask_human'],
    tier: 'light',
    purpose: 'Prepara la entrega y pide tu aprobación antes de publicar o desplegar.',
  },
  auditor: {
    id: 'auditor',
    phase: 'verify',
    tools: [...READ, ...PREVIEW],
    independent: true,
    tier: 'light',
    purpose: 'Compara el resultado final con tu pedido original.',
  },
};

export const ROLE_IDS = Object.keys(ROLE_REGISTRY) as RoleId[];

export function isRoleId(x: unknown): x is RoleId {
  return typeof x === 'string' && Object.prototype.hasOwnProperty.call(ROLE_REGISTRY, x);
}

export function roleSpec(id: RoleId): RoleEntry {
  return ROLE_REGISTRY[id];
}

/** Roles whose tasks need the person's approval by default, and of which kind. */
export const ROLE_APPROVAL: Partial<Record<RoleId, 'publish' | 'deploy'>> = {
  release: 'publish',
};

/**
 * The auditor is the final verification (design §5 step 7): it runs after
 * delivery and is not part of the quality gate that guards delivery.
 */
export function isGateRole(id: RoleId): boolean {
  return ROLE_REGISTRY[id].phase === 'verify' && id !== 'auditor';
}
