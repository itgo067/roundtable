import type { Inline } from './markdown';
import type { ReferenceSpec } from './spec';

/**
 * APA 7 references and in-text citations, in Spanish or English.
 *
 * Authors are given as "Apellido, Nombre" for people (initials are derived)
 * or as a full name for organizations (no comma). The list is sorted by first
 * author then year; same author + year gets a / b suffixes (2020a, 2020b).
 * Output is styled runs so every renderer (HTML, DOCX, pdfkit) shows the
 * italics APA requires.
 */

export type Lang = 'es' | 'en';

export interface FormattedReference {
  id: string;
  runs: Inline[];
  /** In-text label without parentheses, e.g. "García y Pérez, 2020a". */
  inText: { authors: string; year: string };
}

const WORDS: Record<
  Lang,
  { and: string; nd: string; etAl: string; ed: string; in: string; retrieved: string }
> = {
  es: { and: 'y', nd: 's. f.', etAl: 'et al.', ed: 'ed.', in: 'En', retrieved: 'Recuperado de' },
  en: { and: '&', nd: 'n.d.', etAl: 'et al.', ed: 'ed.', in: 'In', retrieved: 'Retrieved from' },
};

interface Person {
  family: string;
  initials: string;
  group: boolean;
}

function parseAuthor(raw: string): Person {
  const text = raw.trim().replace(/\s+/g, ' ');
  const comma = text.indexOf(',');
  if (comma === -1) return { family: text, initials: '', group: true };
  const family = text.slice(0, comma).trim();
  const given = text.slice(comma + 1).trim();
  const initials = given
    .split(/[\s]+/)
    .filter(Boolean)
    .map((part) =>
      part
        .split('-')
        .map((p) => {
          const letter = p.replace(/[^\p{L}]/gu, '').charAt(0);
          return letter ? `${letter.toUpperCase()}.` : '';
        })
        .filter(Boolean)
        .join('-')
    )
    .filter(Boolean)
    .join(' ');
  return { family, initials, group: false };
}

function personRef(p: Person): string {
  return p.group || !p.initials ? p.family : `${p.family}, ${p.initials}`;
}

function authorList(people: Person[], lang: Lang): string {
  const names = people.map(personRef);
  const amp = lang === 'es' ? 'y' : '&';
  if (names.length === 0) return '';
  if (names.length === 1) return names[0]!;
  if (names.length === 2) return `${names[0]}, ${amp} ${names[1]}`;
  if (names.length <= 20)
    return `${names.slice(0, -1).join(', ')}, ${amp} ${names[names.length - 1]}`;
  return `${names.slice(0, 19).join(', ')}, . . . ${names[names.length - 1]}`;
}

function inTextAuthors(people: Person[], lang: Lang): string {
  const w = WORDS[lang];
  if (people.length === 0) return '';
  if (people.length === 1) return people[0]!.family;
  if (people.length === 2) return `${people[0]!.family} ${w.and} ${people[1]!.family}`;
  return `${people[0]!.family} ${w.etAl}`;
}

function endWithPeriod(text: string): string {
  return /[.?!]$/.test(text.trim()) ? text.trim() : `${text.trim()}.`;
}

