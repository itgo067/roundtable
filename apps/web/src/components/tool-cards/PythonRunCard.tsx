import { useTranslation } from 'react-i18next';
import type { ToolCallRecord } from '../../types/chat';
import type { ToolCardProps } from './types';
import { FailureCard } from './Failure';
import { ResultCard } from './ResultCard';
import { Icon } from '../ui/Icon';
import { Capped } from '../ui/Capped';
import { useCallPurpose } from '../../lib/call-purpose';

/* ── Python sandbox runs ── surfaced from the assistant's run_python tool. */

interface PythonRun {
  code: string;
  stdout?: string;
  result?: string;
  error?: string;
  truncated?: boolean;
  timedOut?: boolean;
  pending: boolean;
}

/** Reads the run_python tool calls into a render-friendly shape. `args.code` is
 *  what the model ran; `result` is the sandbox's `{ stdout, result?, error? }`. */
function collectPythonRuns(toolCalls: ToolCallRecord[]): PythonRun[] {
  return toolCalls.map((tc) => {
    const args = tc.args as { code?: string } | undefined;
    const res = tc.result as
      | {
          stdout?: string;
          result?: string;
          error?: string;
          truncated?: boolean;
          timedOut?: boolean;
        }
      | undefined;
    return {
      code: args?.code ?? '',
      stdout: res?.stdout,
      result: res?.result,
      error: res?.error,
      truncated: res?.truncated,
      timedOut: res?.timedOut,
      pending: tc.result === undefined,
    };
  });
}

/** Height of plain (non-tabular) output before «Ver más»: about six lines. */
export const PLAIN_OUTPUT_MAX = 120;

/** Splits sandbox output into a table when it is clearly tabular. */
export function asTable(out: string): { head: string[]; rows: string[][] } | null {
  const lines = out
    .split('\n')
    .map((l) => l.trimEnd())
    .filter((l) => l.trim());
  if (lines.length < 2 || lines.length > 40) return null;
  const sep = lines.every((l) => l.includes('\t'))
    ? /\t/
    : lines.every((l) => l.includes(','))
      ? /,/
      : /\s{2,}/;
  const cells = lines.map((l) =>
    l
      .trim()
      .split(sep)
      .map((c) => c.trim())
  );
  const width = cells[0]!.length;
  if (width < 2 || width > 8 || !cells.every((r) => r.length === width)) return null;
  // A header row has no numbers; otherwise every row is data.
  const hasHead = !cells[0]!.some((c) => /\d/.test(c));
  return hasHead ? { head: cells[0]!, rows: cells.slice(1) } : { head: [], rows: cells };
}

