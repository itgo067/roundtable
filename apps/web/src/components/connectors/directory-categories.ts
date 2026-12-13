/** Categories of the connectors directory (apps/api/src/lib/mcp/directory.ts). */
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
  | 'other';

/** Chip order of the category filter. */
export const DIRECTORY_CATEGORIES: readonly DirectoryCategory[] = [
  'projects',
  'docs',
  'productivity',
  'dev',
  'data',
  'design',
  'web',
  'payments',
  'automation',
  'other',
];
