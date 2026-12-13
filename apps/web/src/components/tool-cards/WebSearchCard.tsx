import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { errorOf } from '../../lib/human-error';
import { FailureCard } from './Failure';
import type { ToolCallRecord } from '../../types/chat';
import type { ToolCardProps } from './types';
import { ResultCard } from './ResultCard';

/* ── Web search sources ── the consulted sites, surfaced from tool results. */

/** A deduped web source pulled from the assistant's web_search tool results. */
interface WebSource {
  title: string;
  url: string;
  host: string;
  snippet: string;
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

/** Extracts unique web sources from the assistant's tool calls. The tool
 *  result shape is the backend's `WebSearchResponse` ({ results: [...] }); we
 *  read it defensively because errored searches carry no `results`. */
export function collectWebSources(toolCalls: ToolCallRecord[]): WebSource[] {
  const seen = new Set<string>();
  const out: WebSource[] = [];
  for (const tc of toolCalls) {
    const res = tc.result as
      | { results?: Array<{ title?: string; url?: string; snippet?: string }> }
      | undefined;
    if (!res?.results) continue;
    for (const item of res.results) {
      if (!item.url || seen.has(item.url)) continue;
      seen.add(item.url);
      out.push({
        title: item.title || item.url,
        url: item.url,
        host: hostOf(item.url),
        snippet: (item.snippet ?? '').replace(/\s+/g, ' ').trim(),
      });
    }
  }
  return out;
}

const VISIBLE_SOURCES = 3;

/**
 * The research card: «Investigación» tag, what was researched as the title
 * and numbered source chips (3 visible, «ver N más»). Never raw scraped
 * snippets, URLs or captions: the agent's own summary is the prose of the turn.
 */
export function WebSearchCard({ calls: toolCalls }: ToolCardProps) {
  const { t } = useTranslation();
  const [all, setAll] = useState(false);
  const sources = collectWebSources(toolCalls);
  const count = toolCalls.length;
  const queries = toolCalls
    .map((c) => (c.args as { query?: unknown } | undefined)?.query)
    .filter((q): q is string => typeof q === 'string' && q.trim().length > 0);
  const first = queries[0];
  const title = first
    ? first.charAt(0).toUpperCase() + first.slice(1)
    : t(count === 1 ? 'chat.message.webSearch.one' : 'chat.message.webSearch.other', { count });
  const running = toolCalls.some((c) => c.result === undefined);
  const failed = !running && toolCalls.every((c) => errorOf(c.result));
  const sourcesLabel = t('chat.message.webSearch.sources', { count: sources.length });
  const shown = all ? sources : sources.slice(0, VISIBLE_SOURCES);

  if (failed) {
    return (
      <FailureCard
        icon="search"
        tag={t('app.card.research')}
        title={first}
        error={errorOf(toolCalls[toolCalls.length - 1]!.result)}
        attempts={toolCalls.length}
      />
    );
  }

  return (
    <ResultCard
      kind="research"
      icon="search"
      tag={t('app.card.research')}
      running={running}
      label={`${t('app.card.research')}: ${title}`}
    >
      <p className="res__title">{title}</p>
      {sources.length > 0 ? (
        <div className="sources">
          <span className="meta">{sourcesLabel}</span>
          <ol className="sources__list" aria-label={sourcesLabel}>
            {shown.map((s, i) => (
              <li key={s.url} style={{ ['--i' as string]: i }}>
                <a
                  href={s.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="chip chip--link"
                  title={s.title}
                  aria-label={`${i + 1}. ${s.title} (${s.host})`}
                >
                  <span className="src-n tnum" aria-hidden>
                    {i + 1}
                  </span>
                  <span className="truncate">{s.host}</span>
                </a>
              </li>
            ))}
          </ol>
          {sources.length > VISIBLE_SOURCES && (
            <button
              type="button"
              className="link-btn"
              aria-expanded={all}
              onClick={() => setAll((v) => !v)}
            >
              {all
                ? t('app.card.fewerSources')
                : t('app.card.moreSources', { count: sources.length - VISIBLE_SOURCES })}
            </button>
          )}
        </div>
      ) : running ? (
        <p className="meta">{t('app.card.searching')}</p>
      ) : (
        <p className="meta">{t('app.card.noSources')}</p>
      )}
    </ResultCard>
  );
}
