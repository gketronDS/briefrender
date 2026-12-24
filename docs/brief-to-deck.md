# From a brief to a deck

A brief is a JSON file: facts, each with its source, and the slides that use them. The `deck` command turns it into a branded PowerPoint file (`.pptx`), and the rest of the pipeline reads that file like any other deck. Nobody has to open PowerPoint. Every point, chart and code block names the facts behind it, so it can be traced to its sources. Headings, kickers and the subtitle name none and cannot be traced.

```
npm run cli -- deck <brief.json> --out <deck.pptx> [--brand <brand.json>]
npm run cli -- decompose <deck.pptx> --out <folder>
npm run cli -- plan <folder> --preview
```

`deck` needs no network, no key and no other program. It writes two files: the deck, and `deck-facts.json` beside it. Write the deck into the folder you give to `decompose` (`--out <folder>/deck.pptx`), so that `plan` finds the record. The folder must exist; earlier files with the same names are replaced. Use one folder per deck, because the second file always has the same name.

The exit code is 0 when both files were written, 1 when the brief, the brand or the output cannot be used, and 2 for bad usage. A refused brief writes nothing, and each problem is printed as one sentence with a code.

## The brief

`title`, an optional `subtitle`, 1 to 200 `facts` and 1 to 20 `slides`. The subtitle is shown on the first title slide; a brief with a subtitle and no title slide is refused. The title is stored in the file's properties and is not shown on a slide.

A fact has an `id` (`f` and then 1 to 32 lower-case letters, digits or `_`), a `statement` (up to 300 characters), an optional `value` and a `source`:

| `kind` | Fields |
| --- | --- |
| `git_commit` | `sha`, optional `summary` |
| `pull_request` | `number`, `state` (`open`, `merged` or `closed`), `head_sha`, optional `title` |
| `test_run` | `command`, `passed`, `failed`, `commit` |
| `file` | `path` (relative, no `..`), optional `commit`, optional `lines` (`[first, last]`) |
| `document` | `name`, optional `locator` |
| `statement` | `by`: a person said so, and code cannot check it again |

The command records sources; it does not check that they are true. Facts may use any script and emoji, including the invisible joiners and direction marks those need; the command prints such marks as escapes. Control characters, and marks that reverse the order of text, are refused everywhere.

| Slide `kind` | Fields besides `heading` (up to 70 characters) |
| --- | --- |
| `title` | optional `kicker` (a short line above the heading, up to 40 characters) |
| `points` | optional `kicker`, 1 to 3 `points`, each with `text` (up to 90 characters) and `fact_ids` |
| `chart` | optional `kicker`, `chart`: 2 to 6 `categories` (up to 30 characters) and as many `values` (zero or more), optional `unit`, `fact_ids` |
| `code` | optional `kicker`, `code`: `text` (up to 12 lines of 80 columns, no tabs), optional `language`, `fact_ids` |
| `closing` | optional `points` |

Every point, chart and code block must cite at least one fact. Headings, kickers and the subtitle cite none, so keep claims out of them or repeat the claim in a point.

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
- `font_family` is one of Liberation Sans (the default), Arial, Carlito, Calibri or Inter. Only these are measured, so only for these can the command tell whether a text fits. The font must be installed where the slide pictures are made.
- `logo` is a PNG of at most 1 MB and 4000 pixels a side, inside the brand file's folder and not a symbolic link. It is drawn at the top right of every slide.

## Which fact backs which thing on a slide

`deck-facts.json` holds the sha256 of the brief and of the deck, the facts, and one entry per text on a slide: `slide_index`, `shape_id`, `role`, `text` and `fact_ids`. After `decompose`, `linkFactsToDeck(deck, deckFacts)` in `apps/media-executor/src/deck-writer/deck-facts.ts` returns the fact ids of every element in `deck.json`.

It matches on the shape id stored in the file, which `decompose` reports as `source_ref.shape_id`. It never guesses from the text. If the deck was edited or saved again after it was written, the link is refused with the reasons: change the brief and run `deck` again instead of editing the deck. A record that cites a fact it does not define, or defines one twice, is refused too.

When the folder of `deck.json` holds a record that matches it, `plan` offers the texts that cite a fact to the narration as evidence, however small they are: each point, chart value, chart category and code block. `evidence_refs` in `plan.json` then lead back to the facts. Two small labels are left out, although the record lists their facts: a chart's unit and a code block's language. They are not offered as evidence, and the camera does not stop at them.

A chart's values and categories are evidence, not camera stops: the camera shows the whole slide while the narration speaks about the chart. When `plan` sets a scene's word limit and the length of the video, all of them together count as one element. When the record does not match, `plan` prints one sentence saying that it was ignored and why, and plans as it does for any other deck.

What does not work yet:

- Headings, kickers and the subtitle carry no fact ids. A title slide therefore shows no fact. Its heading can still be cited when it runs to about three lines, because `plan` offers any text that large as evidence; that evidence leads to no fact.
- `plan` makes facts citable; it does not make the narration cite all of them, and it does not check the facts themselves.
- `plan.json` holds evidence ids, not fact ids. No command prints the whole chain from a sentence to its sources yet.
- Because a chart's unit is not offered as evidence, the narration may give a value without its unit. Name the unit in a point when it must be said.

The link cannot notice that somebody changed a fact's wording, or removed a citation, inside `deck-facts.json` itself. For that, compare its `brief_sha256` with the sha256 of the brief.

## Limits

- The files were read with LibreOffice 24.2 only. They have not been opened in PowerPoint or Keynote.
- The same brief and brand give a byte-identical deck on the same Node version. Another version's zlib may compress differently.
