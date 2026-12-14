// Roundtable browser service: headless Chromium (Playwright) for the agent's
// `browse` tool. Internal only: the API drives it over the `browser` compose
// network with a shared secret. See docs/browser-agent.md.
//
//   GET    /health                     -> 200 { status: 'up', sessions }
//   POST   /sessions                   -> 201 { id }   (new Chromium + proxy; 503 busy when full)
//   POST   /sessions/:id/actions       -> 200 page state        (one action)
//   DELETE /sessions/:id               -> 204          (browser and proxy destroyed)
//
// Every session is its OWN Chromium process with its OWN egress proxy (so the
// byte cap and the blocked-request log belong to that session alone), in a
// fresh context: no cookies, storage, cache or service workers shared with
// anyone, nothing kept on disk. A session is destroyed on DELETE, after
// SESSION_IDLE_MS without actions (2 min) or SESSION_MAX_MS in total (6 h: a
// technical runaway TTL, not a product limit; keep it >= the API's
// BROWSER_RUN_CEILING_HOURS); a reaper sweeps anything that outlived those
// every minute. The proxy refuses
// private, loopback, link-local, metadata and compose-network addresses after
// DNS (egress-proxy.mjs). Production runs this container on a separate worker
// box, never next to the database (docs/browser-agent.md, «Production»).

import crypto from 'node:crypto';
import http from 'node:http';
import { chromium } from 'playwright-core';
import { BLOCKED_HEADER, startEgressProxy } from './egress-proxy.mjs';
import { checkBrowserUrl } from './net-guard.mjs';
import { rejectCookiesInPage, snapshotInPage, tablesInPage } from './page-scripts.mjs';

const env = process.env;
const PORT = Number(env.BROWSER_PORT || 3000);
const TOKEN = env.BROWSER_SERVICE_TOKEN || '';
const MAX_SESSIONS = Number(env.BROWSER_MAX_SESSIONS || 1);
const IDLE_MS = Number(env.BROWSER_SESSION_IDLE_MS || 120_000);
const MAX_MS = Number(env.BROWSER_SESSION_MAX_MS || 6 * 60 * 60_000);
const ACTION_MS = Number(env.BROWSER_ACTION_TIMEOUT_MS || 20_000);
/** Bytes one session may move through its proxy (both directions). */
const MAX_BYTES = Number(env.BROWSER_SESSION_MAX_MB || 200) * 1024 * 1024;
const VIEWPORT = { width: 1280, height: 800 };
const MAX_BODY = 64 * 1024;
const MAX_ELEMENTS = 150;
const MAX_TEXT = 8000;
/** Screenshot scale: 1280×800 CSS px → 768×480 JPEG (a live frame, not an archive). */
const SHOT_SCALE = 0.6;

if (TOKEN.length < 32) {
  console.error('BROWSER_SERVICE_TOKEN must be set (at least 32 characters). Refusing to start.');
  process.exit(1);
}

const log = (level, msg, extra = {}) =>
  console.log(JSON.stringify({ level, msg, time: new Date().toISOString(), ...extra }));

const CHROMIUM_ARGS = (proxyPort) => [
  `--proxy-server=http://127.0.0.1:${proxyPort}`,
  // Without this Chromium sends loopback straight out, bypassing the proxy.
  '--proxy-bypass-list=<-loopback>',
  '--disable-quic',
  '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
  '--webrtc-ip-handling-policy=disable_non_proxied_udp',
  '--dns-prefetch-disable',
  '--disable-background-networking',
  '--disable-component-update',
  '--disable-sync',
  '--disable-dev-shm-usage',
  '--no-first-run',
  '--no-default-browser-check',
  '--mute-audio',
];

/** @type {Map<string, any>} */
const sessions = new Map();

