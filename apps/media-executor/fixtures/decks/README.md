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
- That re-serialisation also turns single-quoted attributes into double-quoted ones, character
  references such as `&#65;` into the characters, and `<x></x>` into `<x/>`, and drops whitespace
  between elements. So a chart written by a tool other than python-pptx or PowerPoint can get a
  `content_hash` here that differs from the reference's.
- Any file starting with `RIFF` counts as an image; a RIFF file that is not WebP is stored as
  `application/octet-stream` with the extension `.bin`.
- A chart that contains a 3D bar, 3D line, 3D pie, bar-of-pie or pie-of-pie, stock, surface or
  3D surface plot (`bar3DChart`, `line3DChart`, `pie3DChart`, `ofPieChart`, `stockChart`,
  `surfaceChart`, `surface3DChart`) fails the whole deck, even when that plot has no series.
  A 3D area chart (`area3DChart`) fails the deck only when it has a series.
- An empty category label (`<c:v/>`) reads as the text `None`.
- Chart numbers are read the way Python's `float()` reads them: `1_000`, `inf` and `nan` are
  numbers, and inf and nan are written as `null`.
- A chart value point with no number fails the whole deck.
- A chart series without `c:order` fails the whole deck.
- A bar chart without `c:barDir` fails the whole deck.
- A `c:bubble3D` value that is not `0`, `1`, `true` or `false` fails the whole deck.
- A category count (`c:ptCount`) without a value fails the whole deck.
- A category point without an index or without a value fails the whole deck.
- A picture with no embedded image (no `a:blip@r:embed`, for example a linked `r:link`
  picture) fails the whole deck.
- Hidden slides (`show="0"`) are ordinary units.
- A picture is judged by its first bytes only: a truncated PNG is kept, byte for byte, as an image.
- A picture whose image part is missing is skipped, and a missing notes part gives empty speaker
  notes, but a chart whose part is missing fails the whole deck.
- A shape with no geometry that is neither a placeholder nor a text box, and any ink
  (`p:contentPart`), fails the whole deck.
- A notes slide without a body placeholder fails the whole deck.
- A slide placeholder that has to inherit its position from a layout placeholder of type `hdr` or
  `sldImg` with no position of its own fails the whole deck.
- XML that python-pptx cannot read fails the whole deck: a shape with no `p:spPr`, a graphic frame
  with no `p:xfrm`, no `a:graphicData` or no `a:graphicData@uri`, a table frame with no `a:tbl`, a slide with no `p:spTree`,
  an `a:off` with no `x`, a position, shape id or placeholder `idx` that is not a number, an unknown
  placeholder type, or (on a shape with no geometry) a missing `p:cNvSpPr` or a `txBox` that is not
  `0`, `1`, `true` or `false`.
- A position may be a universal measure such as `1in` (914400 EMU).
- A picture or notes slide behind an external relationship, and a slide with two notes slides, fail
  the whole deck.
- A slide with no layout, or with two layout relationships, fails the whole deck only when one of its
  placeholders has to inherit its position; so does a master whose placeholders are searched and
  include a picture placeholder before the one that matches.
- Hidden slides get a slide image like any other slide (the reference renders them too), so
  slide image N always belongs to slide N.

## Known differences from the reference

These are the places where the TypeScript decomposer does not do what the reference does.

- A text run with no `a:t` reads as empty text, where the reference fails the deck.
- A chart that declares more than 1,048,576 data points is refused with `too_large`, where
  the reference would try to build them all.
- A chart number written with non-ASCII digits is refused, where Python's `float()` accepts it.
- A cached chart value of -0.0 is written as `0`, where the reference writes `-0.0`.
- The charts of one deck together may declare at most 1,048,576 data points; more is refused with
  `too_large`, where the reference has no such limit.
- When a slide placeholder inherits its position, the slide's layout and that layout's master are
  both required (`missing_part` if either is absent), where the reference needs the master only
  when the layout placeholder has no position of its own.
- Pictures are written to `assets/` only after the whole deck has been read and checked, so a deck
  that is refused leaves no files behind; the reference writes each picture as it meets it.
- Slide images are a separate stage with a typed result and no substitute picture: one LibreOffice
  run makes a PDF of the whole deck and pdftoppm turns each page into a 1920-pixel-wide PNG, and if
  any step fails, every background stays null and the result says why. The reference renders each
  slide on its own with `--convert-to png` at LibreOffice's own size (960x720 for a 4:3 deck),
  leaves only a failed slide's background null, and by default fills it with a picture built from
  the slide's elements.