const IMAGE_EXT = /\.(png|jpe?g|gif|webp|svg|bmp|tiff?|heic|avif)$/i;
const URL_RE = /^https?:\/\/\S+$/i;
const FILE_RE = /^[^\s<>|*?"]*[\w)\]-]\.[a-z0-9]{1,5}$/i;
const PATH_RE = /^(?:\.{0,2}\/|~\/)\S+$/;

/**
 * Output that is only a list of file names, paths or URLs is technical noise
 * for most people: it reads as one human line instead («Revisó 6 imágenes»,
 * «Encontró 3 enlaces»), the raw output one tap away. Python list literals
 * (`['a.png', 'b.png']`) and bullets count too. Null when the output says
 * anything else. Exported for tests.
 */
export function listOutputSummary(
  output: string
): { kind: 'images' | 'files' | 'links'; count: number } | null {
  const tokens = output
    .split('\n')
    .flatMap((line) => {
      const l = line.trim();
      return /^\[.*\]$/.test(l) ? l.slice(1, -1).split(',') : [l];
    })
    .map((x) =>
      x
        .trim()
        .replace(/^(?:[-*•]|\d+[.)])\s+/, '')
        .replace(/^['"]|['"]$/g, '')
        .trim()
    )
    .filter(Boolean);
  if (tokens.length < 2) return null;
  if (tokens.every((x) => URL_RE.test(x))) return { kind: 'links', count: tokens.length };
  if (!tokens.every((x) => URL_RE.test(x) || FILE_RE.test(x) || PATH_RE.test(x))) return null;
  return tokens.every((x) => IMAGE_EXT.test(x))
    ? { kind: 'images', count: tokens.length }
    : { kind: 'files', count: tokens.length };
}

/**
 * Output that is ONE bare value («2483», «12.5 %», «-3,40 USD»): a number
 * alone says nothing, so the card titles it with what it computed. Null when
 * the output is anything else. Exported for tests.
 */
export function bareValue(output: string): string | null {
  const v = output.trim();
  if (!v || v.includes('\n') || v.length > 32) return null;
  return /^[-+−]?[$€£]?\s?\d[\d.,'_\s]*(?:\s?%|\s?[A-Za-z€$£]{1,4})?$/.test(v) ? v : null;
}

/**
 * What a script computes, in its own words: its first comment line (or the
 * first line of its docstring) when it reads as a phrase. Null otherwise.
 * Exported for tests.
 */
export function codePurpose(code: string): string | null {
  for (const raw of code.split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    if (/^#!|^#.*coding[:=]/.test(line)) continue;
    const m = /^#+\s*(.+)$/.exec(line) ?? /^(?:"""|''')\s*([^"']+?)\s*(?:"""|''')?$/.exec(line);
    if (!m) return null;
    const text = m[1]!.trim().replace(/[.:]+$/, '');
    if (text.split(/\s+/).length < 2 || !/\p{L}{3}/u.test(text)) return null;
    return text.charAt(0).toUpperCase() + text.slice(1);
  }
  return null;
}

/**
 * The landing's Python card, result first: the output as a table when it is
 * tabular (plain output otherwise), «Calculado con código en el entorno aislado», and the
 * code that ran behind «Ver código». A failed run says why (humanized) with
 * «Reintentar».
 */
export function PythonRunCard({ calls: toolCalls }: ToolCardProps) {
  const { t } = useTranslation();
  const purposeOf = useCallPurpose();
  const runs = collectPythonRuns(toolCalls);
  const last = runs[runs.length - 1];
  if (!last) return null;
  const failed = runs.filter((r) => !r.pending && r.error);
  if (!last.pending && last.error) {
    return (
      <FailureCard
        icon="code"
        tag={t('app.card.python')}
        error={last.error}
        attempts={failed.length}
      />
    );
  }
  const output = (last.stdout ?? '').trim() || (last.result ?? '').trim();
  const table = output ? asTable(output) : null;
  const summary = output && !table ? listOutputSummary(output) : null;
  // A bare number: titled with what it computed (the plan step it served, or
  // the script's own comment), else «Resultado».
  const value = output && !table && !summary ? bareValue(output) : null;
  const purpose = value
    ? (purposeOf(toolCalls[toolCalls.length - 1]!) ?? codePurpose(last.code))
    : null;
  const label = t(
    runs.length === 1 ? 'chat.message.pythonRun.one' : 'chat.message.pythonRun.other',
    {
      count: runs.length,
    }
  );
  return (
    <ResultCard
      kind="python"
      icon="code"
      tag={t('app.card.python')}
      running={last.pending}
      label={label}
    >
      {last.pending ? (
        <p className="meta">{t('chat.message.toolCard.pending')}</p>
      ) : value ? (
        <>
          <p className="res__title">{purpose ?? t('app.pyout.result')}</p>
          <p className="py-value tnum">{value}</p>
        </>
      ) : summary ? (
        // A bare list of files / URLs: one human line, the raw list behind
        // «Ver salida» (the same collapsed treatment as «Ver código»).
        <>
          <p className="res__title">{t(`app.pyout.${summary.kind}`, { count: summary.count })}</p>
          <details className="res__detail res__code">
            <summary>{t('app.pyout.show')}</summary>
            <pre className="py-out" aria-label={t('chat.message.pythonOutput')}>
              {output}
            </pre>
          </details>
        </>
      ) : (
        // The result is what matters; raw output stays short (a few lines,
        // «Ver más» for the rest) and never widens the card.
        <Capped max={table ? 288 : PLAIN_OUTPUT_MAX}>
          {table ? (
            <div className="tbl-wrap">
              <table className="tbl tnum">
                {table.head.length > 0 && (
                  <thead>
                    <tr>
                      {table.head.map((h, i) => (
                        <th key={i}>{h}</th>
                      ))}
                    </tr>
                  </thead>
                )}
                <tbody>
                  {table.rows.map((r, i) => (
                    <tr key={i} style={{ ['--i' as string]: i }}>
                      {r.map((c, j) => (
                        <td
                          key={j}
                          data-sign={
                            /^[−-]\d/.test(c) ? 'down' : /^\+\d/.test(c) ? 'up' : undefined
                          }
                        >
                          {c}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <pre className="py-out" aria-label={t('chat.message.pythonOutput')}>
              {output || t('chat.message.pythonEmpty')}
            </pre>
          )}
        </Capped>
      )}
      {/* The code is detail: one tap away, never in the way of the result. */}
      <details className="res__detail res__code">
        <summary>{t('app.card.showCode')}</summary>
        <pre className="code" aria-label={t('chat.message.pythonCode')}>
          <code>{last.code}</code>
        </pre>
      </details>
      {!last.pending && (
        <p className="meta py-ran">
          <Icon name="check" size={14} />
          {t('app.card.pythonRan')}
          {last.timedOut && ` · ${t('chat.message.pythonTimeout')}`}
          {last.truncated && ` · ${t('chat.message.pythonTruncated')}`}
        </p>
      )}
    </ResultCard>
  );
}