function doiUrl(doi: string): string {
  const clean = doi
    .trim()
    .replace(/^https?:\/\/(dx\.)?doi\.org\//i, '')
    .replace(/^doi:\s*/i, '');
  return `https://doi.org/${clean}`;
}

function safeLink(url: string | undefined): string | undefined {
  return url && /^https?:\/\//i.test(url.trim()) ? url.trim() : undefined;
}

/** Formats and sorts the reference list; ids map to their in-text label. */
export function formatReferences(refs: ReferenceSpec[], lang: Lang): FormattedReference[] {
  const w = WORDS[lang];
  const items = refs.map((ref) => {
    const people = (ref.authors ?? []).map(parseAuthor);
    const year =
      ref.year === undefined || String(ref.year).trim() === '' ? '' : String(ref.year).trim();
    return {
      ref,
      people,
      year,
      sortKey: `${people[0]?.family ?? ref.title}`.toLocaleLowerCase(lang),
    };
  });
  items.sort(
    (a, b) =>
      a.sortKey.localeCompare(b.sortKey, lang, { sensitivity: 'base' }) ||
      a.year.localeCompare(b.year) ||
      a.ref.title.localeCompare(b.ref.title, lang)
  );
  // a / b suffixes for the same in-text author string and year.
  const groups = new Map<string, number[]>();
  items.forEach((it, i) => {
    const key = `${inTextAuthors(it.people, lang) || it.ref.title}|${it.year}`;
    groups.set(key, [...(groups.get(key) ?? []), i]);
  });
  const suffix = new Map<number, string>();
  for (const idx of groups.values()) {
    if (idx.length > 1) idx.forEach((i, n) => suffix.set(i, String.fromCharCode(97 + (n % 26))));
  }

  return items.map((it, i) => {
    const { ref, people } = it;
    const yearText = `${it.year || w.nd}${suffix.get(i) ?? ''}`;
    const runs: Inline[] = [];
    const type =
      ref.type ??
      (ref.container && ref.volume ? 'article' : ref.url && !ref.publisher ? 'web' : 'book');
    const authors = authorList(people, lang);
    const title = ref.title.trim();
    if (authors) runs.push({ text: `${endWithPeriod(authors)} (${yearText}). ` });
    else runs.push({ text: '' });
    const titleItalic = type === 'book' || type === 'report' || type === 'web';
    const edition = ref.edition ? ` (${ref.edition} ${w.ed})` : '';
    if (authors) {
      runs.push(titleItalic ? { text: title, italic: true } : { text: title });
      runs.push({ text: `${edition}. `.replace(/^\.\s/, '. ').replace(/\.\.\s$/, '. ') });
    } else {
      // No author: the title moves to the author position.
      runs.push(titleItalic ? { text: title, italic: true } : { text: title });
      runs.push({ text: `${edition} (${yearText}). ` });
    }
    if (type === 'article' && ref.container) {
      runs.push({ text: ref.container, italic: true });
      if (ref.volume) {
        runs.push({ text: ', ' });
        runs.push({ text: ref.volume, italic: true });
      }
      if (ref.issue) runs.push({ text: `(${ref.issue})` });
      if (ref.pages) runs.push({ text: `, ${ref.pages}` });
      runs.push({ text: '. ' });
    } else if (type === 'chapter' && ref.container) {
      runs.push({ text: `${w.in} ` });
      runs.push({ text: ref.container, italic: true });
      runs.push({ text: ref.pages ? ` (pp. ${ref.pages}). ` : '. ' });
      if (ref.publisher) runs.push({ text: `${endWithPeriod(ref.publisher)} ` });
    } else {
      if (ref.container && type === 'web') runs.push({ text: `${endWithPeriod(ref.container)} ` });
      if (ref.publisher) runs.push({ text: `${endWithPeriod(ref.publisher)} ` });
    }
    const link = ref.doi ? doiUrl(ref.doi) : safeLink(ref.url);
    if (link) runs.push({ text: link, link });
    // Tidy spacing / doubled periods.
    const cleaned = runs
      .filter((r) => r.text !== '')
      .map((r) => ({ ...r, text: r.text.replace(/\s{2,}/g, ' ').replace(/\.\s*\./g, '.') }));
    const last = cleaned[cleaned.length - 1];
    if (last && !last.link) last.text = last.text.trimEnd();
    return {
      id: ref.id,
      runs: cleaned,
      inText: { authors: inTextAuthors(people, lang) || `«${title}»`, year: yearText },
    };
  });
}

/**
 * Text of one citation group, e.g. "(Tulard, 1977, p. 12; García y Pérez,
 * 2020)". Unknown ids are returned in `missing` and left out of the text.
 */
export function formatCitation(
  cites: Array<{ id: string; locator?: string }>,
  refs: Map<string, FormattedReference>
): { text: string; missing: string[] } {
  const parts: string[] = [];
  const missing: string[] = [];
  for (const c of cites) {
    const ref = refs.get(c.id);
    if (!ref) {
      missing.push(c.id);
      continue;
    }
    parts.push(`${ref.inText.authors}, ${ref.inText.year}${c.locator ? `, ${c.locator}` : ''}`);
  }
  return { text: parts.length ? `(${parts.join('; ')})` : '', missing };
}
