import { z } from 'zod';
import { makeCheck, unknownCheck, type CheckClaim, type ImagineCheck } from './checks';

/**
 * The runtime probe and the self-test (docs/imagine.md, «En ejecución»).
 *
 * The probe is a tiny script serve.ts puts at the top of every PREVIEW page
 * (never in a published app). It only listens and measures; it never touches
 * the DOM, globals or the app's events (it is one IIFE with no globals). In
 * the user's own preview frame it reports, once, to the parent window:
 * uncaught errors and unhandled rejections, resources that failed to load
 * (including ones the CSP blocked), horizontal overflow at the current width
 * and focusable elements without an accessible name. The web relays it to
 * `POST /imagine/runs/:id/probe`; the engine waits for it at most 5 s. No
 * report means «no se pudo observar en ejecución» (an unknown), never a pass.
 *
 * The self-test is the app's own `selftest.js` (interactive kinds): active
 * only with `#selftest`, loaded by the web in a hidden second frame, it drives
 * the core flow and posts `{ type: 'r8e-selftest', steps }`. Each step becomes
 * a claim; no report is an unknown.
 *
 * Both reports come from generated code running in the user's browser: they
 * are treated as data (validated, size-limited, only ever about that user's
 * own run).
 *
 * Idea credit: storytold/craft-anything (MIT OR Apache-2.0); independent
 * re-implementation, no code copied.
 */

/** Milliseconds after `load` the probe measures and reports. */
export const PROBE_DELAY_MS = 1500;

export const PROBE_SOURCE = `(function(){try{if(window.parent===window)return;var E=[],F=[],sent=false,cut=function(s){return String(s==null?'':s).slice(0,200)};
addEventListener('error',function(e){var t=e&&e.target;if(t&&t!==window&&t.nodeType===1){F.length<10&&F.push(cut(t.src||t.href||t.tagName))}else{E.length<10&&E.push(cut((e&&e.message)||'Error'))}},true);
addEventListener('unhandledrejection',function(e){var r=e&&e.reason;E.length<10&&E.push(cut(r&&r.message?r.message:r))});
addEventListener('securitypolicyviolation',function(e){F.length<10&&F.push(cut((e.blockedURI||'')+' ('+e.violatedDirective+')'))});
var nameOf=function(el){if(el.getAttribute('aria-label')||el.getAttribute('aria-labelledby')||el.getAttribute('title'))return true;if(el.labels&&el.labels.length)return true;if((el.textContent||'').trim())return true;if(el.getAttribute('alt')||el.getAttribute('placeholder'))return true;if(el.tagName==='INPUT'&&/^(submit|button|reset)$/i.test(el.type)&&el.value)return true;var img=el.querySelector&&el.querySelector('img[alt]:not([alt=""]),svg[aria-label],[aria-label]');return !!img};
var desc=function(el){var s=el.tagName.toLowerCase();if(el.id)s+='#'+el.id;else if(typeof el.className==='string'&&el.className.trim())s+='.'+el.className.trim().split(/\\s+/)[0];return s.slice(0,60)};
var report=function(){if(sent)return;sent=true;var d=document.documentElement,u=[];try{var list=document.querySelectorAll('a[href],button,input:not([type=hidden]),select,textarea,[tabindex]:not([tabindex="-1"]),[role=button]');for(var i=0;i<list.length&&u.length<10;i++){var el=list[i];if(el.closest&&el.closest('[hidden],[aria-hidden="true"]'))continue;if(!nameOf(el))u.push(desc(el))}}catch(_){}
try{parent.postMessage({type:'r8e-probe',v:1,errors:E,failed:F,overflow:d.scrollWidth>d.clientWidth+1,width:d.clientWidth,unnamed:u},'*')}catch(_){}};
addEventListener('load',function(){setTimeout(report,${PROBE_DELAY_MS})})}catch(_){}})();`;

