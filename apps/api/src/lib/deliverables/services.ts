/**
 * Clients for the two optional internal document services (docker-compose,
 * internal network only):
 *
 * - Gotenberg (`GOTENBERG_URL`, MIT): HTML → PDF through Chromium (the
 *   polished PDF path), PDF merge, office → PDF through LibreOffice (deck PDF
 *   export) and HTML → PNG screenshots (charts, raster fallbacks).
 * - Converter (`CONVERTER_URL`, docker/converter): headless LibreOffice for
 *   format-to-format conversion (docx → doc/odt/rtf, xlsx → xls/ods,
 *   pptx → ppt/odp, and legacy uploads → modern formats for reading).
 *
 * Both are optional: when the variable is unset the caller degrades (pdfkit
 * fallback for PDF) or reports the format as unavailable. Nothing here ever
 * talks to a user-supplied URL; the base URLs come from the operator's env.
 */

export class ServiceUnavailableError extends Error {
  readonly service: 'gotenberg' | 'converter';
  constructor(service: 'gotenberg' | 'converter', message: string) {
    super(message);
    this.name = 'ServiceUnavailableError';
    this.service = service;
  }
}

export class ServiceError extends Error {}

const TIMEOUT_MS = 90_000;

function baseUrl(name: 'GOTENBERG_URL' | 'CONVERTER_URL'): string | undefined {
  const raw = process.env[name]?.trim();
  return raw ? raw.replace(/\/+$/, '') : undefined;
}

export function gotenbergAvailable(): boolean {
  return Boolean(baseUrl('GOTENBERG_URL'));
}

export function converterAvailable(): boolean {
  return Boolean(baseUrl('CONVERTER_URL'));
}

export interface FormFile {
  name: string;
  data: Buffer | string;
  type?: string;
}

async function post(
  service: 'gotenberg' | 'converter',
  url: string,
  body: FormData | Buffer,
  signal?: AbortSignal
): Promise<Buffer> {
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  let response: Response;
  try {
    response = await fetch(url, {
      method: 'POST',
      body: body instanceof Buffer ? new Uint8Array(body) : body,
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      ...(body instanceof Buffer
        ? { headers: { 'content-type': 'application/octet-stream' } }
        : {}),
    });
  } catch (err) {
    throw new ServiceUnavailableError(
      service,
      `${service} is unreachable: ${(err as Error).message}`
    );
  }
  if (!response.ok) {
    const detail = (await response.text().catch(() => '')).slice(0, 300);
    throw new ServiceError(`${service} answered ${response.status}${detail ? `: ${detail}` : ''}`);
  }
  return Buffer.from(await response.arrayBuffer());
}

function form(files: FormFile[], fields: Record<string, string>): FormData {
  const fd = new FormData();
  for (const f of files) {
    const data = typeof f.data === 'string' ? Buffer.from(f.data, 'utf8') : f.data;
    fd.append(
      'files',
      new Blob([new Uint8Array(data)], { type: f.type ?? 'application/octet-stream' }),
      f.name
    );
  }
  for (const [k, v] of Object.entries(fields)) fd.append(k, v);
  return fd;
}

function gotenberg(): string {
  const url = baseUrl('GOTENBERG_URL');
  if (!url) throw new ServiceUnavailableError('gotenberg', 'GOTENBERG_URL is not set');
  return url;
}

/** HTML (index.html + sibling files) → PDF through Chromium. */
export async function gotenbergHtmlToPdf(opts: {
  html: string;
  files?: FormFile[];
  footerHtml?: string;
  metadata?: Record<string, string>;
  outline?: boolean;
  signal?: AbortSignal;
}): Promise<Buffer> {
  const files: FormFile[] = [
    { name: 'index.html', data: opts.html, type: 'text/html' },
    ...(opts.files ?? []),
  ];
  if (opts.footerHtml)
    files.push({ name: 'footer.html', data: opts.footerHtml, type: 'text/html' });
  const fields: Record<string, string> = {
    preferCssPageSize: 'true',
    printBackground: 'true',
    emulatedMediaType: 'print',
  };
  if (opts.outline) fields.generateDocumentOutline = 'true';
  if (opts.metadata) fields.metadata = JSON.stringify(opts.metadata);
  return post(
    'gotenberg',
    `${gotenberg()}/forms/chromium/convert/html`,
    form(files, fields),
    opts.signal
  );
}

/** Merges PDFs in the given order. */
export async function gotenbergMerge(pdfs: Buffer[], signal?: AbortSignal): Promise<Buffer> {
  const files = pdfs.map((data, i) => ({
    name: `${String(i + 1).padStart(3, '0')}.pdf`,
    data,
    type: 'application/pdf',
  }));
  return post('gotenberg', `${gotenberg()}/forms/pdfengines/merge`, form(files, {}), signal);
}

/** Office document (docx/xlsx/pptx/odt...) → PDF through LibreOffice. */
export async function gotenbergOfficeToPdf(
  data: Buffer,
  ext: string,
  signal?: AbortSignal
): Promise<Buffer> {
  return post(
    'gotenberg',
    `${gotenberg()}/forms/libreoffice/convert`,
    form([{ name: `document.${ext}`, data }], {}),
    signal
  );
}

/** HTML → PNG screenshot of a `width` × `height` viewport. */
export async function gotenbergScreenshot(opts: {
  html: string;
  files?: FormFile[];
  width: number;
  height: number;
  signal?: AbortSignal;
}): Promise<Buffer> {
  const files: FormFile[] = [
    { name: 'index.html', data: opts.html, type: 'text/html' },
    ...(opts.files ?? []),
  ];
  return post(
    'gotenberg',
    `${gotenberg()}/forms/chromium/screenshot/html`,
    form(files, {
      width: String(Math.round(opts.width)),
      height: String(Math.round(opts.height)),
      clip: 'true',
      format: 'png',
      omitBackground: 'false',
    }),
    opts.signal
  );
}

/** Rasterizes an image (SVG / WebP / GIF) to PNG at its intrinsic size (max 2000 px wide). */
export async function rasterizeToPng(
  data: Buffer,
  mime: string,
  width: number,
  height: number,
  signal?: AbortSignal
): Promise<Buffer> {
  const scale = Math.min(1, 2000 / Math.max(1, width));
  const w = Math.max(1, Math.round(width * scale));
  const h = Math.max(1, Math.round(height * scale));
  const ext = mime === 'image/svg+xml' ? 'svg' : mime === 'image/webp' ? 'webp' : 'gif';
  const html = `<!doctype html><html><head><style>html,body{margin:0;padding:0;background:#fff}img{display:block;width:${w}px;height:${h}px}</style></head><body><img src="source.${ext}"></body></html>`;
  return gotenbergScreenshot({
    html,
    files: [{ name: `source.${ext}`, data, type: mime }],
    width: w,
    height: h,
    signal,
  });
}

/** Format-to-format conversion through the converter service. */
export async function convertDocument(
  data: Buffer,
  from: string,
  to: string,
  signal?: AbortSignal
): Promise<Buffer> {
  const url = baseUrl('CONVERTER_URL');
  if (!url) throw new ServiceUnavailableError('converter', 'CONVERTER_URL is not set');
  return post(
    'converter',
    `${url}/convert?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`,
    data,
    signal
  );
}
