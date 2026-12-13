/**
 * DEV-ONLY fixtures for the private admin (`?scenario=admin…&route=/admin…`).
 * Self-contained on purpose: it never imports `src/admin`, so the public build
 * (without the module) still type-checks. Shapes follow `apps/api/src/admin`.
 *
 * Scenarios:
 *  - `admin`          owner, panel open, full data
 *  - `admin-admin`    role «Admin» (acts, no roles / export)
 *  - `admin-support`  role «Soporte» (read only)
 *  - `admin-enrol`    first time: two-step enrolment (QR)
 *  - `admin-code`     enrolled, the code screen (code 000000 is wrong)
 *  - `admin-host`     the panel lives on its own host
 *  - `admin-denied`   signed in but not on the team
 *  - `admin-empty`    a fresh instance: no accounts, no visits, no apps
 *  - `admin-error`    every section fails to load
 *  - `admin-loading`  every section stays loading
 *  - `admin-stepup`   actions ask for a fresh code first (000000 is wrong)
 *  - `admin-long`     long e-mails, names and many rows
 */

type Json = Record<string, unknown> | unknown[];

const DAY = 86_400_000;
const now = () => Date.now();
const ago = (ms: number) => new Date(now() - ms).toISOString();
const dayKey = (offset: number) => new Date(now() - offset * DAY).toISOString().slice(0, 10);

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

/** Deterministic pseudo-random so captures stay stable. */
function seeded(seed: number) {
  let s = seed;
  return () => {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    return s / 0x7fffffff;
  };
}

const LONG = (s: string) => s === 'admin-long';

function whoami(scenario: string) {
  const role =
    scenario === 'admin-support' ? 'support' : scenario === 'admin-admin' ? 'admin' : 'owner';
  if (scenario === 'admin-denied') return { isAdmin: false };
  return {
    isAdmin: true,
    role,
    email: 'ana@example.com',
    adminHost: scenario === 'admin-host' ? 'admin.example.org' : null,
    onAdminHost: scenario !== 'admin-host',
    enrolled: scenario !== 'admin-enrol',
    recoveryLeft: 7,
    session: !['admin-enrol', 'admin-code', 'admin-host'].includes(scenario),
    trusted: false,
  };
}

function qr() {
  const rnd = seeded(7);
  const size = 29;
  const rows: string[] = [];
  for (let y = 0; y < size; y++) {
    let row = '';
    for (let x = 0; x < size; x++) {
      const finder = (x < 7 && y < 7) || (x >= size - 7 && y < 7) || (x < 7 && y >= size - 7);
      if (finder) {
        const fx = x >= size - 7 ? x - (size - 7) : x;
        const fy = y >= size - 7 ? y - (size - 7) : y;
        const ring = Math.max(Math.abs(fx - 3), Math.abs(fy - 3));
        row += ring === 2 ? '0' : '1';
      } else row += rnd() > 0.52 ? '1' : '0';
    }
    rows.push(row);
  }
  return { size, rows };
}

const EMAILS = [
  'marta.gomez@example.com',
  'luis.ramirez@example.com',
  'sofia@estudio-norte.example',
  'carlos.p@example.com',
  'valentina.rios@example.com',
  'diego@ferreteria-sur.example',
  'camila.ortega@example.com',
  'andres.mejia@example.com',
];
const LONG_EMAIL =
  'maria.fernanda.de.los.angeles.gutierrez-villanueva@consultora-estrategica-latinoamericana.example';

function users(scenario: string, query: URLSearchParams) {
  if (scenario === 'admin-empty')
    return {
      plans: [{ id: 'free', name: 'Gratis' }],
      total: 0,
      page: 0,
      pageSize: 50,
      hasMore: false,
      users: [],
    };
  const n = LONG(scenario) ? 50 : EMAILS.length;
  const rnd = seeded(3);
  let list = Array.from({ length: n }, (_, i) => {
    const email =
      i === 0 && LONG(scenario)
        ? LONG_EMAIL
        : EMAILS[i % EMAILS.length]!.replace('@', i >= EMAILS.length ? `+${i}@` : '@');
    const plan = i % 4 === 0 ? 'pro' : i % 3 === 0 ? 'basica' : null;
    return {
      id: `u${100 + i}`,
      email,
      name:
        i === 0 && LONG(scenario)
          ? 'María Fernanda de los Ángeles Gutiérrez Villanueva'
          : ([
              'Marta Gómez',
              'Luis Ramírez',
              'Sofía',
              null,
              'Valentina Ríos',
              'Diego',
              'Camila Ortega',
              'Andrés Mejía',
            ][i % 8] ?? null),
      createdAt: ago((i + 1) * 3.3 * DAY),
      verified: i % 5 !== 3,
      providers: i % 3,
      creditsUsd: Math.round(rnd() * 4000) / 100,
      planId: plan,
      planStatus: plan ? (i === 4 ? 'past_due' : 'active') : null,
      computer: i % 4 === 1 ? 'running' : i % 4 === 2 ? 'stopped' : 'none',
      hoursThisMonth: i % 4 === 1 ? Math.round(rnd() * 400) / 10 : 0,
      lastActiveAt: i === 6 ? null : ago(rnd() * 5 * DAY),
      suspended: i === 5 ? 'spam' : null,
    };
  });
  const q = (query.get('q') ?? '').toLowerCase();
  if (q) list = list.filter((u) => u.email.includes(q) || (u.name ?? '').toLowerCase().includes(q));
  if (query.get('status') === 'suspended') list = list.filter((u) => u.suspended);
  if (query.get('status') === 'active') list = list.filter((u) => !u.suspended);
  const page = Number(query.get('page') ?? 0);
  const pageSize = 25;
  return {
    plans: [
      { id: 'free', name: 'Gratis' },
      { id: 'basica', name: 'Básica' },
      { id: 'pro', name: 'Pro' },
    ],
    total: list.length,
    page,
    pageSize,
    hasMore: (page + 1) * pageSize < list.length,
    users: list.slice(page * pageSize, (page + 1) * pageSize),
  };
}

