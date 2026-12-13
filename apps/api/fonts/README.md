# Bundled PDF fonts

Used by `create_file` (format `pdf`) when the text has characters outside the
Windows-1252 set (Cyrillic, Greek, Vietnamese, CJK...). Resolved at runtime by
`apps/api/src/lib/deliverables/render-pdf.ts` (`PDF_FONTS_DIR` overrides the path).

- `NotoSans-*.subset.ttf`: Noto Sans (SIL OFL 1.1), Regular/Bold/Italic/BoldItalic,
  subset to Latin, Greek, Cyrillic, Vietnamese, punctuation, arrows, math, symbols.
- `NotoSansSC-Regular.subset.otf`: Noto Sans CJK SC (SIL OFL 1.1), subset to
  punctuation, kana, full-width forms, and the GB 2312 / JIS X 0208 sets (Simplified
  Chinese hanzi, Japanese kanji and kana). Korean Hangul is not included.

Subsetting (fonttools `pyftsubset`) is permitted by the OFL. The files are bundled
only to be embedded in generated documents. See `THIRD_PARTY_NOTICES.md`.
