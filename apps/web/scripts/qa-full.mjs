#!/usr/bin/env node
/* global URL, console, document, fetch, getComputedStyle, process, window */
/**
 * Full-system QA (Playwright) — reusable, read-mostly, isolated.
 *
 *   pnpm --filter @chat/web qa:full
 *
 * What it does
 *   1. Seeds a throwaway QA user (register through the API) with FAKE
 *      provider keys (OpenRouter, OpenAI, Anthropic, DeepSeek), an active-model
 *      selection that keeps a low-ranked Anthropic model, a 4-seat manual
 *      Council and one saved mesa. Nothing ever calls a real provider: the
 *      health probe is stubbed in the browser and every chat endpoint is
 *      blocked, so the fake keys are never sent anywhere.
 *   2. Walks every screen (auth, home, Mesa, composer menus, Historial, Tus
 *      mesas, bell, Pendientes tabs, every Ajustes tab, Imagine entry) at
 *      desktop 1440x900 and phone 390x844, light and dark, and checks on each:
 *      no console errors / page errors / 5xx, no horizontal overflow, no raw
 *      ids / snake_case / i18n keys / English in the Spanish UI.
 *   3. Checks the model-availability contract end to end: every count shown
 *      equals the list shown (Modelos activos page and dialog, Consejo page
 *      and dialog, composer model list vs `/providers/connected`), and that
 *      the provider «Activo / Inactivo» switch and «Modelos activos» persist
 *      after a reload and reach the composer and the Council.
 *   4. Deletes the QA user (cascade) — always, also on failure.
 *
 * Environment
 *   QA_BASE_URL      web origin (default http://localhost:3100; the API is
 *                    reached through it at /api)
 *   QA_PG_CONTAINER  postgres container (default roundtable-postgres)
 *   QA_DB            database the API under test uses (default qa_models)
 *   QA_CHROME        chrome-headless-shell binary (default: the ms-playwright
 *                    1248 cache path on macOS arm64)
 *   QA_SHOTS         0 to skip screenshots (default 1)
 *
 * Output: screenshots in apps/web/.impeccable/review/qa-*.png and a JSON
 * findings file in .impeccable/review/qa-findings.json. Exit code 1 when a
 * check fails.
 */
import { chromium } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { randomBytes } from 'node:crypto';

const BASE = process.env.QA_BASE_URL ?? 'http://localhost:3100';
const API = `${BASE}/api`;
const PG = process.env.QA_PG_CONTAINER ?? 'roundtable-postgres';
const DB = process.env.QA_DB ?? 'qa_models';
const CHROME =
  process.env.QA_CHROME ??
  `${homedir()}/Library/Caches/ms-playwright/chromium_headless_shell-1248/chrome-headless-shell-mac-arm64/chrome-headless-shell`;
const SHOTS = process.env.QA_SHOTS !== '0';
const OUT = new URL('../.impeccable/review/', import.meta.url).pathname;
const ES = JSON.parse(
  readFileSync(new URL('../src/i18n/locales/es.json', import.meta.url), 'utf8')
);

const VIEWPORTS = {
  desktop: { width: 1440, height: 900 },
  mobile: { width: 390, height: 844 },
};

/* ── helpers ─────────────────────────────────────────────────────────── */

const findings = [];
const passes = [];
function fail(screen, check, detail) {
  findings.push({ screen, check, detail });
  console.log(`  ✗ [${screen}] ${check}: ${detail}`);
}
function pass(screen, check) {
  passes.push({ screen, check });
}
function expectEq(screen, check, actual, expected) {
  if (actual === expected) pass(screen, check);
  else fail(screen, check, `expected ${expected}, got ${actual}`);
}

function t(key, vars = {}) {
  let node = ES;
  for (const part of key.split('.')) node = node?.[part];
  if (typeof node !== 'string') throw new Error(`missing i18n key ${key}`);
  return node.replace(/\{\{(\w+)\}\}/g, (_, k) => String(vars[k] ?? ''));
}
function plural(key, count, vars = {}) {
  return t(`${key}_${count === 1 ? 'one' : 'other'}`, { count, ...vars });
}