function userDetail(scenario: string, id: string) {
  const suspended = id === 'u105';
  const email = LONG(scenario)
    ? LONG_EMAIL
    : id === 'u105'
      ? 'diego@ferreteria-sur.example'
      : 'marta.gomez@example.com';
  return {
    account: {
      id,
      email,
      name: LONG(scenario) ? 'María Fernanda de los Ángeles Gutiérrez Villanueva' : 'Marta Gómez',
      displayName: 'Marta',
      country: 'MX',
      timezone: 'America/Mexico_City',
      language: 'es',
      createdAt: ago(41 * DAY),
      verified: true,
      methods: ['google', 'password'],
    },
    providers: [
      { providerId: 'anthropic', enabled: true, since: ago(40 * DAY) },
      { providerId: 'openai', enabled: true, since: ago(12 * DAY) },
    ],
    plan: {
      planId: 'pro',
      interval: 'month',
      status: 'active',
      periodEnd: ago(-18 * DAY),
      creditsInAuto: true,
      polarCustomerId: '8c1f2a7e-33b0-4d6a-9f1e-1b2c3d4e5f60',
      polarSubscriptionId: 'a0b1c2d3-e4f5-4a6b-8c7d-9e0f1a2b3c4d',
      links: { customer: null, subscription: null },
    },
    credits: {
      balanceUsd: 12.4,
      ledger: [
        {
          id: 'l1',
          kind: 'usage',
          amountUsd: -0.42,
          providerId: 'anthropic',
          modelId: 'claude-sonnet-4-5',
          inputTokens: 18200,
          outputTokens: 2300,
          note: null,
          admin: false,
          createdAt: ago(2 * 3600_000),
        },
        {
          id: 'l2',
          kind: 'adjustment',
          amountUsd: 5,
          providerId: null,
          modelId: null,
          inputTokens: null,
          outputTokens: null,
          note: 'Compensación por la caída del 3 de noviembre',
          admin: true,
          createdAt: ago(3 * DAY),
        },
        {
          id: 'l3',
          kind: 'topup',
          amountUsd: 10,
          providerId: null,
          modelId: null,
          inputTokens: null,
          outputTokens: null,
          note: null,
          admin: false,
          createdAt: ago(9 * DAY),
        },
        {
          id: 'l4',
          kind: 'usage',
          amountUsd: -1.18,
          providerId: 'openai',
          modelId: 'gpt-5.1',
          inputTokens: 52100,
          outputTokens: 7400,
          note: null,
          admin: false,
          createdAt: ago(10 * DAY),
        },
      ],
    },
    usage: {
      days: 30,
      activeDays: 17,
      byMode: [
        { mode: 'single', requests: 214, tokens: 812000 },
        { mode: 'council', requests: 18, tokens: 260000 },
        { mode: 'mixin', requests: 7, tokens: 98000 },
      ],
      byModel: [
        { providerId: 'anthropic', modelId: 'claude-sonnet-4-5', requests: 150, tokens: 640000 },
        { providerId: 'openai', modelId: 'gpt-5.1', requests: 70, tokens: 410000 },
        { providerId: 'google', modelId: 'gemini-2.5-pro', requests: 19, tokens: 120000 },
      ],
      totals: {
        conversations: 46,
        modelCalls: 239,
        imagineRuns: 2,
        browserRuns: 5,
        documents: 9,
        connectors: 1,
      },
    },
    computer: {
      state: 'running',
      planId: 'pro',
      lastActiveAt: ago(40 * 60_000),
      hoursThisMonth: 31.5,
      sessions: [],
    },
    apps: [
      {
        id: 'a1',
        slug: 'presupuesto-boda',
        published: true,
        version: 3,
        publishedAt: ago(6 * DAY),
        createdAt: ago(20 * DAY),
        size: 182_000,
      },
      {
        id: 'a2',
        slug: 'quiz-geografia',
        published: false,
        version: null,
        publishedAt: null,
        createdAt: ago(2 * DAY),
        size: 54_000,
      },
    ],
    security: {
      logins: [
        {
          id: 'g1',
          method: 'google',
          ip: '189.203.14.7',
          userAgent: 'Mozilla/5.0',
          country: 'MX',
          city: 'Guadalajara',
          device: 'desktop',
          os: 'macOS',
          browser: 'Chrome',
          createdAt: ago(5 * 3600_000),
        },
        {
          id: 'g2',
          method: 'refresh',
          ip: '189.203.14.7',
          userAgent: 'Mozilla/5.0',
          country: 'MX',
          city: 'Guadalajara',
          device: 'mobile',
          os: 'iOS',
          browser: 'Safari',
          createdAt: ago(DAY),
        },
        {
          id: 'g3',
          method: 'password',
          ip: null,
          userAgent: null,
          country: 'MX',
          city: null,
          device: 'desktop',
          os: 'Windows',
          browser: 'Edge',
          createdAt: ago(95 * DAY),
        },
      ],
      sessions: [
        {
          id: 's1',
          ip: '189.203.14.7',
          userAgent:
            'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_6) AppleWebKit/605.1.15 (KHTML, like Gecko) Chrome/131.0 Safari/537.36',
          lastSeenAt: ago(40 * 60_000),
          createdAt: ago(3 * DAY),
        },
      ],
      sharedIp: [{ id: 'u107', email: 'andres.mejia@example.com', signIns: 3 }],
    },
    signup: { source: 'google', medium: null, campaign: null, country: 'MX', city: 'Guadalajara' },
    suspension: suspended
      ? {
          reason: 'spam',
          note: 'Envió 4.000 correos desde la computadora en una hora.',
          createdAt: ago(2 * DAY),
          appsUnpublished: true,
        }
      : null,
    actions: [
      {
        id: 'x1',
        action: 'credits.adjust',
        actorEmail: 'ana@example.com',
        reason: 'Compensación por la caída del 3 de noviembre',
        createdAt: ago(3 * DAY),
      },
    ],
  };
}

