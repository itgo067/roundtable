import type { BrowserAgentConfig } from './config';

/**
 * The API's side of the browser service (docker/browser/server.mjs): open an
 * ephemeral session, run one action, close it. Injected into the `browse`
 * tool so tests drive it with a mock (`createMockBrowserDriver` in the tests).
 */

export type BrowserActionName =
  | 'navigate'
  | 'back'
  | 'click'
  | 'type'
  | 'select'
  | 'scroll'
  | 'read'
  | 'extract'
  | 'screenshot';

export interface BrowserActionInput {
  action: BrowserActionName;
  url?: string;
  ref?: string;
  text?: string;
  submit?: boolean;
  value?: string;
  direction?: 'up' | 'down';
}

/** One interactive element of the page, as the service lists it. */
export interface BrowserElement {
  ref: string;
  role: string;
  name: string;
  tag: string;
  type?: string;
  autocomplete?: string;
  field?: string;
  inForm?: boolean;
  formHasPassword?: boolean;
  formAction?: string;
  submit?: boolean;
  href?: string;
  options?: string[];
  value?: string;
  checked?: boolean;
  disabled?: boolean;
}

/** The page after an action. */
export interface BrowserPageState {
  url: string;
  title: string;
  text: string;
  elements: BrowserElement[];
  captcha: boolean;
  /** JPEG, base64 (768×480). */
  screenshot: string | null;
  tables?: string[][][];
  cookies?: { rejected: string };
  blocked?: Array<{ url: string; reason: string }>;
}

export class BrowserServiceError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status = 0
  ) {
    super(message);
    this.name = 'BrowserServiceError';
  }
}

export interface BrowserDriver {
  open(opts: { locale?: string; timezone?: string; signal?: AbortSignal }): Promise<string>;
  act(
    sessionId: string,
    input: BrowserActionInput,
    opts?: { signal?: AbortSignal }
  ): Promise<BrowserPageState>;
  close(sessionId: string): Promise<void>;
}

type FetchLike = typeof fetch;

/**
 * HTTP driver for our browser service (`BROWSER_PROVIDER=self`). The service
 * may run as several replicas (one session each on the worker box): `open`
 * tries them from a rotating start and skips the busy ones (503), and the
 * session handle remembers its replica (`<replica>~<id>`).
 */
export function createHttpBrowserDriver(
  config: Pick<BrowserAgentConfig, 'serviceUrls' | 'token' | 'actionTimeoutMs'>,
  fetchImpl: FetchLike = fetch
): BrowserDriver {
  const urls = config.serviceUrls;
  let next = 0;
  const call = async (
    base: string,
    path: string,
    init: { method: string; body?: unknown; signal?: AbortSignal }
  ): Promise<unknown> => {
    const timeout = AbortSignal.timeout(config.actionTimeoutMs);
    const signal = init.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
    let res: Response;
    try {
      res = await fetchImpl(`${base}${path}`, {
        method: init.method,
        headers: {
          authorization: `Bearer ${config.token}`,
          ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}),
        },
        body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
        signal,
      });
    } catch (err) {
      if (timeout.aborted) throw new BrowserServiceError('timeout', 'The page took too long');
      if (init.signal?.aborted) throw new BrowserServiceError('aborted', 'Stopped');
      throw new BrowserServiceError('unavailable', `Browser service unreachable: ${String(err)}`);
    }
    if (res.status === 204) return null;
    const body = (await res.json().catch(() => ({}))) as { error?: string; code?: string };
    if (!res.ok)
      throw new BrowserServiceError(
        body.code ?? 'error',
        body.error ?? `Browser service error ${res.status}`,
        res.status
      );
    return body;
  };
  const split = (handle: string): [string, string] => {
    const i = handle.indexOf('~');
    const replica = Number(handle.slice(0, i));
    const base = urls[replica];
    if (i < 1 || !base) throw new BrowserServiceError('not_found', 'Unknown browser session');
    return [base, handle.slice(i + 1)];
  };

  return {
    async open({ locale, timezone, signal }) {
      let last: unknown = new BrowserServiceError('unavailable', 'No browser service configured');
      for (let k = 0; k < urls.length; k++) {
        const replica = (next + k) % urls.length;
        try {
          const body = (await call(urls[replica]!, '/sessions', {
            method: 'POST',
            body: { locale, timezone },
            signal,
          })) as { id?: string };
          if (!body?.id) throw new BrowserServiceError('error', 'No session id');
          next = (replica + 1) % urls.length;
          return `${replica}~${body.id}`;
        } catch (err) {
          last = err;
          // Busy or down: the next replica may have room.
          if (
            err instanceof BrowserServiceError &&
            ['busy', 'unavailable', 'timeout'].includes(err.code)
          )
            continue;
          throw err;
        }
      }
      throw last;
    },
    async act(handle, input, opts) {
      const [base, id] = split(handle);
      return (await call(base, `/sessions/${encodeURIComponent(id)}/actions`, {
        method: 'POST',
        body: input,
        signal: opts?.signal,
      })) as BrowserPageState;
    },
    async close(handle) {
      try {
        const [base, id] = split(handle);
        await call(base, `/sessions/${encodeURIComponent(id)}`, { method: 'DELETE' });
      } catch {
        /* already gone: the service's idle kill and reaper cover it */
      }
    },
  };
}