function sql(query) {
  return execFileSync(
    'docker',
    [
      'exec',
      '-i',
      PG,
      'psql',
      '-U',
      'postgres',
      '-d',
      DB,
      '-v',
      'ON_ERROR_STOP=1',
      '-tA',
      '-c',
      query,
    ],
    { encoding: 'utf8' }
  ).trim();
}
const q = (s) => `'${String(s).replace(/'/g, "''")}'`;

async function api(path, { token, method = 'GET', body } = {}) {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${path} → ${res.status} ${text.slice(0, 200)}`);
  return text ? JSON.parse(text) : null;
}

/* ── seed ────────────────────────────────────────────────────────────── */

const QA_EMAIL = `qa-models-${Date.now()}@qa.invalid`;
const QA_PASSWORD = `Qa-${randomBytes(9).toString('base64url')}!9`;
const PROVIDERS = ['openrouter', 'openai', 'anthropic', 'deepseek'];

async function seed() {
  const reg = await api('/auth/register', {
    method: 'POST',
    body: { email: QA_EMAIL, password: QA_PASSWORD },
  });
  const token = reg.token;
  const userId = reg.user.id;
  for (const providerId of PROVIDERS) {
    // A fake key: saving never calls the provider.
    await api('/providers', {
      token,
      method: 'POST',
      body: { providerId, apiKey: `qa-fake-${providerId}-not-a-real-key` },
    });
  }
  // The reported bug: an Anthropic model beyond the old top-10 cut is the
  // only active one. Pick the LAST (lowest-ranked) model of the full list.
  const anth = await api('/providers/active-models/anthropic', { token });
  const lowRanked = anth.models[anth.models.length - 1];
  await api('/providers/active-models/anthropic', {
    token,
    method: 'PUT',
    body: { modelIds: [lowRanked.id] },
  });
  const connected = await api('/providers/connected', { token });
  const first = (p) => connected.models.find((m) => m.provider === p);
  const seats = ['deepseek', 'openai', 'anthropic', 'openrouter'].map((p) => `${p}:${first(p).id}`);
  await api('/council/config', {
    token,
    method: 'PUT',
    body: { modelIds: seats, mode: 'manual' },
  });
  // One saved mesa with a simple exchange (no model is called).
  const convId = sql(
    `INSERT INTO "Conversation" (id, "userId", title, "modelUsed", "updatedAt") VALUES (gen_random_uuid(), ${q(userId)}, 'Plan de lanzamiento QA', 'single', now()) RETURNING id`
  ).split('\n')[0];
  sql(
    `INSERT INTO "Message" (id, "conversationId", role, content, "providerId", "modelId", "createdAt") VALUES
      (gen_random_uuid(), ${q(convId)}, 'user', '¿Qué pasos sigo para lanzar la beta?', 'user', 'user', now() - interval '1 minute'),
      (gen_random_uuid(), ${q(convId)}, 'assistant', E'Tres pasos:\\n\\n1. Cierra el alcance.\\n2. Prepara el despliegue.\\n3. Avisa a los usuarios.', 'anthropic', ${q(lowRanked.id)}, now())`
  );
  return { token, userId, convId, lowRanked, seats };
}

function cleanup() {
  try {
    const n = sql(`DELETE FROM "User" WHERE email = ${q(QA_EMAIL)} RETURNING id`);
    console.log(`cleanup: QA user deleted (${n ? 1 : 0})`);
  } catch (err) {
    console.error('cleanup failed — delete the QA user by hand:', QA_EMAIL, err.message);
  }
}

/* ── per-screen checks ───────────────────────────────────────────────── */

// Words that, standing alone in the Spanish UI, mean an untranslated string.
const ENGLISH = [
  'Settings',
  'Save',
  'Cancel',
  'Loading',
  'Search',
  'Delete',
  'Connected',
  'Disconnect',
  'Provider',
  'Providers',
  'Failed',
  'Untitled',
  'Close',
  'Retry',
  'Active',
  'Inactive',
  'Select',
  'selected',
  'models',
  'Council',
  'Members',
  'Usage',
  'Memory',
  'Sessions',
  'Profile',
  'Error',
  'Something went wrong',
  'Today',
  'Tasks',
  'Notes',
  'Contacts',
  'Lists',
  'Agenda for',
  'context',
  'reasoning',
  'Text generation',
  'No results',
];
// Model and product names that legitimately read in English.
const ALLOW =
  /^(Roundtable|OpenRouter|OpenAI|Anthropic|DeepSeek|Google|Imagine|Skills|MCP|Docs|ChatGPT|Codex|API)$/;

// Model names come from the provider catalogue and read in English by design.
const MODEL_TEXT =
  '.model-option__name, .models-list__row .row__title, .seat .row__title, .council__seat, .seated__name, .model-chip__names, .composer__chip--model, select';

async function scanText(page, screen) {
  const text = await page.evaluate((sel) => {
    const clone = document.body.cloneNode(true);
    clone.querySelectorAll(sel).forEach((n) => n.remove());
    clone.querySelectorAll('script, style').forEach((n) => n.remove());
    // innerText needs layout: attach off-screen while reading.
    clone.style.cssText = 'position:absolute;left:-99999px;top:0;width:1200px';
    document.documentElement.appendChild(clone);
    const out = clone.innerText;
    clone.remove();
    return out;
  }, MODEL_TEXT);
  const lines = text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  const keyLike = lines.filter((l) =>
    /\b(?:settings|app|chat|auth|assistant|usage)\.[a-zA-Z]+\.[a-zA-Z.]+\b/.test(l)
  );
  if (keyLike.length) fail(screen, 'raw i18n key', keyLike.slice(0, 3).join(' | '));
  const uuid = lines.filter((l) =>
    /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/.test(l)
  );
  if (uuid.length) fail(screen, 'raw id', uuid.slice(0, 2).join(' | '));
  const snake = lines.filter((l) => /(^|\s)[a-z]+_[a-z_]+(\s|$)/.test(l) && !/@|https?:/.test(l));
  if (snake.length) fail(screen, 'snake_case in UI', snake.slice(0, 3).join(' | '));
  const english = lines.filter(
    (l) =>
      ENGLISH.some((w) => new RegExp(`(^|[^\\p{L}])${w}([^\\p{L}]|$)`, 'u').test(l)) &&
      !ALLOW.test(l) &&
      !l.includes(QA_EMAIL.split('@')[0])
  );
  if (english.length) fail(screen, 'English in ES UI', english.slice(0, 3).join(' | '));
}

async function layoutChecks(page, screen) {
  const m = await page.evaluate(() => {
    const el = document.scrollingElement;
    const wide = [...document.querySelectorAll('body *')]
      .filter((n) => {
        const r = n.getBoundingClientRect();
        const cs = getComputedStyle(n);
        return (
          r.width > 0 &&
          r.right > window.innerWidth + 1 &&
          cs.position !== 'fixed' &&
          !n.closest('[aria-hidden="true"]') &&
          !n.closest('.sr-only')
        );
      })
      .slice(0, 3)
      .map((n) => `${n.tagName.toLowerCase()}.${[...n.classList].join('.')}`);
    return {
      overflowX: el.scrollWidth - el.clientWidth,
      wide,
    };
  });
  if (m.overflowX > 1)
    fail(screen, 'horizontal overflow', `${m.overflowX}px (${m.wide.join(', ')})`);
  else pass(screen, 'no horizontal overflow');
}

function watch(page) {
  const errors = [];
  page.on('console', (msg) => {
    if (msg.type() !== 'error') return;
    const text = msg.text();
    // External logo fetches (models.dev) may 404 for unknown providers.
    if (/models\.dev\/logos/.test(text) || /Failed to load resource.*404/.test(text)) return;
    // The failing URL is reported by the response listener (with its path).
    if (/Failed to load resource: the server responded with a status of (429|5\d\d)/.test(text))
      return;
    errors.push(`console: ${text.slice(0, 200)}`);
  });
  page.on('pageerror', (err) => errors.push(`pageerror: ${err.message.slice(0, 200)}`));
  page.on('response', (res) => {
    if ((res.status() >= 500 || res.status() === 429) && res.url().includes('/api/')) {
      errors.push(`${res.status()} ${res.url().replace(BASE, '')}`);
    }
  });
  return errors;
}

async function check(page, errors, screen, { shot = true, tag } = {}) {
  await page.waitForTimeout(350);
  if (errors.length) fail(screen, 'console/5xx', errors.splice(0).join(' || '));
  else pass(screen, 'no console errors / 5xx');
  await layoutChecks(page, screen);
  await scanText(page, screen);
  if (SHOTS && shot) {
    await page.screenshot({ path: `${OUT}qa-${screen}-${tag}.png` });
  }
}

/* ── the walk ────────────────────────────────────────────────────────── */

async function newPage(browser, storage, viewport, scheme) {
  const context = await browser.newContext({
    viewport: VIEWPORTS[viewport],
    locale: 'es-ES',
    timezoneId: 'America/Guayaquil',
    colorScheme: scheme,
    ...(storage ? { storageState: storage } : {}),
  });
  // Never reach a provider: no health probes, no chat turns.
  // Stubbed probe: every provider healthy (no real call is ever made).
  await context.route('**/api/providers/health', (route) => {
    const now = Date.now();
    const health = Object.fromEntries(PROVIDERS.map((id) => [id, { ok: true, checkedAt: now }]));
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ health }),
    });
  });
  // Every model call lives under POST /api/chat/* (Único, Consejo, Mezcla,
  // Imagine) or regenerates a title: block those, let reads through.
  await context.route(/\/api\/(chat\/|conversations\/[^/]+\/title)/, (route) =>
    route.request().method() === 'GET' ? route.continue() : route.abort()
  );
  await context.route('**/api/providers/test-connection', (route) => route.abort());
  const page = await context.newPage();
  return { context, page, errors: watch(page) };
}

async function login(browser) {
  const { context, page, errors } = await newPage(browser, null, 'desktop', 'light');
  await page.goto(`${BASE}/register`);
  await check(page, errors, 'auth-register', { tag: 'desktop-light' });
  await page.goto(`${BASE}/login`);
  await check(page, errors, 'auth-login', { tag: 'desktop-light' });
  await page.locator('input[type="email"]').fill(QA_EMAIL);
  await page.locator('input[type="password"]').fill(QA_PASSWORD);
  await page.getByRole('button', { name: t('auth.login.submit'), exact: true }).click();
  await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 15000 });
  pass('auth-login', 'login through the UI');
  const storage = await context.storageState();
  await context.close();
  return storage;
}

async function settingsTab(page, tab) {
  await page.goto(`${BASE}/settings?tab=${tab}`);
  await page.getByRole('tab', { name: t(`settings.tabs.${tab}`), exact: true }).waitFor();
  await page.waitForLoadState('networkidle').catch(() => {});
}

async function walk(browser, storage, viewport, scheme, ctx) {
  const tag = `${viewport}-${scheme}`;
  const shotAll = viewport === 'desktop' ? scheme === 'light' : scheme === 'dark';
  const { context, page, errors } = await newPage(browser, storage, viewport, scheme);
  const s = (name) => `${name}`;

  // Home + composer
  await page.goto(`${BASE}/`);
  await page
    .getByRole('textbox', { name: t('app.bar.label') })
    .first()
    .waitFor();
  await check(page, errors, s('home'), { tag, shot: true });

  const modeBtn = page
    .locator(`[aria-haspopup="menu"][aria-label^="${t('app.mode.group')}:"]`)
    .first();
  await modeBtn.click();
  await check(page, errors, s('composer-mode'), { tag, shot: shotAll });
  const imagineItem = page.getByRole('menuitemradio', { name: new RegExp(t('app.mode.imagine')) });
  if (await imagineItem.count()) pass('composer-mode', 'Imagine entry visible (flag on)');
  await page.keyboard.press('Escape');

  const modelBtn = page.locator(`[aria-label^="${t('app.bar.modelLabel')}:"]`).first();
  await modelBtn.click();
  await page.getByRole('listbox').first().waitFor();
  const options = await page.locator('.model-picker__list [role="option"]').count();
  const connected = await api('/providers/connected', { token: ctx.token });
  const expectedModels = connected.providers
    .filter((p) => p.enabled)
    .reduce((n, p) => n + p.active, 0);
  expectEq(
    'composer-model',
    'model list = Σ active of enabled providers (+ Automático)',
    options - 1,
    expectedModels
  );
  const anthOptions = await page
    .locator('.model-picker__list [role="option"]', { hasText: ctx.lowRanked.name })
    .count();
  expectEq(
    'composer-model',
    'the low-ranked active Anthropic model is listed',
    anthOptions >= 1,
    true
  );
  await check(page, errors, s('composer-model'), { tag, shot: shotAll });
  await page.keyboard.press('Escape');

  await page
    .getByRole('button', { name: t('app.bar.more') })
    .first()
    .click();
  await check(page, errors, s('composer-plus'), { tag, shot: shotAll });
  await page.keyboard.press('Escape');

  // Mesa (saved thread)
  await page.goto(`${BASE}/c/${ctx.convId}`);
  await page.getByText('Cierra el alcance.').first().waitFor({ timeout: 10000 });
  await check(page, errors, s('mesa-thread'), { tag, shot: true });

  // Historial + Tus mesas + bell
  await page.goto(`${BASE}/`);
  const hist = page.getByRole('button', { name: new RegExp(t('app.history.button')) }).first();
  if (await hist.count()) {
    await hist.click();
    await page.getByRole('dialog').first().waitFor();
    await check(page, errors, s('historial'), { tag, shot: shotAll });
    await page.keyboard.press('Escape');
  } else fail('historial', 'entry', 'Historial button not found');
  await page.goto(`${BASE}/mesas`);
  await check(page, errors, s('tus-mesas'), { tag, shot: shotAll });
  await page.goto(`${BASE}/`);
  const bell = page.getByRole('button', { name: new RegExp(`^${t('app.bell.open')}`) }).first();
  if (await bell.count()) {
    await bell.click();
    await page.waitForTimeout(300);
    await check(page, errors, s('bell'), { tag, shot: shotAll });
    await page.keyboard.press('Escape');
  } else fail('bell', 'entry', 'bell button not found');

  // Pendientes tabs
  await page.goto(`${BASE}/tasks`);
  const tabs = page.getByRole('tablist', { name: t('tasks.tabsLabel') }).getByRole('tab');
  await tabs.first().waitFor();
  const n = await tabs.count();
  for (let i = 0; i < n; i++) {
    const tab = tabs.nth(i);
    const name = (await tab.innerText()).trim().split('\n')[0];
    await tab.click();
    await page.waitForTimeout(250);
    await check(page, errors, s(`pendientes-${i}-${name.toLowerCase().replace(/\W+/g, '-')}`), {
      tag,
      shot: shotAll,
    });
  }

  // Every Ajustes tab
  const visibleTabs = await (async () => {
    await page.goto(`${BASE}/settings`);
    // The settings side list (the shell has its own «Mesas abiertas» tabs).
    const list = page.locator('.settings__tabs [role="tab"]');
    await list.first().waitFor();
    return list.allInnerTexts();
  })();
  const ids = Object.entries(ES.settings.tabs)
    .filter(([, label]) => visibleTabs.map((x) => x.trim()).includes(label))
    .map(([id]) => id);
  if (ids.length < 11) fail('ajustes', 'tabs found', `only ${ids.join(', ')}`);
  if (!ids.includes('plan')) pass('ajustes', 'Plan y uso hidden (self-host edition)');
  for (const id of ids) {
    await settingsTab(page, id);
    if (id === 'providers') await statusColors(page, `ajustes-providers-${tag}`);
    await check(page, errors, s(`ajustes-${id}`), { tag, shot: true });
  }

  await context.close();
}

/**
 * Status vocabulary colours: «Conectado» uses the same success colour as the
 * «N conectados» summary; «Inactivo» is neutral ink-3 (never red / salmon).
 */
async function statusColors(page, screen) {
  const c = await page.evaluate(() => {
    const color = (el) => (el ? getComputedStyle(el).color : null);
    const probe = document.createElement('span');
    probe.style.color = 'var(--text-3)';
    document.body.appendChild(probe);
    const ink3 = getComputedStyle(probe).color;
    probe.style.color = 'var(--success)';
    const success = getComputedStyle(probe).color;
    probe.remove();
    const states = [...document.querySelectorAll('.provider__state')].map((el) => ({
      text: el.textContent.trim(),
      color: color(el),
    }));
    return {
      ink3,
      success,
      summary: color(document.querySelector('.providers__count .status[data-tone="ok"]')),
      states,
    };
  });
  expectEq(screen, 'summary «N conectados» is success green', c.summary, c.success);
  for (const st of c.states) {
    if (st.text === t('settings.providerRow.connected'))
      expectEq(screen, '«Conectado» is success green', st.color, c.success);
    else if (st.text === t('settings.providerRow.inactive'))
      expectEq(screen, '«Inactivo» is neutral ink-3', st.color, c.ink3);
    else fail(screen, 'unexpected provider state', st.text);
  }
}

/* ── the model-availability contract (desktop, light) ────────────────── */

async function modelsContract(browser, storage, ctx) {
  const { context, page, errors } = await newPage(browser, storage, 'desktop', 'light');
  const connected = await api('/providers/connected', { token: ctx.token });
  const byId = Object.fromEntries(connected.providers.map((p) => [p.id, p]));

  // Modelos activos page: «N de M modelos activos» per provider.
  await settingsTab(page, 'models');
  for (const p of connected.providers) {
    const name = {
      openrouter: 'OpenRouter',
      openai: 'OpenAI',
      anthropic: 'Anthropic',
      deepseek: 'DeepSeek',
    }[p.id];
    const row = page.locator('li.row', { hasText: name });
    const text = await row.innerText();
    const expected = plural('settings.providerRow.activeOfTotal', p.total, { active: p.active });
    expectEq('models-page', `${p.id} shows «${expected}»`, text.includes(expected), true);
  }
  expectEq('models-page', 'anthropic: 1 active of all its chat models', byId.anthropic.active, 1);

  // The dialog lists ALL models, the active one first and checked.
  await page
    .getByRole('button', { name: t('settings.models.chooseAria', { name: 'Anthropic' }) })
    .click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('checkbox').first().waitFor();
  const boxes = dialog.getByRole('checkbox');
  expectEq(
    'models-dialog',
    'lists every Anthropic chat model',
    await boxes.count(),
    byId.anthropic.total
  );
  expectEq(
    'models-dialog',
    'the active model is first and checked',
    await boxes.first().isChecked(),
    true
  );
  expectEq(
    'models-dialog',
    'count text equals checked boxes',
    (await dialog.innerText()).includes(
      t('settings.activeModels.count', { count: 1, total: byId.anthropic.total })
    ),
    true
  );
  await check(page, errors, 'models-dialog-anthropic', { tag: 'desktop-light' });
  await dialog.getByRole('button', { name: t('settings.activeModels.cancel') }).click();

  // OpenRouter: hundreds of models, searchable.
  await page
    .getByRole('button', { name: t('settings.models.chooseAria', { name: 'OpenRouter' }) })
    .click();
  await dialog.getByRole('checkbox').first().waitFor();
  expectEq(
    'models-dialog',
    'lists every OpenRouter chat model',
    await dialog.getByRole('checkbox').count(),
    byId.openrouter.total
  );
  await dialog.getByRole('searchbox').fill('claude');
  const found = await dialog.getByRole('checkbox').count();
  expectEq(
    'models-dialog',
    'search narrows the list',
    found > 0 && found < byId.openrouter.total,
    true
  );
  await check(page, errors, 'models-dialog-openrouter-search', { tag: 'desktop-light' });
  await dialog.getByRole('button', { name: t('settings.activeModels.cancel') }).click();

  // Consejo page + dialog: 4 seats, 4 listed, 4 counted.
  await settingsTab(page, 'council');
  const seatsShown = await page.locator('.council__seat').count();
  expectEq('council-page', 'manual seats listed', seatsShown, 4);
  expectEq(
    'council-page',
    'count matches the list',
    (await page.locator('section').first().innerText()).includes(
      plural('settings.council.manualBadge', 4)
    ),
    true
  );
  await page.getByRole('button', { name: t('settings.council.membersButton') }).click();
  const cdlg = page.getByRole('dialog');
  await cdlg.getByRole('checkbox').first().waitFor();
  const checked = await cdlg.locator('input[type="checkbox"]:checked').count();
  expectEq('council-dialog', '«N seleccionados» = checked boxes', checked, 4);
  expectEq(
    'council-dialog',
    'header says 4',
    (await cdlg.innerText()).includes(plural('settings.councilMembers.selectedCount', 4)),
    true
  );
  const groups = await cdlg.locator('.council-modal__group').count();
  expectEq('council-dialog', 'one group per enabled provider', groups, 4);
  await check(page, errors, 'council-dialog', { tag: 'desktop-light' });
  await cdlg.getByRole('button', { name: t('settings.councilMembers.cancel') }).click();

  // Switch DeepSeek «Inactivo» (no disconnect) from Proveedores.
  await settingsTab(page, 'providers');
  const sw = page.getByRole('switch', {
    name: t('settings.providerRow.enabledAria', { name: 'DeepSeek' }),
  });
  expectEq('providers', 'DeepSeek starts active', await sw.getAttribute('aria-checked'), 'true');
  await Promise.all([
    page.waitForResponse((r) => r.url().includes('/api/providers/connected')),
    sw.click(),
  ]);
  await page.reload();
  await page
    .getByRole('switch', { name: t('settings.providerRow.enabledAria', { name: 'DeepSeek' }) })
    .waitFor();
  expectEq(
    'providers',
    'inactive persists after reload',
    await page
      .getByRole('switch', { name: t('settings.providerRow.enabledAria', { name: 'DeepSeek' }) })
      .getAttribute('aria-checked'),
    'false'
  );
  const dsRow = await page.locator('li.provider', { hasText: 'DeepSeek' }).innerText();
  expectEq(
    'providers',
    'row still connected (key kept)',
    dsRow.includes(t('settings.providerRow.disconnect')),
    true
  );
  await statusColors(page, 'providers-deepseek-inactive');
  await check(page, errors, 'providers-deepseek-inactive', { tag: 'desktop-light' });

  // The composer no longer offers DeepSeek; the Council shows it «Inactivo».
  await page.goto(`${BASE}/`);
  await page
    .locator(`[aria-label^="${t('app.bar.modelLabel')}:"]`)
    .first()
    .click();
  await page.getByRole('listbox').first().waitFor();
  // By the provider label: OpenRouter also hosts models named «DeepSeek …».
  const dsOptions = await page
    .locator('.model-picker__list .model-option__provider')
    .filter({ hasText: /^DeepSeek$/ })
    .count();
  expectEq('composer-model', 'inactive provider models gone', dsOptions, 0);
  await page.keyboard.press('Escape');
  await settingsTab(page, 'council');
  const flagged = await page.locator('.council__seat[data-status="inactive"]').count();
  expectEq('council-page', 'DeepSeek seat flagged inactivo', flagged, 1);
  const meta = await page.locator('.panel .row__meta').first().innerText();
  expectEq(
    'council-page',
    '«3 modelos · 1 no participa»',
    meta.includes(plural('settings.council.manualBadge', 3)) &&
      meta.includes(plural('settings.council.notParticipating', 1)),
    true
  );
  await page.getByRole('button', { name: t('settings.council.membersButton') }).click();
  const cdlg2 = page.getByRole('dialog');
  await cdlg2.getByRole('checkbox').first().waitFor();
  const head = await cdlg2.locator('.dialog__desc').innerText();
  expectEq(
    'council-dialog',
    'inactive seat not counted',
    head.includes(plural('settings.councilMembers.selectedCount', 3)),
    true
  );
  expectEq(
    'council-dialog',
    'inactive seat listed and labelled',
    await cdlg2.locator('.seat[data-status="inactive"]').count(),
    1
  );
  await check(page, errors, 'council-dialog-inactive', { tag: 'desktop-light' });
  await cdlg2.getByRole('button', { name: t('settings.councilMembers.cancel') }).click();
  await settingsTab(page, 'models');
  expectEq(
    'models-page',
    'inactive provider marked',
    (await page.locator('li.row', { hasText: 'DeepSeek' }).innerText()).includes(
      t('settings.providerRow.inactive')
    ),
    true
  );
  await check(page, errors, 'models-page-inactive', { tag: 'desktop-light' });

  // Back on: the 4 seats and the selection return untouched.
  await settingsTab(page, 'providers');
  await Promise.all([
    page.waitForResponse((r) => r.url().includes('/api/providers/connected')),
    page
      .getByRole('switch', { name: t('settings.providerRow.enabledAria', { name: 'DeepSeek' }) })
      .click(),
  ]);
  await settingsTab(page, 'council');
  expectEq(
    'council-page',
    're-enabled: 4 seats participate again',
    await page.locator('.council__seat[data-status="ok"]').count(),
    4
  );

  // «Modelos activos» persists after reload.
  await settingsTab(page, 'models');
  await page
    .getByRole('button', { name: t('settings.models.chooseAria', { name: 'DeepSeek' }) })
    .click();
  const d3 = page.getByRole('dialog');
  await d3.getByRole('checkbox').first().waitFor();
  await d3.getByRole('checkbox').first().click();
  await d3.getByRole('button', { name: t('settings.activeModels.save') }).click();
  await d3.waitFor({ state: 'detached' });
  await page.reload();
  const total = byId.deepseek.total;
  const ds = await page.locator('li.row', { hasText: 'DeepSeek' }).innerText();
  expectEq(
    'models-page',
    'selection persists after reload',
    ds.includes(plural('settings.providerRow.activeOfTotal', total, { active: total - 1 })),
    true
  );

  if (errors.length) fail('models-contract', 'console/5xx', errors.join(' || '));
  await context.close();
}

/* ── main ────────────────────────────────────────────────────────────── */

async function main() {
  mkdirSync(OUT, { recursive: true });
  console.log(`QA against ${BASE} (db ${DB}) as ${QA_EMAIL}`);
  let ctx;
  const browser = await chromium.launch({ executablePath: CHROME });
  try {
    ctx = await seed();
    const storage = await login(browser);
    await modelsContract(browser, storage, ctx);
    for (const viewport of ['desktop', 'mobile']) {
      for (const scheme of ['light', 'dark']) {
        console.log(`walk ${viewport} ${scheme}`);
        await walk(browser, storage, viewport, scheme, ctx);
      }
    }
  } catch (err) {
    fail('run', 'aborted', err.stack?.split('\n').slice(0, 3).join(' ') ?? String(err));
  } finally {
    await browser.close();
    cleanup();
  }
  const report = { base: BASE, at: new Date().toISOString(), passes: passes.length, findings };
  writeFileSync(`${OUT}qa-findings.json`, JSON.stringify(report, null, 2));
  console.log(`\n${passes.length} checks passed, ${findings.length} findings`);
  process.exit(findings.length ? 1 : 0);
}

main();