function overview(scenario: string) {
  const empty = scenario === 'admin-empty';
  return {
    headline: empty
      ? { users: 0, active7d: 0, new7d: 0, paying: 0, suspended: 0 }
      : { users: 1284, active7d: 412, new7d: 57, paying: 96, suspended: 3 },
    attention: empty
      ? []
      : [
          { key: 'services_down', tone: 'danger', section: 'infra', count: 1, detail: 'searxng' },
          { key: 'errors', tone: 'danger', section: 'infra', count: 14 },
          { key: 'past_due', tone: 'note', section: 'money', count: 2 },
          { key: 'long_awake', tone: 'note', section: 'infra', count: 1, detail: '8' },
          { key: 'team_2fa', tone: 'note', section: 'security', count: 1 },
        ],
    live: live(empty),
  };
}

function live(empty: boolean) {
  return {
    at: new Date().toISOString(),
    onlineUsers: empty ? 0 : 23,
    runningGenerations: empty ? 0 : 4,
    browserRuns: empty ? 0 : 1,
    awakeComputers: empty ? 0 : 6,
    landingVisitors: empty ? 0 : 11,
    landingCountries: empty
      ? []
      : [
          { key: 'MX', count: 4 },
          { key: 'CO', count: 3 },
          { key: 'ES', count: 2 },
          { key: 'AR', count: 1 },
          { key: 'US', count: 1 },
        ],
    signupsToday: empty ? 0 : 9,
    signInsLastHour: empty ? 0 : 31,
  };
}

function rows(keys: string[], seed: number, scale = 1000) {
  const rnd = seeded(seed);
  let left = scale;
  const out = keys.map((key) => {
    const count = Math.max(1, Math.round(left * (0.25 + rnd() * 0.35)));
    left = Math.max(1, left - count);
    return { key, count };
  });
  const total = out.reduce((s, r) => s + r.count, 0);
  return out.map((r) => ({ ...r, share: Math.round((r.count / total) * 1000) / 10 }));
}

function series(days: number, seed: number, keys: string[], scale: number) {
  const rnd = seeded(seed);
  return Array.from({ length: days }, (_, i) => {
    const row: Record<string, number | string> = { date: dayKey(days - 1 - i) };
    keys.forEach((k, j) => {
      row[k] = Math.round((scale / (j + 1) / (j ? 3 : 1)) * (0.7 + rnd() * 0.6));
    });
    return row;
  });
}

const rangeDays = (q: URLSearchParams) =>
  q.get('range') === '7d' ? 7 : q.get('range') === '90d' ? 90 : 30;

