/*
 * The Council's and Mixing's answers split for their frames: a short
 * synthesis (the decision in 1–3 sentences) inside the frame, and the rest of
 * the answer as its own full-width card after it. The API asks the Council
 * synthesis to OPEN with that short paragraph and sends it as `summary`
 * (`council.answer.done`); this is the same rule as the API's
 * `splitCouncilAnswer` (apps/api/src/lib/council.ts), so persisted and older
 * answers read the same way.
 */

import { unwrapWholePresentationFence } from './markdown';

/** Most sentences the short synthesis may carry. */
export const SUMMARY_SENTENCES = 3;

/** A markdown block that is not plain prose (heading, list, table, code, quote, rule). */
function isStructural(block: string): boolean {
  return /^(#{1,6}\s|[-*+]\s|\d+[.)]\s|\||```|~~~|>|---+$|\*\*\*+$)/.test(block.trim());
}

/** The sentences of a paragraph, punctuation kept. */
export function sentencesOf(text: string): string[] {
  return (
    text
      .match(/[^.!?…]+(?:[.!?…]+["»”)]*|$)/g)
      ?.map((x) => x.trim())
      .filter(Boolean) ?? []
  );
}

/** The first sentence of a text (one line of stance), without markdown marks. */
export function firstSentence(text: string): string {
  const para =
    text
      .split(/\n\s*\n/)
      .find((b) => b.trim() && !isStructural(b))
      ?.replace(/\s*\n\s*/g, ' ') ?? '';
  const plain = para.replace(/[*_`]+/g, '').trim();
  return sentencesOf(plain)[0] ?? plain;
}

export function splitAnswer(answer: string, summary?: string): { summary: string; body: string } {
  // Historical answers wrapped whole in a ```text fence read as Markdown.
  const text = unwrapWholePresentationFence(answer).trim();
  const blocks = text.split(/\n\s*\n/);
  const at = blocks.findIndex((b) => b.trim() && !isStructural(b));
  if (at < 0) return { summary: summary?.trim() ?? '', body: text };
  const para = blocks[at]!.replace(/\s*\n\s*/g, ' ').trim();
  const all = sentencesOf(para);
  const short = all.slice(0, SUMMARY_SENTENCES).join(' ');
  // A longer first paragraph stays whole in the body (nothing is lost).
  const rest = all.length > SUMMARY_SENTENCES ? blocks : blocks.filter((_, i) => i !== at);
  const body = rest.join('\n\n').trim();
  // Only headings left (a title above the summary): nothing more to read.
  const substantive = body.split(/\n\s*\n/).some((b) => b.trim() && !/^#{1,6}\s/.test(b.trim()));
  return { summary: summary?.trim() || short, body: substantive ? body : '' };
}
