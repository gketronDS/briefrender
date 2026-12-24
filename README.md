# briefrender
Open-source pipeline that turns data into professional-quality narrated videos.

briefrender turns slide decks, PDFs, and Jupyter notebooks into short narrated explainer videos. It breaks your source into its component parts, writes narration grounded in a holistic understanding of your content, and renders a video that breifs the viewer on the content. Built as a clean pipeline with swappable stages to increase reliability, as well as minimize rendering and LLM costs: decompose -> annotate -> plan -> render. Self-hostable with Docker, or use hosted cloud. 

## Example scene demo (local, sample data only)

Needs Node 22+ and ffmpeg. Run `npm run demo:sample` (writes a git-ignored labeled test clip), then `npm run demo:scene` and open http://localhost:4173/scene. `npm run test:demo` runs the checks and `npm run typecheck` type-checks the TypeScript (Node 22.18+ runs `.ts` directly; run `npm install` once for the type checker). On /scene, **Try source behavior** opens a controlled test app with seeded Viewer/Editor roles; the server records each attempt for the current run. Set `DEMO_FAULT=settings` to inject an app failure. The example video and its accompanying sample text are fixtures.

Keep a workspace attempt, then select **Prepare demonstration request** on `/scene`. Inspect the one-request Claude payload and estimated batch cost, or save the preview locally. This step runs offline.

To submit, start the local server with `ANTHROPIC_API_KEY` in its environment. Review the one-request estimate and click **Approve cost and submit to Claude**. Leave the scene open for automatic collection every 30 seconds, or reopen its submission URL to resume. The repo-local `.scene-batches.sqlite` holds the frozen request, receipt and decision across restarts. Launch from the same directory each time.

The test workspace runs on a separate loopback origin. For two independent processes, run `npm run demo:source` in one terminal. In a second PowerShell terminal, set `$env:DEMO_SOURCE_PORT = "4174"` and run `npm run demo:scene`. On macOS/Linux use `DEMO_SOURCE_PORT=4174 npm run demo:scene`. **Try source behavior** opens the source, and **Back to scene** returns to Briefrender with the observation available to keep. With no source port configured, the scene starts an isolated fixture on a free port.

## Checks on every pull request

GitHub runs `.github/workflows/ci.yml` on every pull request and on pushes to `main`. It runs on Node 22.18.0 (the oldest version `package.json` allows) and Node 24. Each run installs LibreOffice, poppler and a font (the slide-picture tests need them), then runs `npm ci`, the typecheck and the tests. A test script such as `test:pipeline` or `test:web` runs only on branches that have it. The workflow uses no secrets and has read-only access, so it is safe for pull requests from forks: a fork's run gets a read-only token and no secrets, and this workflow uses none.

To run the same checks on your machine (install LibreOffice and poppler first if the slide-picture tests need them):

```
npm ci && npm run typecheck && npm run --if-present test:pipeline && npm run --if-present test:web && npm run test:demo
```

## Replay the reviewed FAC-103 batch

Use Node 22.18+ and run `npm ci`. Extract `preview.json` from [preview run 46117830674](https://github.com/gketronDS/briefrender/actions/runs/46117830674) and `results.json` from the [collected scorecard](https://github.com/gketronDS/briefrender/actions/runs/46752888175) for batch `msgbatch_01NacvSDPHcQoSYWbN2dQKPe`. The replay checks both files against their reviewed SHA-256 digests.

Run `npm run demo:scene -- /path/to/preview.json /path/to/results.json` and open <http://localhost:4173/scene#batch-replay>. Choose the proposal, the evidence request or the deliberate mismatch. Expand the details to inspect the stored request and trial IDs. Replay uses the downloaded replies and needs no API key.

## Decompose a deck (pipeline step 1)

This turns a PowerPoint deck (`.pptx`) into a `deck.json` file that lists its slides and the pictures, charts, tables and text on them. Only `.pptx` files work for now.

You need Node 22.18+ (run `npm ci` once). For the slide pictures you also need LibreOffice (the `soffice` program) and poppler (the `pdftoppm` program; the package is `poppler-utils` on Debian and Ubuntu, `poppler` on Homebrew). Without them the deck is still read, only the slide pictures are missing. This step was tested with LibreOffice 24.2 and pdftoppm 24.02.

```
npm run cli -- decompose path/to/deck.pptx --out path/to/output-folder [--skip-slide-images]
```

The output folder holds `deck.json` and an `assets/` folder with the pictures taken out of the deck and one 1920-pixel-wide PNG per slide. Files are named by their content, so slides that look exactly alike share one picture file. A deck that cannot be read leaves no output folder behind. Running again into the same folder overwrites `deck.json` and keeps the pictures from earlier runs.

The command exits with 0 when it wrote the output, 1 when the deck or the output could not be read or written, and 2 for bad usage or a file that is not a `.pptx`.

The command prints three lines. The first says how many slides and elements it found, the second where it wrote `deck.json`, and the third is one of:

- `Slide images: rendered <n> at <w>x<h>`: one picture per slide was written, and each slide in `deck.json` points to its picture.
- `Slide images: skipped`: you passed `--skip-slide-images`, so no slide pictures were made.
- `Slide images: unavailable (<reason>): <detail>`: the slide pictures could not be made, for example because LibreOffice is not installed. `deck.json` is still written, with no slide pictures, and the command still succeeds.

### A shape that cannot be read is left out

If one shape on a slide cannot be understood (for example ink, a chart type that is not supported, or a picture linked instead of embedded), the rest of the deck is still read. The shape is left out of `deck.json` and listed in `source.skipped_shapes` (`slide`, `shape_index`, `code`, `reason`); the key is absent when nothing was skipped. The command then prints, after the three lines above, one more line (`Skipped 1 shape:`, or `Skipped N shapes:` for more) and one indented line per shape, and still exits with 0:

```
Skipped 1 shape:
  slide 2 shape 1: ink (p:contentPart) is not supported
```

The other shapes keep their ids (`el_<slide>_<shape number>`) and their order. These problems still refuse the whole deck, with exit code 1: a file that is not a zip or is damaged, a deck or part that is too large (including a chart, or the deck's charts together, with more than 1,048,576 data points), a part that cannot be parsed, a slide with no shape list, a presentation with no readable slides, and unreadable speaker notes.

### Only use it on decks you trust, for now

Nothing named inside the deck reaches a command line, but LibreOffice opens the deck as it is. A deck's own content, such as a picture linked to a file instead of embedded, can make LibreOffice read local files from this machine into the slide pictures, and possibly reach the network. LibreOffice is started with links to outside content blocked, which narrows this but does not remove it. This step is not a sandbox; putting one around LibreOffice belongs to a later step.

### Checks

```
npm run typecheck
npm run test:pipeline
```

The tests need both `soffice` and `pdftoppm` installed: the slide-picture tests run the real programs and are not allowed to skip.

[The fixture decks README](apps/media-executor/fixtures/decks/README.md) has three lists: the quirks of the earlier Python version that this step copies instead of fixing, the places where it differs from that version, and its known limits.