async function openSession({ locale, timezone }) {
  const id = crypto.randomUUID();
  const blocked = [];
  const proxy = await startEgressProxy({
    maxBytes: MAX_BYTES,
    onBlocked: (host, reason) => {
      log('warn', 'egress blocked', { session: id, host, reason });
      if (blocked.length < 20) blocked.push({ url: host, reason });
    },
    onCapExceeded: () => {
      log('warn', 'bandwidth cap reached', { session: id, maxBytes: MAX_BYTES });
      void closeSession(id, 'bandwidth_cap');
    },
  });
  let browser;
  try {
    browser = await chromium.launch({ headless: true, args: CHROMIUM_ARGS(proxy.port) });
  } catch (err) {
    await proxy.close();
    throw err;
  }
  browser.on('disconnected', () => void closeSession(id, 'browser_gone'));
  const context = await browser.newContext({
    viewport: VIEWPORT,
    // Rendered at 0.6× so a capture is 768×480 straight away (a live frame, not an archive).
    deviceScaleFactor: SHOT_SCALE,
    locale: typeof locale === 'string' && /^[a-z]{2}(-[A-Z]{2})?$/.test(locale) ? locale : 'es-ES',
    timezoneId:
      typeof timezone === 'string' && /^[A-Za-z_+\-/]{1,64}$/.test(timezone) ? timezone : undefined,
    acceptDownloads: false,
    serviceWorkers: 'block',
    permissions: [],
    javaScriptEnabled: true,
    bypassCSP: false,
  });
  // Second layer (the proxy is the first): name-level refusal of anything that
  // is not public http(s) on 80 / 443, so it never even reaches the proxy.
  await context.route('**/*', (route) => {
    const verdict = checkBrowserUrl(route.request().url());
    if (verdict.ok) return route.continue();
    if (blocked.length < 20)
      blocked.push({ url: route.request().url().slice(0, 200), reason: verdict.reason });
    return route.abort('blockedbyclient');
  });
  const page = await context.newPage();
  page.setDefaultTimeout(ACTION_MS);
  page.setDefaultNavigationTimeout(ACTION_MS);
  // Popups open in the same session; keep the agent on one tab.
  context.on('page', (p) => {
    if (p !== page) {
      const url = p.url();
      void p.close().catch(() => {});
      if (url && url !== 'about:blank') void page.goto(url).catch(() => {});
    }
  });
  page.on('dialog', (d) => void d.dismiss().catch(() => {}));
  const s = {
    id,
    browser,
    proxy,
    context,
    page,
    blocked,
    createdAt: Date.now(),
    lastAt: Date.now(),
    busy: Promise.resolve(),
    idleTimer: null,
    maxTimer: setTimeout(() => void closeSession(id, 'max_time'), MAX_MS),
  };
  s.maxTimer.unref?.();
  touch(s);
  sessions.set(id, s);
  log('info', 'session opened', { session: id, open: sessions.size });
  return s;
}

function touch(s) {
  s.lastAt = Date.now();
  if (s.idleTimer) clearTimeout(s.idleTimer);
  s.idleTimer = setTimeout(() => void closeSession(s.id, 'idle'), IDLE_MS);
  s.idleTimer.unref?.();
}

async function closeSession(id, reason) {
  const s = sessions.get(id);
  if (!s) return false;
  sessions.delete(id);
  clearTimeout(s.idleTimer);
  clearTimeout(s.maxTimer);
  await s.context.close().catch(() => {});
  await s.browser.close().catch(() => {});
  await s.proxy.close().catch(() => {});
  log('info', 'session closed', {
    session: id,
    reason,
    open: sessions.size,
    bytes: s.proxy.stats.bytes,
    ms: Date.now() - s.createdAt,
  });
  return true;
}

// Reaper: anything past its TTL or idle limit goes, even if a timer was lost.
const reaper = setInterval(() => {
  const now = Date.now();
  for (const s of sessions.values()) {
    if (now - s.createdAt > MAX_MS) void closeSession(s.id, 'reaped_ttl');
    else if (now - s.lastAt > IDLE_MS + 30_000) void closeSession(s.id, 'reaped_idle');
  }
}, 60_000);
reaper.unref?.();

