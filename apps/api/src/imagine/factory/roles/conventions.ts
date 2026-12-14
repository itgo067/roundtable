/**
 * The project conventions every role of the factory follows, so the work of
 * parallel agents fits together without them talking: where the contracts
 * live, which ports the servers use, and how the app stays viewable through
 * the live preview (factory/live-preview.ts: ONE port behind a path prefix,
 * no WebSockets). The planner (criteria templates), the role instructions
 * and the project kinds all read these constants, so they cannot drift.
 */

/** Default ports. The live preview and the captures can reach any port 1024–65535. */
export const PORTS = { web: 5173, api: 3000 } as const;

/** Where each shared artifact lives in the project folder. */
export const PATHS = {
  web: 'web',
  api: 'api',
  requirements: 'docs/requirements.md',
  decisions: 'docs/decisions.md',
  openapi: 'contracts/openapi.yaml',
  schema: 'api/src/db/schema.sql',
  designSystem: 'design/system.md',
  tokens: 'web/src/styles/tokens.css',
  e2e: 'e2e',
  readme: 'README.md',
  reports: 'docs/reports',
} as const;

/** Where the computer's Chromium lives (Playwright must use it: no browser download). */
export const CHROMIUM_PATH = '/usr/bin/chromium';

export const PROJECT_CONVENTIONS = [
  '## Project conventions (the whole team follows them; this is how your work fits with the others)',
  `- Layout: ${PATHS.web}/ = frontend (Vite + React + TypeScript); ${PATHS.api}/ = backend (Node + TypeScript); ${PATHS.openapi} = the API contract (OpenAPI 3.1, written BEFORE any endpoint or client code); ${PATHS.designSystem} + ${PATHS.tokens} = the design system; ${PATHS.requirements} = requirements and acceptance; ${PATHS.decisions} = decision log (one dated entry each: decision, why, alternatives rejected); ${PATHS.e2e}/ = Playwright tests; ${PATHS.readme} at the root. No backend → no ${PATHS.api}/. A CLI or a library lives at the root.`,
  `- Ports: web on ${PORTS.web}, API on ${PORTS.api}. Every server listens on 0.0.0.0. If a port is taken, pick another between 1024 and 65535 and write it in ${PATHS.decisions}.`,
  `- Live preview: the person sees the web port through a path prefix, without WebSockets. So: Vite \`base: './'\`; run the BUILT app (\`vite build\`, then \`vite preview --host 0.0.0.0 --port ${PORTS.web} --strictPort\`), because the dev server's absolute /@vite paths and hot reload break behind the prefix; relative URLs everywhere: \`fetch('api/items')\`, never \`/api/items\` nor \`http://localhost:${PORTS.api}\`; hash routing (\`createHashRouter\`) for client routes; images and fonts imported through Vite, never absolute \`/img.png\`.`,
  `- Frontend ↔ backend: the API serves everything under /api. \`vite.config.ts\` proxies \`/api\` to \`http://127.0.0.1:${PORTS.api}\` in BOTH \`server.proxy\` and \`preview.proxy\`, so the browser only ever talks to the web port.`,
  `- Health: the API answers \`GET /api/health\` with 200 and \`{"ok":true}\`.`,
  `- Data: SQLite through Node's built-in \`node:sqlite\` (Node 24, no native build), database file in ${PATHS.api}/data/, schema in ${PATHS.schema} applied idempotently at startup, plus a small realistic seed. Postgres only when the request needs it.`,
  '- Fonts and icons: self-host fonts with @fontsource packages (remote font hosts may not load inside the computer); icons from lucide-react or authored SVG, one stroke weight. Never emoji or Unicode glyphs as icons.',
  `- Tests: Vitest (\`vitest run\`, never watch mode) for units; @playwright/test for end-to-end with the computer's Chromium (\`use: { launchOptions: { executablePath: '${CHROMIUM_PATH}' } }\`); never \`playwright install\`. The live preview keeps the app running on its own ports (web ${PORTS.web}, api ${PORTS.api}) while the team works: the Playwright config's \`webServer\` starts the app on OTHER ports (e.g. web ${PORTS.web + 1}, api ${PORTS.api + 101}, an isolated test database) and never reuses or stops the preview's servers.`,
  '- Scripts: every package has `build`, `test` and `start`; use npm unless the project already uses another manager; commit the lockfile. TypeScript strict.',
  '- Secrets: never hard-code them. Read them from process.env and list their NAMES in `.env.example`. Never create, read or print `.env`.',
].join('\n');

/** How to use the computer, by tool family. Only the families a role has are shown. */
export const TOOL_GUIDE = {
  fs: '- Files: fs_list and fs_read before you change anything that exists. fs_edit for focused changes (exact, unique match), fs_write for new files or full rewrites. Small, cohesive files.',
  exec: '- exec: one-shot commands (install with `cwd` set to the package folder, build, test, lint, type check). Read the exit code and the tail; fix the FIRST real error and run again. Never `|| true`, never silence a failure, never `&`.',
  proc: '- proc_start: every server or watcher, with a short `name`, the `port` and the package `cwd` (it waits until the port answers). After changing server code: proc_stop, then proc_start again. proc_logs as soon as something does not answer or behaves oddly.',
  previewFetch:
    '- preview_fetch: call your running server like the browser would (status, content type, body). Check the success path AND one failure path.',
  previewShot:
    '- preview_screenshot: capture `desktop` and `mobile` of the running web app. If the capture comes back as an image, look at it critically; if only a path comes back, you cannot see it: also measure the page (Playwright script with the computer Chromium: horizontal overflow at 390 px, text contrast, overlapping boxes) before you trust it.',
  git: '- git_checkpoint at each milestone (scaffold works, feature works, checks green) with a message saying what now works. git_diff to review what changed.',
  ask: '- ask_human: only for a decision that truly changes the result and that you cannot choose sensibly (the product name, its audience, a paid service). It has no live answer: continue with a sensible default and name it in your summary.',
} as const;
