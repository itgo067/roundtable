import type { ToolCallRecord } from '../types/chat';
import { readCreateFileResult } from './deliverables';

/**
 * What a result card becomes when it is taken to another mesa («Mover a…»
 * or dropped on a tab, MesasAbiertas). A file travels as a reference
 * («nombre» [archivo <id>]): the destination composer shows only its name and
 * the agent reads the file directly (the same flow as «Archivos entre
 * mesas»). Any other card travels as its text: the note, the research query
 * and its sources, the analysis output, the reminder, a model's answer; the
 * destination composer starts with it, under the line «Trajiste <label>
 * desde «<mesa>»». The plan, work lines, approvals and connector calls stay:
 * they belong to the run that made them.
 */
export interface CardCarry {
  label: string;
  draft: string;
}

const MAX = 4000;
const clip = (s: string) => (s.length > MAX ? `${s.slice(0, MAX)}…` : s);
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

type T = (key: string, opts?: Record<string, unknown>) => string;

/** The carry of a tool's result card (its latest call), or null when it has none. */
export function carryOfCalls(
  name: string,
  calls: readonly ToolCallRecord[],
  t: T
): CardCarry | null {
  const done = [...calls].reverse().find((c) => c.result !== undefined);
  if (!done) return null;
  const args = (done.args ?? {}) as Record<string, unknown>;
  const res = (done.result ?? {}) as Record<string, unknown>;
  if (res.error) return null;
  switch (name) {
    case 'create_file': {
      const file = readCreateFileResult(done.result);
      return file
        ? { label: file.filename, draft: `«${file.filename}» [archivo ${file.id}] ` }
        : null;
    }
    case 'create_note': {
      const content = String(
        (res.note as { content?: string } | undefined)?.content ?? args.content ?? ''
      );
      if (!content.trim()) return null;
      const first = content.split('\n')[0]!.slice(0, 60);
      return {
        label: t('app.move.what.note', { title: first }),
        draft: `${cap(t('app.move.what.note', { title: first }))}:\n${clip(content)}\n\n`,
      };
    }
    case 'web_search': {
      const query = String(args.query ?? '');
      const results =
        (res.results as Array<{ title?: string; url?: string }> | undefined)?.filter(
          (r) => r.url
        ) ?? [];
      if (!query && results.length === 0) return null;
      const lines = results.slice(0, 8).map((r) => `- ${r.title ?? r.url}: ${r.url}`);
      const label = t('app.move.what.research', { title: query || results[0]!.title });
      return { label, draft: `${cap(label)}:\n${lines.join('\n')}\n\n` };
    }
    case 'run_python': {
      const out = String(res.stdout ?? res.result ?? '').trim();
      if (!out) return null;
      const label = t('app.move.what.analysis');
      return { label, draft: `${cap(label)}:\n${clip(out)}\n\n` };
    }
    case 'create_reminder': {
      const r = res.reminder as { text?: string; remindAt?: string } | undefined;
      const text = r?.text ?? String(args.text ?? '');
      if (!text) return null;
      const label = t('app.move.what.reminder', { title: text });
      return { label, draft: `${cap(label)}${r?.remindAt ? ` (${r.remindAt})` : ''}\n\n` };
    }
    default: {
      const text = ['content', 'text', 'summary', 'title']
        .map((k) => res[k] ?? args[k])
        .find((v): v is string => typeof v === 'string' && v.trim().length > 0);
      if (!text) return null;
      const label = t('app.move.what.result', { title: text.split('\n')[0]!.slice(0, 60) });
      return { label, draft: `${cap(label)}:\n${clip(text)}\n\n` };
    }
  }
}

/** A model's answer or proposal (Mezcla / Consejo cards). */
export function carryOfAnswer(model: string, text: string | undefined, t: T): CardCarry | null {
  if (!text?.trim()) return null;
  const label = t('app.move.what.answer', { model });
  return { label, draft: `${cap(label)}:\n${clip(text.trim())}\n\n` };
}
