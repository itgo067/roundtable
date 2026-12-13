/**
 * File references in a request: «name» [archivo <id>] (or [file <id>]). The
 * agent needs the id to read the file; people never need to see it. The
 * composer shows «name» only and re-attaches the id on send; the «Tú» card
 * hides it.
 */
const REF = /«([^»]+)»\s*\[(?:archivo|file) ([0-9a-f-]{8,})\]/g;
const BARE = /\s*\[(?:archivo|file) [0-9a-f-]{8,}\]/g;

/** Splits the visible text from its file ids (name → id). */
export function extractFileRefs(text: string): { text: string; refs: Map<string, string> } {
  const refs = new Map<string, string>();
  const visible = text.replace(REF, (_m, name: string, id: string) => {
    refs.set(name, id);
    return `«${name}»`;
  });
  return { text: visible, refs };
}

/** Puts each id back after its «name», if the name is still in the text. */
export function restoreFileRefs(text: string, refs: ReadonlyMap<string, string>): string {
  let out = text;
  for (const [name, id] of refs) {
    const label = `«${name}»`;
    const at = out.indexOf(label);
    if (
      at === -1 ||
      out
        .slice(at + label.length)
        .trimStart()
        .startsWith('[')
    )
      continue;
    out = `${out.slice(0, at + label.length)} [archivo ${id}]${out.slice(at + label.length)}`;
  }
  return out;
}

/** The request as people read it: ids removed. */
export function hideFileRefs(text: string): string {
  return text.replace(BARE, '');
}
