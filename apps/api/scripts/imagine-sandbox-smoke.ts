/**
 * Manual smoke check of the Imagine sandbox headers in a real browser (no
 * database): serves a tiny app with the exact preview headers next to a host
 * page that frames it like the web app does, then reports what the framed
 * app could do. From apps/api:
 *   pnpm exec tsx scripts/imagine-sandbox-smoke.ts   (prints the URL; Ctrl+C to stop)
 * Expected: module script and CSS load, an ESM CDN import is allowed by the
 * CSP, `document.cookie` / `localStorage` throw (opaque origin), and
 * `fetch('/imagine/usage')` is blocked by connect-src.
 */
import express from 'express';
import { sandboxCsp } from '../src/imagine/serve';

const app = express();
const files: Record<string, [string, string]> = {
  'index.html': [
    'text/html; charset=utf-8',
    `<!doctype html><link rel="stylesheet" href="styles.css"><h1 id="t">…</h1><pre id="r"></pre><script type="module" src="app.js"></script>`,
  ],
  'styles.css': ['text/css', 'h1{color:rgb(1, 2, 3)}'],
  'app.js': [
    'text/javascript',
    `const out = {};
out.module = true;
out.css = getComputedStyle(document.getElementById('t')).color;
try { out.cookie = document.cookie; } catch (e) { out.cookie = 'blocked: ' + e.name; }
try { localStorage.setItem('x', '1'); out.storage = 'allowed'; } catch (e) { out.storage = 'blocked: ' + e.name; }
try { await fetch('/imagine/usage'); out.fetch = 'allowed'; } catch (e) { out.fetch = 'blocked'; }
out.origin = self.origin;
document.getElementById('t').textContent = 'ok';
document.getElementById('r').textContent = JSON.stringify(out);
parent.postMessage(out, '*');`,
  ],
};
app.get('/p/:file?', (req, res) => {
  const f = files[req.params.file ?? 'index.html'];
  if (!f) return void res.status(404).end();
  res.setHeader('Content-Security-Policy', sandboxCsp());
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
  res.setHeader('Content-Type', f[0]);
  res.end(f[1]);
});
app.get('/', (_req, res) => {
  res.cookie('session', 'secret');
  res
    .type('html')
    .end(
      `<!doctype html><iframe src="/p/" sandbox="allow-scripts allow-forms allow-popups allow-modals allow-downloads"></iframe><pre id="got"></pre><script>addEventListener('message', (e) => { document.getElementById('got').textContent = JSON.stringify(e.data); });</script>`
    );
});
const server = app.listen(Number(process.env.PORT ?? 4999), () =>
  console.warn(`http://localhost:${(server.address() as { port: number }).port}/`)
);