async function screenshot(page) {
  const buf = await page.screenshot({ type: 'jpeg', quality: 60, timeout: ACTION_MS });
  return buf.toString('base64');
}

async function settle(page) {
  await page.waitForLoadState('domcontentloaded', { timeout: ACTION_MS }).catch(() => {});
  await page.waitForLoadState('networkidle', { timeout: 2500 }).catch(() => {});
}

async function state(s, extra = {}) {
  const { page } = s;
  const snap = await page
    .evaluate(snapshotInPage, { maxElements: MAX_ELEMENTS, maxText: MAX_TEXT })
    .catch(() => ({ title: '', text: '', elements: [], captcha: false }));
  const shot = await screenshot(page).catch(() => null);
  const blocked = s.blocked.splice(0);
  return {
    url: page.url(),
    title: snap.title,
    text: snap.text,
    elements: snap.elements,
    captcha: snap.captcha,
    screenshot: shot,
    ...(blocked.length ? { blocked } : {}),
    ...extra,
  };
}

class ActionError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

/** Fields the agent never types into (passwords, payment data): the user does. */
const SECRET_AUTOCOMPLETE =
  /^(current-password|new-password|one-time-code|cc-|cc-number|cc-csc|cc-exp|cc-name|cc-type)/;

async function elementFor(page, ref) {
  if (typeof ref !== 'string' || !/^e\d{1,5}$/.test(ref))
    throw new ActionError('bad_ref', 'ref must look like e12 (from the last snapshot)');
  const loc = page.locator(`[data-rt-ref="${ref}"]`).first();
  if ((await loc.count()) === 0)
    throw new ActionError('stale_ref', 'That element is no longer on the page; read it again');
  return loc;
}

async function runAction(s, body) {
  const { page } = s;
  const action = body?.action;
  let cookies = null;
  switch (action) {
    case 'navigate': {
      const verdict = checkBrowserUrl(String(body.url || ''));
      if (!verdict.ok) throw new ActionError('url_refused', verdict.reason);
      let response;
      try {
        response = await page.goto(verdict.url.href, { waitUntil: 'domcontentloaded' });
      } catch (err) {
        const msg = String(err?.message || err);
        if (/ERR_TUNNEL_CONNECTION_FAILED|ERR_BLOCKED_BY_CLIENT|ERR_PROXY/.test(msg))
          throw new ActionError(
            'private_network',
            'The site points to a private or blocked address',
            403
          );
        if (/Timeout/i.test(msg))
          throw new ActionError('timeout', 'The page took too long to load', 504);
        throw new ActionError('navigation_failed', msg.split('\n')[0].slice(0, 200), 502);
      }
      if (response?.headers()[BLOCKED_HEADER])
        throw new ActionError(
          'private_network',
          'The site points to a private or blocked address',
          403
        );
      await settle(page);
      cookies = await page.evaluate(rejectCookiesInPage).catch(() => null);
      if (cookies) await settle(page);
      break;
    }
    case 'back':
      await page.goBack({ waitUntil: 'domcontentloaded' }).catch(() => {});
      await settle(page);
      break;
    case 'click': {
      const loc = await elementFor(page, body.ref);
      await loc.scrollIntoViewIfNeeded().catch(() => {});
      await loc.click({ timeout: ACTION_MS });
      await settle(page);
      cookies = await page.evaluate(rejectCookiesInPage).catch(() => null);
      break;
    }
    case 'type': {
      const loc = await elementFor(page, body.ref);
      const meta = await loc.evaluate((el) => ({
        type: (el.getAttribute('type') || '').toLowerCase(),
        ac: (el.getAttribute('autocomplete') || '').toLowerCase(),
      }));
      // Defense in depth: the API already refuses these.
      if (meta.type === 'password' || SECRET_AUTOCOMPLETE.test(meta.ac))
        throw new ActionError(
          'secret_field',
          'Passwords and payment data are typed by the user',
          403
        );
      const text = String(body.text ?? '').slice(0, 2000);
      await loc.fill(text, { timeout: ACTION_MS });
      if (body.submit === true) {
        await loc.press('Enter');
        await settle(page);
      }
      break;
    }
    case 'select': {
      const loc = await elementFor(page, body.ref);
      await loc.selectOption({ label: String(body.value ?? '') }).catch(async () => {
        await loc.selectOption(String(body.value ?? ''));
      });
      await settle(page);
      break;
    }
    case 'scroll': {
      const dy = body.direction === 'up' ? -VIEWPORT.height * 0.8 : VIEWPORT.height * 0.8;
      await page.mouse.wheel(0, dy);
      await page.waitForTimeout(400);
      break;
    }
    case 'read':
    case 'screenshot':
      break;
    case 'extract': {
      const tables = await page
        .evaluate(tablesInPage, { maxTables: 5, maxRows: 40 })
        .catch(() => []);
      touch(s);
      return state(s, { tables });
    }
    default:
      throw new ActionError('bad_action', 'Unknown action');
  }
  touch(s);
  return state(s, cookies ? { cookies: { rejected: cookies } } : {});
}