function landing(scenario: string, q: URLSearchParams) {
  const empty = scenario === 'admin-empty';
  const d = rangeDays(q);
  if (empty)
    return {
      kpis: {
        visits: 0,
        uniqueVisitors: 0,
        interested: 0,
        ctaClicks: 0,
        signups: 0,
        conversion: 0,
        visitsChange: null,
        medianEngagedS: null,
        medianScroll: null,
      },
      series: series(d, 1, ['visits', 'uniques', 'signups'], 0),
      funnel: [],
      sources: [],
      mediums: [],
      campaigns: [],
      referrers: [],
      countries: [],
      cities: [],
      devices: [],
      os: [],
      browsers: [],
      languages: [],
      pages: [],
      sections: [],
      buttons: [],
      questions: [],
      live: { visits: 0, countries: [] },
    };
  return {
    kpis: {
      visits: 18420,
      uniqueVisitors: 9310,
      interested: 4120,
      ctaClicks: 1630,
      signups: 412,
      conversion: 2.2,
      visitsChange: 14,
      medianEngagedS: 48,
      medianScroll: 62,
    },
    series: series(d, 1, ['visits', 'uniques', 'signups'], 620),
    funnel: [
      { key: 'visit', count: 18420 },
      { key: 'interested', count: 4120 },
      { key: 'cta', count: 1630 },
      { key: 'signup', count: 412 },
    ],
    sources: rows(['direct', 'google', 'instagram', 'ai', 'linkedin', 'other'], 11),
    mediums: rows(['none', 'referral', 'social', 'cpc'], 12),
    campaigns: rows(['lanzamiento-nov', 'newsletter-octubre'], 13, 300),
    referrers: rows(['news.ycombinator.com', 'linkedin.com', 'chatgpt.com', 'reddit.com'], 14, 500),
    countries: rows(['MX', 'CO', 'ES', 'AR', 'US', 'CL', 'PE', 'BR', 'unknown'], 15, 18420),
    cities: rows(['Ciudad de México', 'Bogotá', 'Madrid', 'Buenos Aires', 'Medellín'], 16),
    devices: rows(['desktop', 'mobile', 'tablet'], 17),
    os: rows(['macOS', 'Windows', 'iOS', 'Android', 'Linux'], 18),
    browsers: rows(['Chrome', 'Safari', 'Firefox', 'Edge'], 19),
    languages: rows(['es', 'en', 'pt'], 20),
    pages: rows(['/', '/precios', '/open-source'], 21),
    sections: rows(['hero', 'consejo', 'precios', 'faq'], 22),
    buttons: rows(['hero_cta', 'pricing_free', 'nav_login', 'github'], 23, 1600),
    questions: rows(['faq_free', 'faq_keys', 'faq_privacy'], 24, 300),
    live: {
      visits: 11,
      countries: [
        { key: 'MX', count: 4 },
        { key: 'CO', count: 3 },
        { key: 'ES', count: 2 },
      ],
    },
  };
}

function appAnalytics(scenario: string, q: URLSearchParams) {
  const empty = scenario === 'admin-empty';
  const d = rangeDays(q);
  return {
    kpis: empty
      ? {
          users: 0,
          dau: 0,
          wau: 0,
          mau: 0,
          activeInRange: 0,
          signups: 0,
          signupsChange: null,
          stickiness: 0,
          medianMinutesToFirstMessage: null,
        }
      : {
          users: 1284,
          dau: 138,
          wau: 412,
          mau: 806,
          activeInRange: 806,
          signups: 412,
          signupsChange: 9,
          stickiness: 17,
          medianMinutesToFirstMessage: 6,
        },
    series: series(d, 2, ['active', 'signups'], empty ? 0 : 140),
    funnel: empty
      ? []
      : [
          { key: 'registered', count: 412 },
          { key: 'verified', count: 371 },
          { key: 'firstMessage', count: 298 },
          { key: 'returned', count: 163 },
          { key: 'paid', count: 21 },
        ],
    cohorts: empty
      ? []
      : Array.from({ length: 6 }, (_, i) => ({
          week: dayKey((6 - i) * 7),
          size: 60 + i * 7,
          weeks: [100, 54, 41, 36, 33, 31, 30, 29].slice(0, 6 - i),
        })),
    signupSources: empty ? [] : rows(['direct', 'google', 'instagram', 'ai'], 31, 412),
    countries: empty ? [] : rows(['MX', 'CO', 'ES', 'AR', 'US', 'CL'], 32, 806),
    cities: empty ? [] : rows(['Ciudad de México', 'Bogotá', 'Madrid'], 33),
    devices: empty ? [] : rows(['desktop', 'mobile'], 34),
    features: {
      modes: empty
        ? []
        : [
            { key: 'single', count: 9120, users: 790 },
            { key: 'council', count: 840, users: 211 },
            { key: 'mixin', count: 310, users: 96 },
          ],
      tools: empty
        ? []
        : rows(['web_search', 'create_file', 'agenda_create', 'run_code', 'browser'], 35),
      tasks: empty ? [] : rows(['conversation', 'writing', 'research', 'code', 'assistant'], 36),
      feedback: empty ? {} : { up: 340, down: 41 },
      imagineRuns: empty ? 0 : 58,
      browserRuns: empty ? 0 : 122,
      computerHours: empty ? 0 : 1840,
      documents: empty ? 0 : 905,
    },
  };
}

