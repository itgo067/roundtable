import { tool } from 'ai';
import { z } from 'zod';
import { webSearch, type WebSearchResponse } from '../lib/web-search';
import type { ToolModule } from './types';

/**
 * `web_search`: queries the configured SearXNG instance. Always offered; the
 * model decides on its own when to call it (there is no UI toggle).
 */
export const webSearchModule: ToolModule = {
  id: 'web_search',
  toolNames: ['web_search'],
  guidance: {
    capability: '- `web_search`: para información actual, reciente o que no conozcas con certeza.',
    rules: [
      '- Busca con pocas consultas bien hechas: como máximo 3 `web_search` por turno. Si una búsqueda devuelve error o nada, no repitas con variantes: sigue con lo que sabes y dilo en una frase.',
    ],
  },
  create(ctx) {
    return {
      web_search: tool({
        // Description kept deliberately short and purely descriptive. Earlier
        // versions used "Use this whenever the user asks about ..." which
        // conditioned the model to think explicitly about WHEN to search, and
        // it would then announce that decision in its reply ("sin necesidad de
        // búsqueda, ya que..."). Just describing what the tool does lets the
        // model decide silently. (Tuned 2026-06-11 — see
        // openspec/changes/2026-06-11-chat-prompt-tune/.)
        description:
          'Search the public web. Returns up to 8 results with a title, URL, and snippet for each.',
        inputSchema: z.object({
          query: z
            .string()
            .min(1, 'Query must not be empty')
            .max(200, 'Query is too long')
            .describe('The search query in natural language'),
        }),
        execute: async ({ query }): Promise<WebSearchResponse> => {
          const start = Date.now();
          try {
            const response = await webSearch(query);
            ctx.logger.info(
              {
                tool: 'web_search',
                query,
                took_ms: Date.now() - start,
                count: response.results.length,
                error: response.error,
              },
              'web_search: tool execution complete'
            );
            if (ctx.services.onWebSearch) {
              try {
                ctx.services.onWebSearch(query, response);
              } catch (cbErr) {
                ctx.logger.warn(
                  { tool: 'web_search', query, err: String(cbErr) },
                  'web_search: onWebSearch callback failed'
                );
              }
            }
            return response;
          } catch (err) {
            // The webSearch client already soft-fails; this is a last guard so
            // the model gets a clean "I couldn't search" answer.
            ctx.logger.error(
              { tool: 'web_search', query, err: String(err) },
              'web_search: tool execute threw'
            );
            return {
              query,
              results: [],
              took_ms: Date.now() - start,
              error: 'Search temporarily unavailable',
            };
          }
        },
      }),
    };
  },
};