// ─── HTTP ────────────────────────────────────────────────────────────────────

function authorized(req) {
  const header = String(req.headers.authorization || '');
  const given = Buffer.from(header.startsWith('Bearer ') ? header.slice(7) : '');
  const want = Buffer.from(TOKEN);
  return given.length === want.length && crypto.timingSafeEqual(given, want);
}

function send(res, status, body) {
  if (status === 204) {
    res.writeHead(204).end();
    return;
  }
  const data = JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(data);
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new ActionError('too_large', 'Body too large', 413));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(new ActionError('bad_json', 'Invalid JSON'));
      }
    });
    req.on('error', reject);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', 'http://local');
  try {
    if (req.method === 'GET' && url.pathname === '/health')
      return send(res, 200, { status: 'up', sessions: sessions.size, max: MAX_SESSIONS });
    if (!authorized(req)) return send(res, 401, { error: 'unauthorized' });

    if (req.method === 'POST' && url.pathname === '/sessions') {
      if (sessions.size >= MAX_SESSIONS) return send(res, 503, { error: 'busy', code: 'busy' });
      const body = await readJson(req);
      const s = await openSession(body || {});
      return send(res, 201, { id: s.id });
    }

    const m = /^\/sessions\/([0-9a-f-]{36})(\/actions)?$/.exec(url.pathname);
    if (m) {
      const s = sessions.get(m[1]);
      if (req.method === 'DELETE' && !m[2]) {
        await closeSession(m[1], 'closed');
        return send(res, 204);
      }
      if (!s) return send(res, 404, { error: 'not_found', code: 'not_found' });
      if (req.method === 'POST' && m[2]) {
        const body = await readJson(req);
        // One action at a time per session.
        const run = s.busy.then(() => runAction(s, body));
        s.busy = run.catch(() => {});
        return send(res, 200, await run);
      }
    }
    return send(res, 404, { error: 'not_found' });
  } catch (err) {
    if (err instanceof ActionError)
      return send(res, err.status, { error: err.message, code: err.code });
    log('error', 'request failed', { err: String(err?.message || err).slice(0, 300) });
    return send(res, 500, { error: 'internal', code: 'internal' });
  }
});

server.requestTimeout = ACTION_MS * 3;
server.listen(PORT, '0.0.0.0', () =>
  log('info', 'browser service up', { port: PORT, maxSessions: MAX_SESSIONS })
);

for (const sig of ['SIGTERM', 'SIGINT'])
  process.on(sig, async () => {
    for (const id of [...sessions.keys()]) await closeSession(id, 'shutdown');
    process.exit(0);
  });
