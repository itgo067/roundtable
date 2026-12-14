import { apiBlob } from './api-client';

/** Metadata of a file produced by the `create_file` tool (no bytes). */
export interface DeliverableFile {
  id: string;
  filename: string;
  format: string;
  mimeType: string;
  size: number;
  conversationId?: string | null;
  createdAt?: string;
}

export interface DeliverableList {
  files: DeliverableFile[];
  usedBytes: number;
  quotaBytes: number;
}

/**
 * One entry per file name: when the agent rewrites the same file in a mesa
 * (iterating on a deck, fixing a table) the user sees ONE file, the latest,
 * with how many versions it took. Order of first appearance is kept.
 */
export function latestVersions<T extends { filename: string }>(
  files: readonly T[]
): Array<T & { versions: number }> {
  const byName = new Map<string, T & { versions: number }>();
  for (const f of files) {
    const prev = byName.get(f.filename);
    byName.set(f.filename, { ...f, versions: (prev?.versions ?? 0) + 1 });
  }
  return [...byName.values()];
}

/** Human file size: `512 B`, `12.3 KB`, `4.1 MB` (locale-aware decimals). */
export function formatBytes(bytes: number, locale?: string): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB'];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  const digits = value < 10 ? 1 : 0;
  return `${value.toLocaleString(locale, { maximumFractionDigits: digits, minimumFractionDigits: 0 })} ${units[unit]}`;
}

export function deliverableDownloadPath(id: string): string {
  return `/deliverables/${encodeURIComponent(id)}/download`;
}

/**
 * Downloads a deliverable with the user's token (the endpoint needs the
 * Authorization header, so a plain link would 401) and hands it to the
 * browser as a file save.
 */
export async function downloadDeliverable(id: string, filename: string): Promise<void> {
  const blob = await apiBlob(deliverableDownloadPath(id));
  const url = URL.createObjectURL(blob);
  try {
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.rel = 'noopener';
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    a.remove();
  } finally {
    // Give the browser a tick to start the download before revoking.
    setTimeout(() => URL.revokeObjectURL(url), 1_000);
  }
}

/** Reads a `create_file` tool result; null when it is an error or still running. */
export function readCreateFileResult(result: unknown): DeliverableFile | null {
  if (!result || typeof result !== 'object') return null;
  const r = result as Partial<DeliverableFile> & { error?: unknown };
  if (r.error || typeof r.id !== 'string' || typeof r.filename !== 'string') return null;
  return {
    id: r.id,
    filename: r.filename,
    format: typeof r.format === 'string' ? r.format : '',
    mimeType: typeof r.mimeType === 'string' ? r.mimeType : '',
    size: typeof r.size === 'number' ? r.size : 0,
  };
}
