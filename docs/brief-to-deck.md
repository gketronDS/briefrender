# From a brief to a video

A brief is a JSON file: facts, each with its source, and the slides that use them. The `brief` command turns it into `deck.json`, the same kind of file that `decompose` makes from a PowerPoint deck, and `render` draws the slides itself. No PowerPoint file is made on the way. Every point, chart and code block names the facts behind it, so it can be traced to its sources. Headings, kickers and the subtitle name none and cannot be traced.

```
npm run cli -- brief <brief.json> --out <folder> [--brand <brand.json>]
npm run cli -- plan <folder> --preview
npm run cli -- render <folder>
```

The preview is free and prints how to start the run that costs money; `plan <folder> --stand-in` makes a free plan with stand-in words, to see the whole way. [The README](../README.md) describes `plan` and `render`.

`brief` needs no network, no key and no other program. It creates the folder if it is missing and writes `deck.json` into it, and the brand's logo and the pictures its slides name as `assets/<sha256>.png`. Use one folder per video.

The exit code is 0 when the files were written, 1 when the brief, the brand or the output cannot be used, and 2 for bad usage. A refused brief writes nothing, and each problem is printed as one sentence with a code.

What `brief` replaces:

- It never replaces a file it reads: the brief, the brand file, the logo or a picture. The files are compared, not their names, so a link to the brief's folder is noticed too.
- A `deck.json` already in the folder is replaced. If its content is different, for example because you edited it, the old one is first kept as `deck.previous.json`, and one line says so. **There is one backup**: the next different `deck.json` takes its place, so copy edits you want to keep. The one exception: when a `plan.json` is there too and the two are not from this same brief with these same pictures of an app, nothing is written. [`update`](updating-a-fact.md) takes a change into such a folder. Changing only the brand keeps the plan usable.

## The brief

`title`, an optional `subtitle`, 1 to 200 `facts` and 1 to 20 `slides`. The subtitle is shown on the first title slide; a brief with a subtitle and no title slide is refused. The title is kept in `deck.json` and is not shown on a slide.

An optional `viewer` says who the video is for: `{"audience": "client", "outcome": "choose a plan"}`. The `audience` is `client`, `public` or `executive`, and the `outcome`, up to 200 characters, is what they should be able to do afterwards. It is not shown on a slide. `plan` gives it to the model, which then chooses the emphasis and the words for this viewer and is told to keep the order of your slides. The facts stay the only source of what is said. The free stand-in ignores it.

A fact has an `id` (`f` and then 1 to 32 lower-case letters, digits or `_`), a `statement` (up to 300 characters), an optional `value` and a `source`:

| `kind` | Fields |
| --- | --- |
| `git_commit` | `sha`, optional `summary` |
| `pull_request` | `number`, `state` (`open`, `merged` or `closed`), `head_sha`, optional `title` |
| `test_run` | `command`, `passed`, `failed`, `commit` |
| `file` | `path` (relative, no `..`), optional `commit`, optional `lines` (`[first, last]`) |
| `document` | `name`, optional `locator` |
| `statement` | `by`: a person said so, and code cannot check it again |
| `delivery_count` | `repository` (`owner/name`), `collected_at`, `states`, `pull_requests` (the numbers counted, up to 300); [`draft`](client-update.md) writes it |

The command records sources; it does not check that they are true. Facts may use any script and emoji, including the invisible joiners and direction marks those need; the command prints such marks as escapes. Control characters, and marks that reverse the order of text, are refused everywhere.

| Slide `kind` | Fields besides `heading` (up to 70 characters) |
| --- | --- |
| `title` | optional `kicker` (a short line above the heading, up to 40 characters) |
| `points` | optional `kicker`, 1 to 3 `points`, each with `text` (up to 90 characters) and `fact_ids` |
| `chart` | optional `kicker`, `chart`: 2 to 6 `categories` (up to 30 characters) and as many `values` (zero or more), optional `unit`, `fact_ids` |
| `code` | optional `kicker`, `code`: `text` (up to 12 lines of 80 columns, no tabs), optional `language`, `fact_ids` |
| `code_beside_picture` | optional `kicker`, `picture`: `path` (a PNG beside the brief), `shows` (up to 80 characters), `fact_ids`; and `code`: `text` (up to 14 lines of 56 columns), `fact_ids`. See [Code beside the app](code-beside-the-app.md) |
| `closing` | optional `points` |