function insights(scenario: string) {
  if (scenario === 'admin-empty') return { insights: [] };
  return {
    insights: [
      { code: 'traffic_change', tone: 'good', params: { pct: 14 } },
      { code: 'top_source', tone: 'note', params: { source: 'google', share: 31 } },
      { code: 'top_country', tone: 'note', params: { country: 'MX', share: 28 } },
      { code: 'low_conversion', tone: 'bad', params: { pct: 2.2 } },
      { code: 'activation', tone: 'good', params: { pct: 72 } },
    ],
  };
}

function money(scenario: string, q: URLSearchParams) {
  const empty = scenario === 'admin-empty';
  const month = q.get('month') ?? new Date().toISOString().slice(0, 7);
  const months = Array.from({ length: 6 }, (_, i) => {
    const d = new Date();
    d.setUTCDate(1);
    d.setUTCMonth(d.getUTCMonth() - (5 - i));
    return d.toISOString().slice(0, 7);
  });
  return {
    period: month,
    fraction: 0.43,
    plans: [
      {
        planId: 'free',
        name: 'Gratis',
        priceMonthlyUsd: null,
        subscribers: {},
        paying: 0,
        mrrUsd: 0,
        revenueUsd: 0,
        feesUsd: 0,
        computerHours: empty ? 0 : 812,
        computerCostUsd: empty ? 0 : 24.36,
        marginUsd: empty ? 0 : -24.36,
      },
      {
        planId: 'basica',
        name: 'Básica',
        priceMonthlyUsd: 9,
        subscribers: empty ? {} : { active: 61, past_due: 2 },
        paying: empty ? 0 : 63,
        mrrUsd: empty ? 0 : 567,
        revenueUsd: empty ? 0 : 243.8,
        feesUsd: empty ? 0 : 14.2,
        computerHours: empty ? 0 : 640,
        computerCostUsd: empty ? 0 : 32,
        marginUsd: empty ? 0 : 197.6,
      },
      {
        planId: 'pro',
        name: 'Pro',
        priceMonthlyUsd: 29,
        subscribers: empty ? {} : { active: 33 },
        paying: empty ? 0 : 33,
        mrrUsd: empty ? 0 : 957,
        revenueUsd: empty ? 0 : 411.5,
        feesUsd: empty ? 0 : 22.1,
        computerHours: empty ? 0 : 388,
        computerCostUsd: null,
        marginUsd: null,
      },
    ],
    credits: {
      soldUsd: empty ? 0 : 640,
      orders: empty ? 0 : 58,
      revenueUsd: empty ? 0 : 612.4,
      feesUsd: empty ? 0 : 27.6,
      usedUsd: empty ? 0 : 431.2,
      providerCostUsd: empty ? 0 : 287.5,
      marginUsd: empty ? 0 : 297.3,
    },
    fixed: empty
      ? []
      : [
          { label: 'Servidor principal', usd: 17.2 },
          { label: 'Dominio y correo', usd: 2.6 },
        ],
    total: {
      mrrUsd: empty ? 0 : 1524,
      revenueUsd: empty ? 0 : 1267.7,
      costsUsd: null,
      marginUsd: null,
    },
    configured: {
      prices: true,
      creditsPricing: true,
      paymentFees: true,
      volumeCost: false,
      fixedCosts: true,
    },
    historyEstimated: true,
    history: months.map((p, i) => ({
      period: p,
      revenueUsd: empty ? 0 : Math.round(600 + i * 140),
      costsUsd: empty ? 0 : Math.round(280 + i * 30),
      marginUsd: empty ? 0 : Math.round(320 + i * 110),
    })),
  };
}

function computers(scenario: string) {
  const empty = scenario === 'admin-empty';
  return {
    period: new Date().toISOString().slice(0, 7),
    provider: empty ? null : 'docker',
    states: empty ? {} : { running: 6, stopped: 41 },
    awake: empty
      ? []
      : [
          {
            userId: 'u101',
            email: 'luis.ramirez@example.com',
            planId: 'pro',
            startedAt: ago(9.5 * 3600_000),
            lastActiveAt: ago(3 * 60_000),
            awakeHours: 9.5,
          },
          {
            userId: 'u100',
            email: 'marta.gomez@example.com',
            planId: 'basica',
            startedAt: ago(1.2 * 3600_000),
            lastActiveAt: ago(60_000),
            awakeHours: 1.2,
          },
        ],
    hours: empty
      ? []
      : [
          { userId: 'u101', email: 'luis.ramirez@example.com', hours: 92.4, sessions: 31 },
          { userId: 'u100', email: 'marta.gomez@example.com', hours: 31.5, sessions: 12 },
          { userId: 'u104', email: 'valentina.rios@example.com', hours: 8.1, sessions: 4 },
        ],
    totalHours: empty ? 0 : 1840,
  };
}

