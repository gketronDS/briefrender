# Parity fixture decks

## Origin

Four small synthetic decks (`basic-shapes`, `charts`, `groups-and-pictures`,
`real-world-quirks`) and, for each, `<name>.deck.json`: the `Deck` the Python
reference decomposer (`PptxDecomposer` in `packages/pipeline/src/pipeline/decompose_pptx.py`)
produced from exactly the committed `.pptx` bytes, with `render_backgrounds=False` and
`composite_fallback=False`. The decks were built with python-pptx 1.0.2 from its default
template, with raw zip edits where a feature needs them, by a generator script kept outside
this repository, run against the `aacc` repository, branch `dev`, at commit 6b93724.
The generator pins every zip entry timestamp (and the created/modified times inside each
chart's embedded workbook), so running it twice gives byte-identical files.

## Normalisation

The only change made to the reference output is that every raster and background `path`
is made relative to the decomposer's output folder, so it reads `assets/<sha256><ext>`.

## Regenerating

Regenerating changes the bytes of every `.pptx` and therefore every hash, deck id and
`source.sha256`, so a `.pptx` and its `.deck.json` are always committed together.
Never edit a `.deck.json` by hand.

## Known reference quirks

These are reproduced, not fixed: the TypeScript decomposer must give the same output.

- Only top-level shapes become elements; the children of a group are ignored.
- The shape index in `el_<slide>_<index>` counts every top-level shape, including shapes
  that produce no element (groups, connectors, empty or whitespace-only text, skipped
  pictures). A shape wrapped in `mc:AlternateContent` is not counted at all.
- Pictures in picture placeholders are skipped (python-pptx reports them as placeholders,
  not pictures).
- Continuation cells of a merged table cell are `""`. Table cell text is trimmed.
- `text_context` joins, with `\n`, the text of every shape with a text frame whose text is
  non-empty, whitespace-only text included, and nothing from tables, charts, pictures or
  groups. A text element itself needs non-whitespace text.
- The chart digest emits `axis_titles` (`category`, `value`), while the annotator reads
  `x_axis`/`y_axis`.
- Series names come only from the cached name in the chart part (`c:tx/c:strRef/c:strCache`),
  never from the embedded workbook. Values and categories are cached values too: with no
  cache they are `[]`.
- A chart's `content_hash` is the sha256 of python-pptx's re-serialised chart XML, not of the
  bytes in the zip: a PowerPoint-style declaration
  (`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\r\n`) hashes as python-pptx's
  `<?xml version='1.0' encoding='UTF-8' standalone='yes'?>\n`.
- Any file starting with `RIFF` counts as an image; a RIFF file that is not WebP is stored as
  `application/octet-stream` with the extension `.bin`.
- Chart kinds python-pptx cannot read (3D, stock, surface, bar-of-pie) fail the whole deck.
- A picture with no embedded image (no `a:blip@r:embed`, for example a linked `r:link`
  picture) fails the whole deck.
- Hidden slides (`show="0"`) are ordinary units.