Every point, chart, picture and code block must cite at least one fact. Headings, kickers and the subtitle cite none, so keep claims out of them or repeat the claim in a point.

Numbers are shown in their shortest form, without grouping: `2.50` is shown as `2.5`, `1250000` as `1250000`, and `0.0000001` as `1e-7`. Chart values are always numbers, so put a rounded or formatted figure in a point's text. A fact's `value` may be text, which is kept as written (`"2.50"`). A number that cannot be kept exactly is refused: one with more than about 15 digits, or a whole number beyond 9007199254740991.

Text sizes are fixed. Text that would not fit is refused, never shrunk, and so is a character the font cannot draw (emoji and scripts other than Latin, Greek and Cyrillic). The bottom 20 % of every slide stays empty, because the video draws captions there: a caption has at most two lines, and two lines start at 80.3 % of the height.

### Example: a week of pull requests

```json
{
  "schema_version": 1,
  "title": "Checkout team: week of 9 March",
  "subtitle": "What changed, what it did and what comes next",
  "facts": [
    {
      "id": "f_retry",
      "statement": "Pull request 412 adds a retry with a time limit to the payment call.",
      "source": { "kind": "pull_request", "number": 412, "state": "merged", "head_sha": "9f2c4e1ab07d", "title": "Retry the payment call at most twice" }
    },
    {
      "id": "f_index",
      "statement": "Pull request 415 adds an index on orders by customer and date.",
      "source": { "kind": "pull_request", "number": 415, "state": "merged", "head_sha": "17be90c3d5aa", "title": "Index orders by customer and date" }
    },
    {
      "id": "f_refunds",
      "statement": "Pull request 421 for partial refunds is still open.",
      "source": { "kind": "pull_request", "number": 421, "state": "open", "head_sha": "c40d77e2f918", "title": "Partial refunds" }
    },
    {
      "id": "f_merged_count",
      "statement": "Four pull requests were merged this week and one is open.",
      "value": 4,
      "source": { "kind": "document", "name": "Pull request list, 9 to 13 March", "locator": "rows 1 to 5" }
    },
    {
      "id": "f_latency",
      "statement": "Median order lookup took 480 ms before the index and 95 ms after it.",
      "value": "480 ms to 95 ms",
      "source": { "kind": "file", "path": "benchmarks/order-lookup.md", "commit": "17be90c3d5aa", "lines": [12, 18] }
    },
    {
      "id": "f_tests",
      "statement": "The checkout tests pass on the merged code.",
      "value": 318,
      "source": { "kind": "test_run", "command": "npm test -- checkout", "passed": 318, "failed": 0, "commit": "5d1e8840bb2c" }
    },
    {
      "id": "f_retry_code",
      "statement": "The payment call is wrapped by withRetry, with two retries and a 3 second limit.",
      "source": { "kind": "git_commit", "sha": "9f2c4e1ab07d", "summary": "Retry the payment call at most twice" }
    },
    {
      "id": "f_next",
      "statement": "Partial refunds are planned to be reviewed on Tuesday.",
      "source": { "kind": "statement", "by": "The checkout team lead" }
    }
  ],
  "slides": [
    { "kind": "title", "kicker": "Weekly update", "heading": "The checkout team's week in review" },
    {
      "kind": "points",
      "kicker": "Delivered",
      "heading": "What changed",
      "points": [
        { "text": "Four pull requests were merged, and one is still open", "fact_ids": ["f_merged_count", "f_refunds"] },
        { "text": "A failed payment call is now retried at most twice (#412)", "fact_ids": ["f_retry"] },
        { "text": "Order lookup uses a new index by customer & date (#415)", "fact_ids": ["f_index"] }
      ]
    },
    {
      "kind": "chart",
      "kicker": "Result",
      "heading": "Order lookup time",
      "chart": { "categories": ["Before the index", "After the index"], "values": [480, 95], "unit": "Median time in ms", "fact_ids": ["f_latency"] }
    },
    {
      "kind": "code",
      "kicker": "How it works",
      "heading": "How a payment call is retried",
      "code": {
        "language": "TypeScript",
        "text": "const receipt = await withRetry(\n  () => payments.charge(order.total),\n  { retries: 2, timeoutMs: 3_000 },\n);\n\nif (receipt.status !== \"paid\") {\n  await orders.markUnpaid(order.id);\n}",
        "fact_ids": ["f_retry_code"]
      }
    },
    {
      "kind": "closing",
      "heading": "Where it stands",
      "points": [
        { "text": "All 318 checkout tests pass on the merged code", "fact_ids": ["f_tests"] },
        { "text": "Partial refunds (#421) are up for review on Tuesday", "fact_ids": ["f_refunds", "f_next"] }
      ]
    }
  ]
}
```

