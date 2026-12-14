import { randomUUID } from 'node:crypto';
import { zipSync, strToU8 } from 'fflate';
import { blocksToHtml, escapeHtml, notesHtml, themeCss, type HtmlFile } from './html';
import type { PBlock, PreparedDocument } from './prepare';

/**
 * EPUB 3 from a prepared document: one XHTML chapter per level-1 heading,
 * a navigation document, the theme stylesheet (without embedded fonts: e-book
 * readers apply their own) and the figures as package resources. Equations are
 * MathML. Written with `fflate` (MIT); `mimetype` is stored first and
 * uncompressed as the spec requires.
 */

const MEDIA: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
};

function xhtml(html: string): string {
  // Void elements must be self-closed in XHTML.
  return html.replace(/<(img|hr|br|meta|col)\b([^>]*?)\s*\/?>/g, '<$1$2/>');
}

function page(title: string, lang: string, body: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="${lang}" lang="${lang}">
<head><meta charset="utf-8"/><title>${escapeHtml(title)}</title><link rel="stylesheet" type="text/css" href="style.css"/></head>
<body>${xhtml(body)}</body>
</html>`;
}

export function renderEpub(doc: PreparedDocument): Buffer {
  const title = doc.meta.title ?? doc.labels.contents;
  const files = new Map<string, HtmlFile>();
  // Split into chapters at level-1 headings.
  const chapters: Array<{ title: string; blocks: PBlock[] }> = [];
  for (const b of doc.blocks) {
    if (b.type === 'heading' && b.level === 1) chapters.push({ title: b.text, blocks: [b] });
    else {
      if (chapters.length === 0) chapters.push({ title, blocks: [] });
      chapters[chapters.length - 1]!.blocks.push(b);
    }
  }
  const cover = `<section class="epub-cover"><h1>${escapeHtml(title)}</h1>${doc.meta.subtitle ? `<p class="subtitle">${escapeHtml(doc.meta.subtitle)}</p>` : ''}${[
    doc.meta.author,
    doc.meta.institution,
    doc.meta.date,
  ]
    .filter(Boolean)
    .map((l) => `<p class="meta">${escapeHtml(l!)}</p>`)
    .join('')}</section>`;
  const entries: Record<string, Uint8Array> = {};
  const chapterFiles = chapters.map((ch, i) => {
    const name = `chapter-${i + 1}.xhtml`;
    const notes = i === chapters.length - 1 ? notesHtml(doc) : '';
    entries[`OEBPS/${name}`] = strToU8(
      page(ch.title, doc.lang, blocksToHtml(doc, ch.blocks, files) + notes)
    );
    return { name, title: ch.title };
  });
  entries['OEBPS/cover.xhtml'] = strToU8(page(title, doc.lang, cover));
  const css = `${themeCss(doc.theme).replace(/@page[^}]*}/g, '')}
body { margin: 0 4%; } .epub-cover { text-align: center; margin-top: 30%; } .epub-cover h1 { font-size: 2em; } .epub-cover .subtitle { font-style: italic; } .epub-cover .meta { margin: 0.2em 0; }`;
  entries['OEBPS/style.css'] = strToU8(css);
  for (const f of files.values()) entries[`OEBPS/${f.name}`] = new Uint8Array(f.data);
  const nav = `<nav epub:type="toc" id="toc"><h1>${escapeHtml(doc.labels.contents)}</h1><ol>${chapterFiles
    .map((c) => `<li><a href="${c.name}">${escapeHtml(c.title)}</a></li>`)
    .join('')}</ol></nav>`;
  entries['OEBPS/nav.xhtml'] = strToU8(page(doc.labels.contents, doc.lang, nav));
  const id = `urn:uuid:${randomUUID()}`;
  const modified = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
  const manifest = [
    '<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>',
    '<item id="cover" href="cover.xhtml" media-type="application/xhtml+xml"/>',
    '<item id="css" href="style.css" media-type="text/css"/>',
    ...chapterFiles.map(
      (c, i) =>
        `<item id="c${i + 1}" href="${c.name}" media-type="application/xhtml+xml"${/<math/.test(new TextDecoder().decode(entries[`OEBPS/${c.name}`])) ? ' properties="mathml"' : ''}/>`
    ),
    ...[...files.values()].map(
      (f, i) =>
        `<item id="r${i + 1}" href="${f.name}" media-type="${MEDIA[f.name.split('.').pop() ?? ''] ?? 'application/octet-stream'}"/>`
    ),
  ].join('\n    ');
  const opf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid" xml:lang="${doc.lang}">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">${id}</dc:identifier>
    <dc:title>${escapeHtml(title)}</dc:title>
    <dc:language>${doc.lang}</dc:language>
    ${doc.meta.author ? `<dc:creator>${escapeHtml(doc.meta.author)}</dc:creator>` : ''}
    <meta property="dcterms:modified">${modified}</meta>
  </metadata>
  <manifest>
    ${manifest}
  </manifest>
  <spine>
    <itemref idref="cover"/>
    <itemref idref="nav"/>
    ${chapterFiles.map((_, i) => `<itemref idref="c${i + 1}"/>`).join('\n    ')}
  </spine>
</package>`;
  entries['OEBPS/content.opf'] = strToU8(opf);
  entries['META-INF/container.xml'] = strToU8(
    '<?xml version="1.0" encoding="UTF-8"?>\n<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'
  );
  // `mimetype` first, stored (level 0); fflate keeps insertion order.
  const ordered: Record<string, Uint8Array | [Uint8Array, { level: 0 }]> = {
    mimetype: [strToU8('application/epub+zip'), { level: 0 }],
  };
  for (const [k, v] of Object.entries(entries)) ordered[k] = v;
  return Buffer.from(zipSync(ordered as never, { level: 6 }));
}