function apps(scenario: string) {
  if (scenario === 'admin-empty') return { apps: [] };
  return {
    apps: [
      {
        id: 'a1',
        slug: 'presupuesto-boda',
        userId: 'u100',
        email: 'marta.gomez@example.com',
        publishedAt: ago(6 * DAY),
        createdAt: ago(20 * DAY),
        version: 3,
        size: 182_000,
        url: 'https://example.org/presupuesto-boda',
        visits: null,
      },
      {
        id: 'a3',
        slug: 'menu-cafeteria-luna',
        userId: 'u102',
        email: 'sofia@estudio-norte.example',
        publishedAt: ago(11 * DAY),
        createdAt: ago(14 * DAY),
        version: 1,
        size: 96_000,
        url: 'https://example.org/menu-cafeteria-luna',
        visits: null,
      },
    ],
  };
}

function health(scenario: string) {
  const empty = scenario === 'admin-empty';
  return {
    checkedAt: new Date().toISOString(),
    api: {
      status: 'up',
      uptimeS: 3 * 86_400 + 4000,
      rssMb: 312,
      node: 'v24.11.0',
      runningGenerations: 4,
      browserRuns: 1,
    },
    services: [
      { id: 'database', status: 'up', latencyMs: 3 },
      {
        id: 'redis',
        status: 'up',
        latencyMs: 1,
        queues: {
          'r8e-worker': { waiting: 2, failed: 0 },
          'r8e-reminders': { waiting: 0, failed: 1 },
        },
      },
      {
        id: 'searxng',
        status: empty ? 'up' : 'down',
        latencyMs: empty ? 120 : undefined,
        detail: empty ? undefined : 'ECONNREFUSED',
      },
      { id: 'gotenberg', status: 'up', latencyMs: 18 },
      { id: 'converter', status: 'up', latencyMs: 22 },
      { id: 'latex', status: 'off' },
      { id: 'browser', status: 'up', latencyMs: 40 },
      { id: 'computers', status: 'up', latencyMs: 12 },
      { id: 'email', status: 'up', latencyMs: 210 },
    ],
    errors: {
      windowHours: 24,
      total: empty ? 0 : 14,
      requestsSinceStart: 182_340,
      startedAt: ago(3 * DAY),
      byRoute: empty
        ? []
        : [
            { route: 'POST /api/chat/stream', status: 502, count: 9, lastAt: ago(20 * 60_000) },
            { route: 'GET /api/search', status: 500, count: 5, lastAt: ago(2 * 3600_000) },
          ],
    },
  };
}

function audit(scenario: string, q: URLSearchParams) {
  if (scenario === 'admin-empty') return { total: 0, page: 0, pageSize: 50, rows: [], actions: [] };
  const base = [
    {
      action: 'credits.adjust',
      targetType: 'user',
      targetId: 'u100',
      reason: 'Compensación por la caída del 3 de noviembre',
    },
    {
      action: 'user.suspended',
      targetType: 'user',
      targetId: 'u105',
      reason: 'Envió 4.000 correos desde la computadora en una hora.',
    },
    { action: 'admin.session.opened', targetType: null, targetId: null, reason: null },
    { action: 'admin.trust.granted', targetType: null, targetId: null, reason: null },
    {
      action: 'app.retired',
      targetType: 'app',
      targetId: 'cm3x9q0a40001l808f2k7h1zq',
      reason: 'Página de phishing',
    },
    {
      action: 'role.granted',
      targetType: 'role',
      targetId: 'soporte@example.com',
      reason: 'Se suma al equipo de soporte',
    },
    { action: 'admin.session.failed', targetType: null, targetId: null, reason: null },
  ];
  const n = LONG(scenario) ? 70 : base.length;
  let list = Array.from({ length: n }, (_, i) => ({
    id: `au${i}`,
    actorEmail: i % 3 === 2 ? 'luis@example.com' : 'ana@example.com',
    ...base[i % base.length]!,
    ip: '181.49.112.30',
    userAgent: 'Mozilla/5.0',
    createdAt: ago(i * 5 * 3600_000 + 600_000),
  }));
  const action = q.get('action');
  if (action) list = list.filter((r) => r.action === action);
  const actor = q.get('actor');
  if (actor) list = list.filter((r) => r.actorEmail.includes(actor));
  const page = Number(q.get('page') ?? 0);
  return {
    total: list.length,
    page,
    pageSize: 50,
    rows: list.slice(page * 50, page * 50 + 50),
    actions: [...new Set(base.map((b) => b.action))],
  };
}

