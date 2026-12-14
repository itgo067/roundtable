# Deliverables (`create_file`) and reading attachments

The `create_file` tool gives the user a downloadable file. The chat shows a file
card with the name, type and size, and a download button. Users can also attach
documents, and the assistant reads their text, tables and slides (see
[Reading attachments](#reading-attachments)).

Code: `apps/api/src/lib/deliverables/` (rendering), `apps/api/src/tools/create-file.ts`
(tool), `apps/api/src/lib/document-reader.ts` (reading).

## Format matrix

| Family        | Format      | Write                                             | Read (attachment)                 |
| ------------- | ----------- | ------------------------------------------------- | --------------------------------- |
| Documents     | pdf         | native: Gotenberg (Chromium), or pdfkit fallback  | yes (pdf.js, existing)            |
|               | pdf (LaTeX) | `engine: "latex"`, compiled by the LaTeX service  | —                                 |
|               | docx        | native (`docx`)                                   | native                            |
|               | doc, rtf    | converted from docx (converter)                   | converted to docx, then read      |
|               | odt         | converted from docx (converter)                   | native (content.xml)              |
|               | epub        | native (EPUB 3, `fflate`)                         | native                            |
|               | html        | native (raw HTML kept, Markdown themed)            | native (text)                     |
|               | md, txt     | native                                            | native                            |
|               | tex         | native (single file, `.bib` inside)               | native (kept as LaTeX)            |
|               | latex       | native project zip (`main.tex`, `.bib`, figures)  | — (`.bib` is read as text)        |
| Spreadsheets  | xlsx        | native (`exceljs`)                                | native (one Markdown table/sheet) |
|               | xls         | converted from xlsx (converter)                   | converted to xlsx, then read      |
|               | ods         | converted from xlsx (converter)                   | native                            |
|               | csv, tsv    | native                                            | native                            |
| Presentations | pptx        | native (`pptxgenjs`)                              | native (text + speaker notes)     |
|               | ppt         | converted from pptx (converter)                   | converted to pptx, then read      |
|               | odp         | converted from pptx (converter)                   | native                            |
|               | pdf (deck)  | pptx printed by Gotenberg's LibreOffice route     | —                                 |
| Data          | json        | native (validated, pretty-printed)                | native                            |
|               | xml         | native (well-formedness checked)                  | native                            |
|               | yaml        | native (tab indentation rejected)                 | native                            |
|               | ics         | native (RFC 5545, times converted to UTC)         | —                                 |
|               | vcf         | native (vCard 4.0)                                | —                                 |
| Graphics      | svg         | native charts or sanitized SVG                    | —                                 |
|               | png         | chart or SVG rasterized by Gotenberg              | — (images go to the model as-is)  |
| Bundle        | zip         | native, up to 10 files of the formats above       | —                                 |

On a timeout the LaTeX and converter wrappers kill the whole process group
(`latexmk` / `soffice` and their `pdflatex` / `soffice.bin` children), and
compose caps both services at 1 CPU and 256 processes.

"Native" runs inside the API process. "Converter", "Gotenberg" and "LaTeX" are
the optional internal services below. When a service is not configured, the
tool description lists the formats that are unavailable, and a call for one of
them returns a clear error that names the alternative (for example "offer docx
instead").

## Rendering pipeline

```
model Markdown + structured args
  -> prepare.ts   (title de-dup, placeholder removal, images, charts, citations,
                   footnotes, math, theme)  -> PreparedDocument
  -> html.ts      -> Gotenberg Chromium -> PDF   (or pdfkit fallback)
  -> render-docx.ts / render-epub.ts / render-latex.ts
  -> converter    -> doc / odt / rtf
```

`prepare.ts` gives the same guarantees to every format:

- **No duplicate title.** If the content starts with a heading equal to `title`,
  that heading is dropped. If no `title` is given, a leading `# H1` becomes the
  title, and an italic line right under it becomes the subtitle. Body headings
  are shifted so the first level is 1.
- **No placeholders.** `Autor: ______`, `[Nombre del autor]`, `Fecha: [Fecha]`
  and bare `______` are removed (outside code), and listed in the result as
  `removedPlaceholders`. Cover fields that are placeholders count as absent, so
  the cover shows author and institution only when they were given.
- **Images.** `![caption](image:id)` (with `images[]` metadata),
  `![caption](https://...)`, and `![caption](chart:id)` become numbered figures
  with a caption ("Figura N.") and an attribution line ("Fuente: credit,
  license" plus the source URL, or the host). A failed image is left out, so no
  raw Markdown ever reaches the file, and it is reported.
- **Citations (APA 7).** `[@id]`, `[@id, p. 12]` and `[@a; @b]` resolve against
  `references[]`. In-text citations use "y" in Spanish and "&" in English,
  "et al." for 3 or more authors, a/b suffixes for the same author and year, and
  "s. f." / "n.d." when there is no year. The reference list is sorted, uses a
  hanging indent, puts book and journal titles in italics and gives DOIs as
  `https://doi.org/...`. Unknown ids are dropped from the text and reported. A
  references section the model writes by hand also gets a hanging indent.
- **Footnotes.** `[^n]` / `[^n]: text` are numbered by first use. They are real
  footnotes in DOCX and LaTeX, and endnotes ("Notas") in PDF, HTML and EPUB,
  because Chromium has no CSS footnotes.
- **Math.** `$...$`, `$$...$$` and ```` ```math ```` are typeset by KaTeX (MIT,
  server-side, `trust: false`) in the PDF, and written as MathML in HTML and
  EPUB. In LaTeX they are `\[ \]` / `equation`. DOCX and the pdfkit fallback show
  the TeX source and add a warning.
- **Callouts.** `> [!NOTE]`, `[!TIP]`, `[!IMPORTANT]`, `[!WARNING]` and
  `[!CAUTION]` become boxes labelled "Nota", "Consejo" and so on.

### PDF through Gotenberg

`html.ts` builds print HTML from the prepared document. All text is escaped,
links are limited to http(s)/mailto, and images are the bytes already
validated, so the output is sanitized by construction. Fonts and images are
sent as sibling files. The PDF has these parts:

1. The body is rendered with a `footer.html` that prints the page numbers.
2. When `toc` is set, a first pass prints invisible markers in the headings,
   pdf.js finds the page of each marker, and a second pass writes the table of
   contents with those page numbers.
3. The cover is rendered on its own, with no page number, and merged in front
   (`/forms/pdfengines/merge`).
4. The PDF gets a bookmark outline from the headings, plus Title, Author and
   Creator metadata.

If Gotenberg fails while rendering, the pdfkit fallback is used, and the result
says so in `warnings`.

### pdfkit fallback (no `GOTENBERG_URL`)

The fallback draws the same prepared document. It has a cover, a table of
contents with real page numbers (pages are buffered), PNG/JPEG figures, the
built-in SVG charts (drawn natively), callouts, tables, references with a
hanging indent, endnotes and page numbers, in the theme fonts. WebP, GIF and
remote SVG images cannot be drawn here, so they are reported as failed. When the
text needs characters the theme font lacks (Cyrillic, Greek, Vietnamese, CJK),
the whole document switches to the bundled Noto Sans, with Noto Sans CJK SC as a
per-character fallback. Korean, RTL and Indic scripts and emoji still become
`?`.

## Themes

| Theme        | Fonts (PDF/HTML)            | Look                                                                       | DOCX/PPTX font  |
| ------------ | --------------------------- | -------------------------------------------------------------------------- | --------------- |
| `clasico`    | Lora                        | navy headings, centered cover between rules                                | Georgia         |
| `moderno`    | Instrument Sans             | teal band cover, accent bars, colored table headers                        | Calibri         |
| `academico`  | Crimson Pro 12 pt, 1.7 lead | APA 7: centered bold headings, first-line indent, figure label above, page numbers at the bottom right | Times New Roman |
| `minimal`    | Work Sans                   | grays, lots of white space                                                 | Arial           |
| `roundtable` | Onest                       | brand tokens (`packages/brand`): ink #141413, cobalt #2f5bea, warm surfaces | Calibri         |

Selection (`themes.ts`):

1. An explicit `theme` wins.
2. Otherwise `documentType` decides: academic → `academico`; report and
   business → `moderno`; letter and general → `clasico`.
3. Otherwise a document with references or citations gets `academico`.
4. Otherwise presentations and spreadsheets get `moderno`, and documents get
   `clasico`.

Fonts are OFL files in `apps/api/fonts/themes/` (see `THIRD_PARTY_NOTICES.md`).
DOCX and PPTX cannot embed them, so they name a widely installed equivalent.
LaTeX uses TeX Gyre or PSNFSS equivalents.

## Images

The model references images by URL, inline or through `images[]`, which carries
`id`, `url`, `caption`, `credit`, `license` and `sourceUrl`. The server
downloads each image once (`images.ts`):

- https only, with no credentials in the URL. Internal hostnames and non-public
  IP literals are rejected (`checkOutboundUrl`).
- Every address the hostname resolves to must be public. The check runs at
  connect time on the dialled address, which defeats DNS rebinding (the same
  guarded lookup as MCP).
- Up to 3 redirects, each one re-validated.
- 5 MB per image (both the declared size and the streamed bytes), at most 12
  images per document, and a 15 s timeout.
- The type is decided by magic bytes: PNG, JPEG, GIF, WebP, SVG. The declared
  Content-Type must be an image. SVG is sanitized: no script, foreignObject,
  event handlers, external hrefs, `url()` or entities. WebP is not requested in
  `Accept`, so negotiating CDNs (Wikimedia) serve the original PNG/JPEG.
- Formats that need raster images (DOCX, PPTX, LaTeX) get SVG/WebP/GIF converted
  to PNG through Gotenberg. Without Gotenberg those images are reported as
  failed.

## Truthfulness and ask-first

- The tool description and the `deliverables` prompt contributor
  (`prompt-contributors.ts`, active only when `create_file` is) tell the model
  four things:
  - Ask for missing required details, and never write blanks or placeholders
    (or leave optional fields out).
  - Never repeat the title as the first heading.
  - Use direct https image URLs with credit and license.
  - Describe the file only from the tool result.
- The result carries `produced` (renderer, theme, pages, slides, sheets, images
  embedded and failed with reasons, citations and unresolved ids, footnotes,
  equations, removed placeholders, files in a zip, warnings) and a one-line
  `summary`. The web card ignores the extra fields.
- If the format or file name is not given, the model asks (unchanged).

## Presentations, spreadsheets, LaTeX

- **PPTX** (16:9) comes from `slides[]`, whose layouts are `title`, `section`,
  `content` (bullets / body / optional image or chart), `image`, `two-column` and
  `quote`. Each slide can have `notes` (speaker notes). Without `slides`, the deck
  is derived from Markdown:
  - `#` makes the title or a section slide, and `##` makes a content slide.
  - Lists become bullets, and a lone image makes an image slide.
  - A quote becomes a quote slide.
  - A paragraph that starts with "Notas:" becomes speaker notes.

  Slides are numbered, except the title slide.
- **XLSX**: `sheets[]` gives several sheets with typed columns (`text`, `number`,
  `integer`, `currency` with an ISO code, `percent`, `date`, `boolean`). Each sheet
  gets a styled, frozen header, an auto-filter, auto column widths and striped
  rows, and can have a totals row with SUM formulas. A string that starts with
  `=` is a formula. Numbers written as "1.200,50", "12%" and "$ 1,200" are parsed.
  Without `sheets`, CSV/TSV (with the delimiter detected) or Markdown tables in
  `content` are used.
- **LaTeX** comes in three forms:
  - `tex`: a single `main.tex`, with `references.bib` embedded through
    `filecontents*`.
  - `latex`: a project zip with `main.tex`, `references.bib` and `figures/`.
  - `pdf` with `engine: "latex"`: the project compiled with latexmk + biber.

  The document class is article, or report for `documentType` report or
  business, or beamer when `slides` are given. Citations use biblatex-apa
  (`\parencite`). Equations, footnotes, tables (booktabs/tabularx), figures and
  theme colors are written as LaTeX, and theme fonts map to TeX Gyre or PSNFSS
  equivalents.

## Reading attachments

The composer accepts images, PDFs and the documents in the matrix (`apps/web/src/lib/file-types.ts`,
matched by extension too). `extractAttachments` turns each document into a
`file` attachment whose `extractedText` holds:

- **Word, ODT, RTF, DOC:** headings as `#`, lists, tables as Markdown,
  footnotes.
- **Excel, ODS, XLS:** `## Hoja: name` plus one Markdown table per sheet
  (cached values; formulas without a value as `=...`; up to 500 rows per sheet).
- **PowerPoint, ODP, PPT:** `## Diapositiva N: title`, bullets and
  "Notas del orador".
- **EPUB:** chapters in reading order.
- **HTML:** converted to text.
- **CSV, JSON, XML, YAML, Markdown, LaTeX and BibTeX:** kept as they are.

`packages/providers` inlines that text for every model, in every mode.

Safety:

- Nothing is executed. The XML is only parsed, with no entity declarations
  allowed. Legacy binaries go through the converter (LibreOffice with macros
  disabled and links not refreshed) and are then parsed as docx/xlsx/pptx.
- Zip-bomb limits: at most 4,000 entries. Only the needed parts are inflated,
  each at most 40 MB, 100 MB in total, and a large part more than 200x its
  compressed size is refused.
- Output is capped at 50,000 characters, with a truncation marker. Upload limits
  are unchanged (25 MB per file, 10 files).
- A file that cannot be read still becomes an attachment, with a one-line
  explanation, so the model can tell the user.

## Services (docker-compose)

All three run on the `docs` network, which is `internal: true`. They have no
host port and no internet egress. Each has a 1 GB memory limit and the
`unless-stopped` restart policy. The API joins both `default` and `docs`.

| Service     | Image                                         | Env (api)       | Notes                                                                                                                                                                                                                          |
| ----------- | --------------------------------------------- | --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `gotenberg` | `gotenberg/gotenberg:8.40.0` (MIT)            | `GOTENBERG_URL` | Flags: `--api-disable-download-from`, `--webhook-disable`, `--chromium-disable-javascript`, `--chromium-deny-public-ips`, 90 s API timeout. Healthcheck on `/health`.                                                          |
| `converter` | `docker/converter` (Debian trixie + LibreOffice, MPL-2.0; wrapper is stdlib Python) | `CONVERTER_URL` | `POST /convert?from=docx&to=doc`. One conversion at a time, 90 s timeout, 30 MB body cap, fixed allowlist of formats, macros disabled in the baked profile, non-root user. Healthcheck on `/health`. |
| `latex`     | `docker/latex` (Debian trixie + TeX Live, LPPL/GPL; wrapper is stdlib Python) | `LATEX_URL`     | `POST /compile` with a project zip. Safe unzip (no absolute paths or `..`, size and count caps), `latexmk -no-shell-escape`, `openin_any=p`/`openout_any=p`, 90 s timeout, 40 MB PDF cap, non-root. Healthcheck on `/health`. |

The services are LibreOffice and TeX Live running as separate processes. They
are not linked into the AGPL code.

Without a service, its variable stays empty: set `GOTENBERG_URL=` (or the
others) in `.env`. Self-hosters who skip a service lose only the formats listed
in the matrix.

## Storage and limits

File bytes live in Postgres (`Deliverable.data`, `bytea`), per user and linked
to the conversation. They are deleted with the conversation or with the user.
The format list is the free-text `format` column, so no migration was needed.

- `DELIVERABLE_MAX_BYTES` per file. The default is 10 MiB (raised from 5 MiB
  because documents now embed images).
- `DELIVERABLE_USER_QUOTA_BYTES` per user in total. The default is 100 MiB.
- `content` is capped at 500,000 characters per call, and a zip at 10 files.

## API

All routes are authenticated, and every query filters by the caller's `userId`.

- `GET /deliverables?conversationId=` lists the caller's files, without the
  bytes.
- `GET /deliverables/:id/download` streams the file with `Content-Disposition:
  attachment` and `X-Content-Type-Options: nosniff`.
- `DELETE /deliverables/:id` deletes the file.

## Availability

`create_file` is offered only in single mode, with a persisted conversation.

## Samples and review

`apps/api/scripts/docs-samples.ts` renders one sample of every family into
`apps/api/.review/docs-samples/` (gitignored). The samples cover PDF in all
themes and the pdfkit fallback, DOCX, DOC, ODT, RTF, EPUB, HTML, XLSX, XLS, ODS,
PPTX, PPT, ODP, a deck PDF, ICS, VCF, PNG/SVG charts, TEX, a LaTeX zip with its
compiled PDF, and a ZIP. Run it against local services:

```bash
GOTENBERG_URL=http://127.0.0.1:3999 CONVERTER_URL=http://127.0.0.1:3998 \
LATEX_URL=http://127.0.0.1:3997 pnpm --filter @chat/api exec tsx scripts/docs-samples.ts
```

## Rollback

There is no schema change. To roll back, use one of these:

- Revert the commit and remove the `gotenberg`, `converter` and `latex` services
  and the `docs` network from `docker-compose.yml`.
- Keep the code and set `GOTENBERG_URL=`, `CONVERTER_URL=` and `LATEX_URL=`
  empty. The API then uses pdfkit and the native formats only.

Earlier deliverables stay downloadable either way.
