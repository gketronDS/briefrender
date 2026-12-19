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

These are reproduced, not fixed: the TypeScript decomposer must give the same output. Where a quirk
below says the reference "fails the whole deck" because of one shape, this code recognises the same
shape but leaves it out and records it instead (see Known differences from the reference).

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
- Pictures that are not PNG, JPEG, GIF, BMP or WebP (for example EMF, WMF and TIFF, which real
  Office decks carry) are skipped, with no note in `deck.json` that a picture was there.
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
  placeholder type, or a missing `p:cNvSpPr` or a `txBox` that is not `0`, `1`, `true` or `false`
  (on a shape with no geometry here; the reference refuses these on a shape with preset geometry
  too, see the differences below).
- A position may be a universal measure such as `1in` (914400 EMU).
- A picture or notes slide behind an external relationship, and a slide with two notes slides, fail
  the whole deck.
- A slide with no layout, or with two layout relationships, fails the whole deck only when one of its
  placeholders has to inherit its position; so does a master whose placeholders are searched and
  include a picture placeholder before the one that matches.
- Hidden slides get a slide image like any other slide (the reference renders them too), so
  slide image N always belongs to slide N.
- The `a:fld` in the `real-world-quirks` fixture has no `id` on purpose. Adding one would change
  the deck's bytes and so every hash in its `.deck.json`.

## Known differences from the reference

These are the places where the TypeScript decomposer does not do what the reference does.

- A shape the reader cannot understand (an error with code `invalid_xml`, `missing_part`,
  `unsupported_chart`, `unsupported_content` or `unembedded_picture` while that one shape is
  mapped): the reference refuses the whole deck, this code reads the other shapes and records the
  one it left out in `source.skipped_shapes` (`slide`, `shape_index`, `code`, `reason`). The key is
  absent when nothing was skipped, so the four reference decks still compare equal. A skipped shape
  keeps its place in the numbering, so the ids and `z_order` of the other shapes do not change. Its
  text still goes into `text_context`, as in the reference, and it adds no picture file and no chart
  data points. A part read while one shape is mapped counts too: a chart part, or the slide layout
  or master that a placeholder takes its position from, that cannot be parsed (`invalid_xml`) or is
  missing (`missing_part`) skips each shape that needs it, one record per shape. Still refused:
  `too_large`, a bad zip, a presentation, slide or notes part that cannot be parsed, a slide with no
  shape list, a presentation with no readable slides, and bad notes.

- A text run with no `a:t` reads as empty text, where the reference fails the deck.
- A chart that declares more than 1,048,576 data points is refused with `too_large`, where
  the reference would try to build them all.
- A chart number written with non-ASCII digits is refused, where Python's `float()` accepts it.
- A cached chart value of -0.0 is written as `0`, where the reference writes `-0.0`.
- The charts of one deck together may declare at most 1,048,576 data points; more is refused with
  `too_large`, where the reference has no such limit. This bounds how much chart data one deck can
  put into `deck.json`; it does not bound the work of parsing (see Known limits).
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
- A slide show (`.ppsx` content type), or a package with no `[Content_Types].xml`: the reference
  refuses it, this code reads it (content types are never read).
- A malformed part that no slide uses: the reference refuses the deck when it opens it, this code
  reads it (parts are parsed only when needed).
- A `.rels` file that lists the same `Id` twice: the reference reads it and the later one wins; this
  code refuses the deck when that gives a slide two layouts or two notes slides.
- A shape with preset geometry whose `p:cNvSpPr` is missing or whose `txBox` is not a boolean: the
  reference refuses the deck, this code reads it.
- `p:sldSz` with `cx="+9144000"` or with spaces around the number: the reference reads it, this
  code refuses it. `p:sldSz` with no `cx`: the reference refuses it, this code reads the deck with
  the slide size unknown.
- A `Relationship` with no `Id`, `Type` or `Target`, or a relationships part whose root has the
  wrong name: the reference refuses the deck, this code reads it.
- A part written in UTF-16: the reference reads it, this code refuses it.
- A DOCTYPE after the first 2,048 bytes of a part, and a backslash in a zip entry name: the
  reference reads both (checked by running both readers). This code refuses the deck for a backslash
  in a name. It treats a late DOCTYPE as XML that cannot be parsed: in a presentation, slide or notes
  part that refuses the deck; in a chart, layout or master part it skips the shapes that need it.
- An XML part larger than 16 MB is refused with `too_large` before it is parsed; the reference has
  no such limit.
- LibreOffice is started with links to content outside the deck blocked
  (`BlockUntrustedRefererLinks`) and macros off (`MacroSecurityLevel` 3, `DisableMacrosExecution`),
  where the reference starts it with its defaults. LibreOffice and pdftoppm get only `PATH` and a
  `HOME` inside the run's work folder, where the reference passes them its whole environment.
- Whole numbers in `deck.json` are written as `25` where the reference writes `25.0`; they are
  equal as JSON numbers.

## Known limits

- A crafted deck can keep the reader busy for minutes: every reference to a part parses that part
  again, and nothing caps the number of slides. An 88 KB deck that lists one slide 20,000 times took
  about a minute; 200 frames pointing at one 2 MB chart took three. The bound for this belongs to
  the service's time limit for each job.
- Several large XML parts alive at once can still use a lot of memory: each is at most 16 MB of XML,
  which costs about 1.1 GB.
- LibreOffice opens the deck as it is, so the deck's own content can make it read local files and
  possibly reach the network; blocking links narrows this but does not remove it.
- LibreOffice and pdftoppm each have a 120-second timeout, whatever the number of slides. It stops
  the launcher that was started, which stopped the real process in every trial, but it is not a
  hard bound.
- `deck.json` is written in place, so a run stopped while writing it leaves a cut-off file. (The
  pictures are written to a temporary name first and then renamed.)
- There is no cap on the number of slides, on the size of the deck file the command reads, or on
  the size of the pictures LibreOffice decodes; see the first limit above.
- An interrupted run leaves its temporary work folder, with a copy of the deck, in the system
  temporary folder.
- Only these four fixture decks, made with python-pptx, are compared in the repository; no deck
  written by PowerPoint, Keynote or Google Slides is in yet.