## The brand

Without `--brand` a plain blue-on-white look is used. A brand file:

```json
{
  "name": "Night shift",
  "colors": { "background": "#101820", "text": "#F4F6F8", "accent": "#F2A33A", "muted": "#9FB0C0" },
  "font_family": "Inter",
  "logo": "logo.png"
}
```

- `colors` are written as `#RRGGBB`. `text`, `accent` and `muted` each need a contrast of at least 3 to 1 with `background` (the WCAG 2 minimum for large text), because all three are used for text.
- `font_family` is one of Liberation Sans (the default), Arial, Carlito, Calibri or Inter. Only these are measured, so only for these can the command tell whether a text fits. The font files are in `packages/render/fonts`, so nothing has to be installed. Arial is drawn as Liberation Sans and Calibri as Carlito, which have the same letter widths.
- `logo` is a PNG of at most 1 MB and 4000 pixels a side, inside the brand file's folder and not a symbolic link. It is drawn at the top right of every slide.

## What is in deck.json

One unit per slide, with no picture of the whole slide, and one element per thing on it:

| `role` | What it holds |
| --- | --- |
| `title`, `heading`, `kicker`, `subtitle`, `point` | its words in `text` |
| `chart` | `native_chart`: `categories`, one series of `values`, and the unit as the label of `y_axis` |
| `code` | the code in `text`, and the language in `code_language` |
| `picture` | what it shows in `text`, and the file in `raster` |
| `side_code` | the code beside a picture in `text`, and its file and lines in `code_language` |

Each element also has its box (`bbox`, as fractions of the slide) and, for a point, chart, picture or code block, its `fact_ids`. The facts with their sources are in `source.facts`, and the look is stored once, in `brand`.

The elements are the only place these things are stored. Change a text, a chart value or a box in `deck.json`, and `render` draws the change. Run `plan` again after changing a text: the narration of an earlier plan was written for the old one. A text that no longer fits its box is refused with a sentence that names the scene and the element; it is never shrunk or cut. The contrast of colours is checked in a brand file, but not again when `brand` is edited in `deck.json`.

## How a slide is drawn

`render` turns each slide into drawing instructions in `manifest.json`: a background colour, rectangles, lines of text that are already broken and placed, pictures (`pictures`, only when there are any) and the logo. A scene has either such a `drawing` or a `picture`, never both. FFmpeg draws the instructions in the same run that makes the video. No picture of a slide is written to disk.

Lines are broken by the measured widths of the committed fonts, with a reserve of 3 %, so a line may end a word earlier than another program would end it.

## Which facts the narration can cite

`plan` offers every element that cites a fact to the narration as evidence, however small it is. A chart brings its unit, all its categories and all its values; a code block brings its code and its language; a picture brings the sentence that says what it shows. Only what the slide shows can be cited, never the wording of a fact that is on no slide. `evidence_refs` in `plan.json` lead to elements in `deck.json`, and those to the facts.

A real `plan` run asks the model for one sentence about each chart, as it does for a chart in a PowerPoint deck. The preview counts it.

What does not work yet:

- Headings, kickers and the subtitle carry no fact ids. A title slide therefore shows no fact. Its heading can still be cited when it runs to about three lines, because `plan` offers any text that large as evidence; that evidence leads to no fact.
- `plan` makes facts citable; it does not make the narration cite all of them, and it does not check the facts themselves. It also cannot notice that a fact's wording was changed inside `deck.json`; for that, compare `source.sha256` with the sha256 of the brief.
- `plan.json` holds evidence ids, not fact ids. No command prints the whole chain from a sentence to its sources yet.
- The camera moves closer only on a slide with code beside a picture. On the others the texts, charts and code blocks are nearly as wide as the slide.
