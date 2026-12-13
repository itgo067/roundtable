import { createContext, useContext } from 'react';
import { apiGet } from './api-client';
import { browserTimezone } from './assistant-api';
import { readCreateFileResult, type DeliverableFile } from './deliverables';
import type { ChatMessage } from '../types/chat';

/**
 * A «Mesa» (EN "Table") is a conversation seen as a workspace: its messages
 * plus everything it produced (files, reminders, notes, web sources).
 * Existing conversations ARE mesas (same id, no migration). The Mesa frame
 * draws the results from the turns; this is its current server state.
 *
 * Data: `GET /conversations/:id/artifacts` (owner-scoped, current state: a
 * cancelled reminder or a deleted note shows as such) merged with what the
 * live turn just produced.
 */

export interface MesaReminder {
  id: string;
  text: string;
  dueAtLocal: string;
  status: string;
}
export interface MesaNote {
  id: string;
  content: string;
}
export interface MesaSource {
  title: string;
  url: string;
  host: string;
}
export interface MesaArtifacts {
  files: DeliverableFile[];
  reminders: MesaReminder[];
  notes: MesaNote[];
  sources: MesaSource[];
}

export const EMPTY_MESA: MesaArtifacts = { files: [], reminders: [], notes: [], sources: [] };

export function fetchMesa(conversationId: string): Promise<MesaArtifacts> {
  const tz = browserTimezone();
  const q = tz ? `?tz=${encodeURIComponent(tz)}` : '';
  return apiGet<MesaArtifacts>(
    `/conversations/${encodeURIComponent(conversationId)}/artifacts${q}`
  );
}

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

/** What the messages' tool calls produced (live turns, incognito, before a refetch). */
export function mesaFromMessages(messages: readonly ChatMessage[]): MesaArtifacts {
  const out: MesaArtifacts = { files: [], reminders: [], notes: [], sources: [] };
  const urls = new Set<string>();
  for (const m of messages) {
    for (const c of m.toolCalls ?? []) {
      const r = c.result;
      if (c.name === 'create_file') {
        const f = readCreateFileResult(r);
        if (f) out.files.push(f);
      } else if (c.name === 'create_reminder' && isObj(r) && isObj(r.reminder)) {
        const rem = r.reminder;
        if (typeof rem.id === 'string')
          out.reminders.push({
            id: rem.id,
            text: typeof rem.text === 'string' ? rem.text : '',
            dueAtLocal: typeof rem.dueAtLocal === 'string' ? rem.dueAtLocal : '',
            status: 'pending',
          });
      } else if (c.name === 'create_note' && isObj(r) && isObj(r.note)) {
        const n = r.note;
        if (typeof n.id === 'string')
          out.notes.push({ id: n.id, content: typeof n.content === 'string' ? n.content : '' });
      } else if (c.name === 'web_search' && isObj(r) && Array.isArray(r.results)) {
        for (const s of r.results) {
          if (!isObj(s) || typeof s.url !== 'string' || urls.has(s.url)) continue;
          urls.add(s.url);
          out.sources.push({
            title: typeof s.title === 'string' && s.title ? s.title : s.url,
            url: s.url,
            host: hostOf(s.url),
          });
        }
      }
    }
  }
  return out;
}

/** Server state wins for items it knows; live items it has not seen yet are appended. */
export function mergeMesa(server: MesaArtifacts, live: MesaArtifacts): MesaArtifacts {
  const add = <T>(base: T[], extra: T[], key: (x: T) => string) => {
    const known = new Set(base.map(key));
    return [...base, ...extra.filter((x) => !known.has(key(x)))];
  };
  return {
    files: add(server.files, live.files, (f) => f.id),
    reminders: add(server.reminders, live.reminders, (r) => r.id),
    notes: add(server.notes, live.notes, (n) => n.id),
    sources: add(server.sources, live.sources, (s) => s.url),
  };
}

/**
 * The Mesa's current state for cards drawn from the conversation: a reminder
 * created in an old turn and cancelled later reads «Cancelado» (id → status).
 */
export const MesaStateContext = createContext<ReadonlyMap<string, string>>(new Map());

export function useReminderStatus(id: string | undefined): string | undefined {
  const statuses = useContext(MesaStateContext);
  return id ? statuses.get(id) : undefined;
}
