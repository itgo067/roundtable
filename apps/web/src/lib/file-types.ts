/**
 * File-type whitelist for chat attachments: images, PDFs and the documents the
 * API can read as text (Office, OpenDocument, EPUB, LaTeX, data and text files;
 * see docs/deliverables.md, "Reading attachments"). The `accept` attribute on
 * the `<input type="file">` is advisory — the user can still pick "All files"
 * in the OS picker — so this module is the single source of truth used by BOTH
 * the file picker path and the drag-and-drop path to filter what actually gets
 * attached.
 *
 * Documents are matched by extension too: browsers often send an empty or
 * generic MIME type for .md, .tex, .odt and similar files.
 */

export const ALLOWED_MIME_PREFIXES = ['image/*', 'application/pdf'] as const;

/** Document extensions the API extracts text from. */
export const DOCUMENT_EXTENSIONS = [
  'docx',
  'doc',
  'odt',
  'rtf',
  'xlsx',
  'xls',
  'ods',
  'csv',
  'tsv',
  'pptx',
  'ppt',
  'odp',
  'txt',
  'md',
  'json',
  'xml',
  'yaml',
  'yml',
  'html',
  'htm',
  'epub',
  'tex',
  'bib',
] as const;

/** Value for the file input's `accept` attribute. */
export const ACCEPT_ATTRIBUTE = [
  ...ALLOWED_MIME_PREFIXES,
  ...DOCUMENT_EXTENSIONS.map((e) => `.${e}`),
].join(',');

function extensionOf(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot === -1 ? '' : name.slice(dot + 1).toLowerCase();
}

/** Returns true if the file can be attached to a chat message. */
export function isAllowedFile(file: File): boolean {
  if ((DOCUMENT_EXTENSIONS as readonly string[]).includes(extensionOf(file.name))) return true;
  const type = file.type;
  if (!type) return false;
  return ALLOWED_MIME_PREFIXES.some((allowed) => {
    if (allowed.endsWith('/*')) {
      // Wildcard: "image/*" matches "image/jpeg", "image/png", etc.
      const prefix = allowed.slice(0, -1); // "image/"
      return type.startsWith(prefix);
    }
    return type === allowed;
  });
}

export interface FileFilterResult {
  allowed: File[];
  rejected: File[];
}

/** Splits a list of files into allowed and rejected buckets. Order preserved. */
export function filterAllowedFiles(files: File[]): FileFilterResult {
  const allowed: File[] = [];
  const rejected: File[] = [];
  for (const file of files) {
    if (isAllowedFile(file)) allowed.push(file);
    else rejected.push(file);
  }
  return { allowed, rejected };
}