function team(scenario: string) {
  return {
    members: [
      {
        email: 'ana@example.com',
        role: 'owner',
        bootstrap: true,
        hasAccount: true,
        userId: 'u1',
        twoFactor: true,
        lastPanelSession: ago(60_000),
        since: null,
      },
      {
        email: 'luis@example.com',
        role: 'admin',
        bootstrap: false,
        hasAccount: true,
        userId: 'u2',
        twoFactor: true,
        lastPanelSession: ago(2 * DAY),
        since: ago(30 * DAY),
      },
      {
        email: 'soporte@example.com',
        role: 'support',
        bootstrap: false,
        hasAccount: scenario !== 'admin-empty',
        userId: null,
        twoFactor: false,
        lastPanelSession: null,
        since: ago(DAY),
      },
    ],
  };
}

function metrics(path: string, scenario: string): Json {
  const empty = scenario === 'admin-empty';
  const p = path.split('?')[0]!.replace('/admin/metrics/', '');
  const days = (scale: number, seed: number) =>
    Array.from({ length: 30 }, (_, i) => ({
      date: dayKey(29 - i),
      count: empty ? 0 : Math.round(scale * (0.6 + seeded(seed + i)() * 0.8)),
    }));
  switch (p) {
    case 'overview':
      return empty
        ? { totalUsers: 0, activeToday: 0, totalTokens: 0, totalRequests: 0, registeredToday: 0 }
        : {
            totalUsers: 1284,
            activeToday: 138,
            totalTokens: 48_200_000,
            totalRequests: 102_400,
            registeredToday: 9,
          };
    case 'registrations':
      return { period: '30d', days: days(14, 1) };
    case 'active-users':
      return { period: '30d', days: days(130, 2) };
    case 'usage':
      return {
        period: '30d',
        byProvider: [
          { providerId: 'anthropic', totalTokens: 21_000_000, totalRequests: 44_000 },
          { providerId: 'openai', totalTokens: 17_000_000, totalRequests: 38_000 },
        ],
        byModel: [
          {
            providerId: 'anthropic',
            modelId: 'claude-sonnet-4-5',
            totalTokens: 18_000_000,
            totalRequests: 36_000,
          },
          {
            providerId: 'openai',
            modelId: 'gpt-5.1',
            totalTokens: 15_000_000,
            totalRequests: 31_000,
          },
        ],
      };
    case 'modes':
      return {
        period: '30d',
        modes: [
          { mode: 'single', count: 9120 },
          { mode: 'council', count: 840 },
          { mode: 'mixin', count: 310 },
        ],
      };
    case 'latency':
      return {
        period: '30d',
        providers: [
          { providerId: 'anthropic', avgLatencyMs: 2100, requestCount: 44_000 },
          { providerId: 'openai', avgLatencyMs: 1700, requestCount: 38_000 },
        ],
      };
    case 'costs':
      return {
        period: '30d',
        totalCostUsd: 412.3,
        byProvider: [
          {
            providerId: 'anthropic',
            totalCostUsd: 240.1,
            totalTokens: 21_000_000,
            requestCount: 44_000,
          },
          {
            providerId: 'openai',
            totalCostUsd: 172.2,
            totalTokens: 17_000_000,
            requestCount: 38_000,
          },
        ],
        byModel: [
          {
            providerId: 'anthropic',
            modelId: 'claude-sonnet-4-5',
            inputTokens: 15_000_000,
            outputTokens: 3_000_000,
            totalTokens: 18_000_000,
            requestCount: 36_000,
            estimatedCostUsd: 210.4,
          },
        ],
      };
    case 'adoption':
      return {
        totalUsers: 1284,
        activeUsers: 806,
        usersWithProviders: 640,
        councilUsers: 211,
        activationRate: 62.8,
        providerConnectionRate: 49.8,
        councilAdoptionRate: 16.4,
      };
    case 'retention':
      return { activeLastWeek: 390, activeThisWeek: 412, retained: 288, retentionRate: 73.8 };
    case 'token-ratio':
      return {
        period: '30d',
        providers: [
          {
            providerId: 'anthropic',
            inputTokens: 17_000_000,
            outputTokens: 4_000_000,
            ratio: 4.25,
            requestCount: 44_000,
          },
        ],
      };
    case 'time-to-first-chat':
      return {
        averageHours: 3.1,
        medianHours: 0.1,
        totalUsersWithChat: 980,
        buckets: [
          { label: '<1h', max: 1, count: 760 },
          { label: '1-24h', max: 24, count: 150 },
          { label: '>24h', max: 9999, count: 70 },
        ],
      };
    case 'demographics':
      return {
        countries: [
          { country: 'MX', count: 380 },
          { country: 'CO', count: 210 },
          { country: 'ES', count: 160 },
        ],
        timezones: [{ timezone: 'America/Mexico_City', count: 360 }],
      };
    case 'usage-heatmap': {
      const rnd = seeded(9);
      const ds = Array.from({ length: 180 }, (_, i) => ({
        date: dayKey(179 - i),
        tokens: empty ? 0 : Math.round(rnd() * 400_000),
      }));
      return {
        period: '6m',
        days: ds,
        totalTokens: ds.reduce((s, d) => s + d.tokens, 0),
        peakTokens: 400_000,
        activeDays: empty ? 0 : 172,
      };
    }
    default:
      return {};
  }
}