/** The preview HTML with the probe as the first thing in <head>. */
export function injectProbe(html: string): string {
  const tag = `<script>${PROBE_SOURCE}</script>`;
  const head = /<head\b[^>]*>/i.exec(html);
  if (head)
    return (
      html.slice(0, head.index + head[0].length) + tag + html.slice(head.index + head[0].length)
    );
  const doc = /<html\b[^>]*>/i.exec(html);
  if (doc)
    return html.slice(0, doc.index + doc[0].length) + tag + html.slice(doc.index + doc[0].length);
  const doctype = /^\s*<!doctype[^>]*>/i.exec(html);
  return doctype ? doctype[0] + tag + html.slice(doctype[0].length) : tag + html;
}

const Str = z.string().max(300);

export const ProbeReportSchema = z.object({
  type: z.literal('r8e-probe'),
  v: z.literal(1).optional(),
  errors: z.array(Str).max(10),
  failed: z.array(Str).max(10),
  overflow: z.boolean(),
  width: z.number().int().min(0).max(10_000),
  unnamed: z.array(Str).max(10),
});
export type ProbeReport = z.infer<typeof ProbeReportSchema>;

export const SelftestReportSchema = z.object({
  type: z.literal('r8e-selftest'),
  steps: z
    .array(
      z.object({
        name: z.string().min(1).max(120),
        passed: z.boolean(),
        detail: z.string().max(300).optional().default(''),
      })
    )
    .min(1)
    .max(12),
});
export type SelftestReport = z.infer<typeof SelftestReportSchema>;

const T = {
  es: {
    unobserved: 'No se pudo observar en ejecución',
    noSelftest: 'No se pudo verificar la autoprueba: no envió resultados a tiempo',
    errors: 'Corre sin errores de JavaScript',
    failed: 'Todos los recursos cargan',
    overflow: (w: number) => `No se desborda a lo ancho (${w}px)`,
    unnamed: 'Cada control tiene un nombre accesible',
    overflowDetail: 'La página es más ancha que la ventana: algo se sale por la derecha.',
    unnamedDetail: 'Sin nombre: ',
  },
  en: {
    unobserved: 'Could not be observed while running',
    noSelftest: 'Could not verify the self-test: it sent no results in time',
    errors: 'Runs without JavaScript errors',
    failed: 'Every resource loads',
    overflow: (w: number) => `No horizontal overflow (${w}px)`,
    unnamed: 'Every control has an accessible name',
    overflowDetail: 'The page is wider than the window: something sticks out to the right.',
    unnamedDetail: 'Unnamed: ',
  },
} as const;

/** The probe's report → the `runtime` check (null → an unknown). */
export function runtimeCheck(report: ProbeReport | null, locale: 'es' | 'en' = 'es'): ImagineCheck {
  const L = T[locale];
  if (!report) return unknownCheck('runtime', L.unobserved);
  const claims: CheckClaim[] = [
    {
      id: 'no-errors',
      title: L.errors,
      passed: report.errors.length === 0,
      detail: report.errors.slice(0, 3).join(' · '),
      must: true,
    },
    {
      id: 'resources',
      title: L.failed,
      passed: report.failed.length === 0,
      detail: report.failed.slice(0, 3).join(' · '),
      must: true,
    },
    {
      id: 'no-overflow',
      title: L.overflow(report.width),
      passed: !report.overflow,
      detail: report.overflow ? L.overflowDetail : '',
    },
    {
      id: 'names',
      title: L.unnamed,
      passed: report.unnamed.length === 0,
      detail:
        report.unnamed.length > 0 ? L.unnamedDetail + report.unnamed.slice(0, 4).join(', ') : '',
    },
  ];
  return makeCheck('runtime', claims);
}

/** The self-test's report → the `selftest` check (null → an unknown). */
export function selftestCheck(
  report: SelftestReport | null,
  locale: 'es' | 'en' = 'es'
): ImagineCheck {
  if (!report) return unknownCheck('selftest', T[locale].noSelftest);
  return makeCheck(
    'selftest',
    report.steps.map((s, i) => ({
      id: `step-${i + 1}`,
      title: s.name.trim(),
      passed: s.passed,
      detail: (s.detail ?? '').trim(),
    }))
  );
}