/** Remembers whether the step-up code was given in this preview session. */
let stepUpOk = false;
const trustedState = { count: 2, lastUsedAt: ago(26 * 3600_000) };

/**
 * Answers `/admin…` for the admin scenarios (`path` without `/api`). Returns
 * null for any other scenario so the app keeps treating the user as non-admin.
 */
export function adminFixture(
  path: string,
  init: RequestInit | undefined,
  scenario: string
): Response | Promise<Response> | null {
  if (!scenario.startsWith('admin')) return null;
  const u = new URL(path, 'http://x');
  const p = u.pathname.replace(/^\/admin/, '') || '/';
  const q = u.searchParams;
  const method = (init?.method ?? 'GET').toUpperCase();
  const body = (() => {
    try {
      return init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
    } catch {
      return {};
    }
  })();

  if (p === '/whoami') return json(whoami(scenario));

  // The gate.
  if (p === '/auth/totp/setup')
    return json({
      secret: 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP',
      otpauthUrl: 'otpauth://totp/x',
      qr: qr(),
    });
  if (p === '/auth/totp/enable' || p === '/auth/recovery-codes') {
    if (body.code === '000000')
      return json({ error: 'Wrong code', code: 'ADMIN_CODE_INVALID' }, 400);
    return json({
      recoveryCodes: [
        '7KQ2-M9XD',
        'P4HV-2LZA',
        'W8RT-6NCE',
        'B3JF-Q7UK',
        'D5YS-1GMW',
        'H9NC-4VPB',
        'R2XE-8TKJ',
        'L6AU-3FQZ',
        'C7MG-5WHR',
        'T1PD-9YLN',
      ],
    });
  }
  if (p === '/auth/session') {
    if (body.code === '000000')
      return json({ error: 'Wrong code', code: 'ADMIN_CODE_INVALID' }, 400);
    if (body.code === '111111')
      return json(
        { error: 'Too many wrong codes. Wait 15 minutes.', code: 'ADMIN_CODE_LOCKED' },
        429
      );
    return json({ ok: true });
  }
  if (p === '/auth/step-up') {
    if (body.code === '000000')
      return json({ error: 'Wrong code', code: 'ADMIN_CODE_INVALID' }, 400);
    stepUpOk = true;
    return json({ ok: true });
  }
  if (p === '/auth/trusted') return json(trustedState);
  if (p === '/auth/trusted/forget') {
    trustedState.count = 0;
    return json({ ok: true, devices: 2 });
  }
  if (p === '/auth/logout') return json({ ok: true });

  if (scenario === 'admin-loading') return new Promise<Response>(() => undefined);
  if (scenario === 'admin-error') return json({ error: 'Internal server error' }, 500);

  // Actions (POST / PUT / DELETE): step-up first when the scenario asks.
  if (method !== 'GET') {
    if (scenario === 'admin-stepup' && !stepUpOk)
      return json({ error: 'Confirm with your code', code: 'ADMIN_STEP_UP' }, 403);
    if (scenario === 'admin-support')
      return json({ error: 'Your role cannot do this', code: 'ADMIN_ROLE' }, 403);
    if (/\/users\/u100\/suspend$/.test(p))
      return json({ error: 'admin', code: 'ADMIN_SUSPEND_ADMIN' }, 409);
    if (/\/credits$/.test(p)) return json({ applied: true, balanceUsd: 17.4 });
    return json({ ok: true });
  }

  if (p === '/overview') return json(overview(scenario));
  if (p === '/live')
    return new Response(`data: ${JSON.stringify(live(scenario === 'admin-empty'))}\n\n`, {
      headers: { 'Content-Type': 'text/event-stream' },
    });
  if (p === '/analytics/insights') return json(insights(scenario));
  if (p === '/analytics/landing') return json(landing(scenario, q));
  if (p === '/analytics/app') return json(appAnalytics(scenario, q));
  if (p === '/users') return json(users(scenario, q));
  const detail = /^\/users\/([^/]+)$/.exec(p);
  if (detail) {
    if (detail[1] === 'missing') return json({ error: 'Not found' }, 404);
    return json(userDetail(scenario, decodeURIComponent(detail[1]!)));
  }
  if (p === '/money') return json(money(scenario, q));
  if (p === '/computers') return json(computers(scenario));
  if (p === '/apps') return json(apps(scenario));
  if (p === '/health') return json(health(scenario));
  if (p === '/audit') return json(audit(scenario, q));
  if (p === '/audit/export.csv')
    return new Response('when,who,what\n', { headers: { 'Content-Type': 'text/csv' } });
  if (p === '/team') return json(team(scenario));
  if (p.startsWith('/metrics/')) return json(metrics(`/admin${p}`, scenario));
  return json({ error: 'Not found' }, 404);
}
