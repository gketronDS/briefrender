# briefrender
Open-source pipeline that turns data into professional-quality narrated videos.

briefrender turns slide decks, PDFs, and Jupyter notebooks into short narrated explainer videos. It breaks your source into its component parts, writes narration grounded in a holistic understanding of your content, and renders a video that breifs the viewer on the content. Built as a clean pipeline with swappable stages to increase reliability, as well as minimize rendering and LLM costs: decompose -> annotate -> plan -> render. Self-hostable with Docker, or use hosted cloud. 

## Example scene demo (local, sample data only)

Needs Node 22+ and ffmpeg. Run `npm run demo:sample` (writes a git-ignored labeled test clip), then `npm run demo:scene` and open http://localhost:4173/scene. `npm run test:demo` runs the checks and `npm run typecheck` type-checks the TypeScript (Node 22.18+ runs `.ts` directly; run `npm install` once for the type checker). On /scene, **Try source behavior** opens a controlled test app with seeded Viewer/Editor roles; the server records each attempt for the current run. Set `DEMO_FAULT=settings` to inject an app failure. The example video and its accompanying sample text are fixtures.

Keep a workspace attempt, then select **Prepare demonstration request** on `/scene`. Inspect the one-request Claude payload and estimated batch cost, or save the preview locally. This step runs offline.

To submit, start the local server with `ANTHROPIC_API_KEY` in its environment. Review the one-request estimate and click **Approve cost and submit to Claude**. Leave the scene open for automatic collection every 30 seconds, or reopen its submission URL to resume. The repo-local `.scene-batches.sqlite` holds the frozen request, receipt and decision across restarts. Launch from the same directory each time.

The test workspace runs on a separate loopback origin. For two independent processes, run `npm run demo:source` in one terminal. In a second PowerShell terminal, set `$env:DEMO_SOURCE_PORT = "4174"` and run `npm run demo:scene`. On macOS/Linux use `DEMO_SOURCE_PORT=4174 npm run demo:scene`. **Try source behavior** opens the source, and **Back to scene** returns to Briefrender with the observation available to keep. With no source port configured, the scene starts an isolated fixture on a free port.

## Checks on every pull request

GitHub runs `.github/workflows/ci.yml` on every pull request and on pushes to `main`. It runs on Node 22.18.0 (the oldest version `package.json` allows) and Node 24. Each run installs LibreOffice, poppler and fonts (the slide-picture tests need them) and FFmpeg (the video export tests need it), then runs `npm ci`, the typecheck and the tests. A test script such as `test:pipeline` or `test:web` runs only on branches that have it. The workflow uses no secrets and has read-only access, so it is safe for pull requests from forks: a fork's run gets a read-only token and no secrets, and this workflow uses none.

To run the same checks on your machine (install LibreOffice, poppler and FFmpeg first; the slide-picture and video export tests need them):

```
npm ci && npm run typecheck && npm run --if-present test:pipeline && npm run --if-present test:web && npm run test:demo
```

## Run it on a server (prepared, not in use yet)

[The app's Docker image](docs/app-image.md) holds the app and every program it needs. [Staging on AWS](docs/aws-staging.md) describes the Terraform files for a small server, a database, private storage and workers that exist only while they work. Nothing has been created with them yet. On your own computer you need neither.

[Background jobs](docs/background-jobs.md) describes how long work goes on after a page is closed or a program stops, without paying twice for an AI request. You can use them from the command line; the app does not use them yet.

## Replay the reviewed FAC-103 batch

Use Node 22.18+ and run `npm ci`. Extract `preview.json` from [preview run 46117830674](https://github.com/gketronDS/briefrender/actions/runs/46117830674) and `results.json` from the [collected scorecard](https://github.com/gketronDS/briefrender/actions/runs/46752888175) for batch `msgbatch_01NacvSDPHcQoSYWbN2dQKPe`. The replay checks both files against their reviewed SHA-256 digests.

Run `npm run demo:scene -- /path/to/preview.json /path/to/results.json` and open <http://localhost:4173/scene#batch-replay>. Choose the proposal, the evidence request or the deliberate mismatch. Expand the details to inspect the stored request and trial IDs. Replay uses the downloaded replies and needs no API key.

## Start from a link or a file

```
npm run cli -- take <link or file> --out <new folder> [--whole-folder] [--isolated]
```

This reads a public web page, a file on GitHub, or a Word, Markdown, text, PDF, PowerPoint or notebook file into a new folder, without AI and at no cost. [Start from a link or a file](docs/links-and-files.md) says what it accepts and how it opens a link safely. With `--isolated` it opens the file only inside a [container](docs/untrusted-files.md).

## Start from a brief (no deck needed)

```
npm run cli -- brief <brief.json> --out <folder> [--brand <brand.json>]
```

If you have no deck, write a brief instead: a JSON file of facts, each with its source, and the slides that use them. This command turns it into a job folder that `plan` and `render` read, in the place of `decompose`. No `.pptx` is made at any point: the slides are drawn when the video is rendered, and the narration can cite the facts. It needs no key and no network. See [From a brief to a video](docs/brief-to-deck.md).

A slide can show a picture of an app beside the code behind it. `npm run cli -- code <source folder>` lists the files that can be shown and leaves out those that may hold secrets; with `--pick <file>:<first>-<last>` it copies those lines, as text, into the form a brief takes. See [Code beside the app](docs/code-beside-the-app.md).

## Gather what explains a repository (optional)

```
npm run cli -- read github <owner>/<repo> --out <folder> [--ref <branch, tag or commit>] [--path <folder in the repository>]
```

This copies the passages that say what a project does, for whom, what its main parts are and how it is used into `source.json`, each with its file, commit and lines. It also says what it could not find. It only reads from GitHub, uses no model and never runs anything it reads. See [Reading a repository](docs/reading-a-repository.md).

## Turn a source into a short story (optional)

```
npm run cli -- story <folder> --audience client|public|executive --outcome "<text>" (--preview | --stand-in | --confirm-cost <digest>)
```

This reads the folder's `deck.json` (or `source.json`) and proposes about six points for one kind of viewer, each with the words of the source that support it. You reword or remove points, then approve the story with `--approve`, which writes `brief.json`. Writing the story is a paid AI step: `--preview` shows the price and sends nothing, and `--stand-in` tries it for free with copied sentences. See [A story from any source](docs/story-from-a-source.md).

## Collect what a GitHub repository delivered (optional)

```
npm run cli -- collect github <owner>/<repo> --out <folder> [--since <date>] [--until <date>] [--pulls <n,n,...>]
```

This writes a repository's pull requests to `repository-evidence.json`, with the state of each: merged or not, whether its checks passed, and for a merged one whether it was released or reverted since. It only reads from GitHub. The next two sections use it: `draft` makes a brief from it, and `facts` compares a brief with it. A public repository needs no token, but without one GitHub allows few requests. See [Collecting from GitHub](docs/collecting-from-github.md).

## Draft a client update from that record (optional)

```
npm run cli -- draft <folder> [--replace]
```

This turns the folder's `repository-evidence.json` into `brief.json`: what changed, what is not finished, and what the automatic checks said. Every point cites a fact from the record. It uses no model, no key and no network. The changes are named by their pull request titles, so read the brief, and change its words where a client would not understand them, before `brief` makes the slides. It does not write over a `brief.json` that you changed, unless you add `--replace`. See [A client update from a repository](docs/client-update.md).

## Compare a brief's facts with that record (optional)

```
npm run cli -- facts <folder>
```

When `brief` and `collect` have both written into the folder, this compares the two: the facts in `deck.json`, what the brief says, with `repository-evidence.json`, what GitHub said. It prints a line for every fact and a result, and writes `facts-check.json`. It exits with 0 when at least one fact agrees or is consistent with the record, none differs, and every fact that cites a pull request agrees. That does not mean that every fact was confirmed: facts of other kinds that could not be compared are only counted, so read the result line. It uses no model, no key and no network, and it does not read the wording of a fact, only its source. See [Facts against the record](docs/facts-against-the-record.md).

## Decompose a deck (pipeline step 1)

This turns a PowerPoint deck (`.pptx`) into a `deck.json` file that lists its slides and the pictures, charts, tables and text on them. It also reads PDFs and saved Jupyter notebooks (whose code is never run): see [From a PDF or a notebook to a video](docs/pdfs-and-notebooks.md). The rest of this section is about PowerPoint decks.

You need Node 22.18+ (run `npm ci` once). For the slide pictures you also need LibreOffice (the `soffice` program) and poppler (the `pdftoppm` program; the package is `poppler-utils` on Debian and Ubuntu, `poppler` on Homebrew). Without them the deck is still read, only the slide pictures are missing. This step was tested with LibreOffice 24.2 and pdftoppm 24.02. Temporary files go to the folder that `TMPDIR` names, so `/tmp` may be read-only; LibreOffice still needs `/tmp` or `/var/tmp` to be writable for a socket it makes at start. Fonts installed for one user are used too (on Linux: `~/.fonts`, `~/.local/share/fonts` and the settings in `~/.config/fontconfig`; a folder that those settings name with `~` is not found, because `~` is then the home folder made for the run).

```
npm run cli -- decompose <deck.pptx | file.pdf | notebook.ipynb> --out path/to/output-folder [--skip-slide-images] [--isolated]
```

The output folder holds `deck.json` and an `assets/` folder with the pictures taken out of the deck and one 1920-pixel-wide PNG per slide. Files are named by their content, so slides that look exactly alike share one picture file. A deck that cannot be read leaves no output folder behind (a folder that already existed keeps what it held, including an earlier `deck.json`). Running again into the same folder overwrites `deck.json`, writes this deck's pictures again (so a picture that was changed or emptied is repaired) and keeps the other pictures from earlier runs. Pictures are never written through an `assets` link that leads out of the output folder; the command exits 1 instead.

The command exits with 0 when it wrote the output, 1 when the deck or the output could not be read or written, and 2 for bad usage or a file that is none of the three kinds. A damaged zip named `.pptx` exits with 1.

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

The other shapes keep their ids (`el_<slide>_<shape number>`) and their order. These problems still refuse the whole deck, with exit code 1: a file that is not a zip or is damaged, a deck or part that is too large (including a chart, or the deck's charts together, with more than 1,048,576 data points), a presentation, slide or notes part that cannot be parsed, a slide with no shape list, a presentation with no readable slides, and unreadable speaker notes. A chart part, or the slide layout or master that a placeholder takes its position from, that cannot be parsed or is missing does not refuse the deck: the shapes that need it are skipped, one record each.

### For a deck you do not trust, use `--isolated`

With `--isolated` the deck is opened only inside a throwaway Docker container with no network, no keys and none of your files. It needs Docker and the app image; see [docs/untrusted-files.md](docs/untrusted-files.md). Without it, only use decks you trust, for the reasons below.

Nothing named inside the deck reaches a command line, but LibreOffice opens the deck as it is. A deck's own content, such as a picture linked to a file instead of embedded, can make LibreOffice read local files from this machine into the slide pictures, and possibly reach the network. LibreOffice is started with links to outside content blocked and macros turned off, which narrows this but does not remove it. LibreOffice and pdftoppm are started with only `PATH`, `TMPDIR` and a home folder of their own, not with the environment the command was started with, so a key in that environment is not handed to them. It is still not out of reach: they run as the same user, and on Linux such a program can normally read the environment of the command that started it from `/proc`. Do not have a key set when you run `decompose` on a deck you do not trust. Text from the deck that the command prints (skip reasons, refusal messages) has its control characters shown as `\uXXXX`, so a deck cannot colour the terminal or add lines of its own. A run of spaces in a skip reason is printed as one space, so that padding cannot push the rest onto a new line of the terminal. Without `--isolated` this step is not a sandbox.

### Checks

```
npm run typecheck
npm run test:pipeline
```

The tests need both `soffice` and `pdftoppm` installed: the slide-picture tests run the real programs and are not allowed to skip.

`npm run evaluate -- plan-first-ten --stand-in` plans ten made-up briefs for free and checks each plan against what the case expects. See [Test datasets](docs/test-datasets.md).

[The fixture decks README](apps/media-executor/fixtures/decks/README.md) has three lists: the quirks of the earlier Python version that this step copies instead of fixing, the places where it differs from that version, and its known limits.

If you have no deck yet, write a brief instead: a JSON file of facts and slides. The `brief` command makes `deck.json` from it, with no PowerPoint file. See [From a brief to a video](docs/brief-to-deck.md).

## Plan a video (pipeline step 2)

This turns the `deck.json` that step 1 wrote into `plan.json`: the scenes of the video, each with its narration, duration and camera move. It asks Claude models for the outline and the narration, so a real run costs money. There is a free stand-in to try everything first, and every paid run must be previewed and then confirmed.

```
npm run cli -- plan <folder> (--preview | --stand-in | --confirm-cost <digest>) [--replace]
    [--annotate-model <id>] [--outline-model <id>] [--narration-model <id>]
```

`<folder>` is the folder step 1 wrote. The command reads `deck.json` from it and writes `plan.json`, `plan-written.json`, `plan-cost.json`, `plan-cost-history.jsonl` (real runs only) and the reply cache `model-replies/` into it, so the plan's paths to the deck's pictures stay valid. The plan id is `plan_<deck id>`.

Each run is tracked (models, tokens, cost, times; not the deck's text) on a [Langfuse](https://langfuse.com) server of your own, or saved in a storage you name, and goes nowhere else. Until you set one up, nothing is recorded. Turn it off with `npm run cli -- tracking off`: one choice for every run that uses the same home folder (`HOME`, or `XDG_CONFIG_HOME`); see [docs/tracing-with-langfuse.md](docs/tracing-with-langfuse.md).

### The three modes

Preview: count the requests, estimate the cost and print the digest. It sends nothing and writes nothing, and it needs no key.

```
npm run cli -- plan path/to/output-folder --preview
```

Free stand-in: write a complete `plan.json` without a model, a key or the network. Its outline and narration are mechanical (one scene per slide, sentences that repeat the slide's text without the characters the captions cannot draw, and no words for a slide with no text to cite; at least one slide is narrated when any slide has text to cite) and the plan's notes say `Written by the free stand-in, not by a model.` Use it to check that a deck goes through and to work on later steps for free.

```
npm run cli -- plan path/to/output-folder --stand-in
```

Real run: needs `ANTHROPIC_API_KEY` in the environment and the digest that the preview printed for the same deck and settings. The preview's last two lines give the exact command to run.

```
npm run cli -- plan path/to/output-folder --confirm-cost <digest from the preview>
```

A real run prints a line as each step finishes, the plan's scene count and length, where it wrote `plan.json`, and a cost table per stage with the total spent and the most that was approved.


### Which model each stage uses

| Stage | Default model | Reply limit | Why |
| --- | --- | --- | --- |
| annotate | `claude-haiku-5-5` | 256 tokens | one sentence restating a chart's or table's data: the smallest model is enough |
| outline | `claude-sonnet-5-5` | 4096 tokens | one call per video that decides the scenes and what each shows: judgment matters, the cost is small |
| narration | `claude-sonnet-5-5` | 2048 tokens | the words the viewer hears, which must cite only real evidence; Haiku is the first thing to try if this proves too dear |

Change a stage's model with `--annotate-model`, `--outline-model` or `--narration-model`. A model with no price in `apps/orchestrator/gateway/model-prices.ts` is refused, because its cost could not be bounded. The preview shows the model of every stage, a different model gives a different digest, and the run command the preview prints includes the flag.

### What the preview's two figures mean

- **Estimate** is what a typical run costs. It counts one token per 3 bytes of ordinary text and a typical reply length per stage. It is not Anthropic's own count.
- **At most** is the most the run can cost. It counts one token per byte, the widest characters, every reply at its full allowance and every scene's narration retried once.

A real run is stopped before it can pass "At most": a budget guard checks every request, before it is sent, against what is left of the approved count and cost. Narration requests depend on the outline's reply, so the preview cannot list them; it bounds them instead.

### Planning again after an edit

`plan` does not write over a `plan.json` that was changed since it was planned, for example with `edit`, in the script editor or in a text editor. It says so and sends nothing; the preview says it too. Use `update` to take a changed brief into that plan, plan in another folder to have both, or add `--replace` to lose the changes. `plan` recognizes its own plan by the fingerprint in `plan-written.json`. A plan from before this file existed is treated as changed. Anything under `fact_check` does not count as a change. If you change `plan.json` in a text editor while `plan` runs, your version stays and the new plan is not written.

### Approval, reruns and the reply cache

Each real run needs its own `--confirm-cost`. The digest covers the deck, the settings, the prompts, the reply formats, the requests that can be listed in advance and the ceiling, so a confirmation is for exactly what was previewed. A stand-in or real run is refused while LangSmith tracing is turned on (it would send the deck's text to LangSmith); a real run is also refused while `ANTHROPIC_CUSTOM_HEADERS` is set. The command also checks that the folder can be written before the first request.

Every reply is saved in `model-replies/`, so running again after a failure reuses the replies already received at no cost and asks only for what is missing. Running again is a new approval: it needs `--confirm-cost` again. A failed or interrupted run still writes `plan-cost.json`. `plan-cost.json` describes the latest run; every real run also adds its record as one line to `plan-cost-history.jsonl`, with its `outcome` (`ok`, `failed` or `interrupted`), so what an earlier run spent stays on record after a rerun. The saved replies contain the deck's text; treat the folder like the deck itself.

### The cost record

`plan-cost.json` and each history line give two figures. `total_cost_usd` adds up the calls whose cost is known. `counted_against_approval` (`requests_sent`, `requests_in_flight`, `cost_usd`) is what the budget guard counted: the known costs plus the whole ceiling of every request whose cost is not known, because it failed without a usage report or was still waiting for its reply. That second figure is never below what can be billed. It is `null` for the stand-in, which has no guard. When the two figures differ, the cost table printed at the end gains one line, `Counted against the approved limit: …`, rounded up.

Ctrl-C (SIGINT), SIGTERM or a closed terminal (SIGHUP) during a real run stops the run: no further request is sent, `plan-cost.json` and the history line are written with `outcome` `interrupted` from the calls finished so far and the guard's count, and `plan.json` is not written. The command prints where the record is and the usual cost lines. A reply still in flight is not waited for. A second Ctrl-C after that ends the process the usual way.

What is not recorded: a crash, a power loss or `kill -9` during a real run leaves no cost record for that run, because the record is written when the run ends. The replies already paid for are still in `model-replies/`, and the next run reuses them at no cost.

A spending limit set in the Anthropic console is the final stop behind all of this.

### Exit codes

0 when the plan was written (or the preview printed), 1 when the deck could not be read, was refused, the environment was refused, the digest did not match, or the run failed, and 2 for bad usage or a model with no price. An interrupted real run exits with 128 plus the signal's number: 130 for Ctrl-C (SIGINT), 143 for SIGTERM and 129 for SIGHUP.

### Known differences from the reference (step 2)

The Python reference is `aacc` `dev` at 6b93724. This step keeps its rules, constants and prompt text (each prompt's first version; to change one, see [Changing a prompt](docs/changing-a-prompt.md)), except:

- (a) No JSON-schema text is appended to prompts. Replies are requested as structured output (`output_config.format`, built from the reply's zod schema).
- (b) The model is configurable per stage.
- (c) Every call records its token usage and cost, in `plan-cost.json` (and, for real runs, `plan-cost-history.jsonl`).
- (d) Replies are cached on disk, keyed by a hash of the full request.
- (e) No fallback hides a failure: errors are typed, with a code and a plain sentence.
- (f) Deck text that looks like one of the prompt's own tags is neutralised, and a line break inside one evidence span is shown as a space (so are the line breaks `\x85`, `\u2028` and `\u2029`). Ids or kinds outside `[A-Za-z0-9_.:-]` refuse the deck, and so does a deck whose own id is outside them; evidence ids already in the deck are checked the same way, and an element whose id is a whole number is refused. Ids the model cites that do not exist are treated as data when they are repeated in the retry prompt: they are cleaned and cut to 100 characters (before tags are neutralised, so a few more where an id holds tags), where the reference repeats them as they came.
- (g) A chart whose categories, series or a series' values is present but not a list refuses the deck.
- (h) Scenes are narrated several at a time (`narrationConcurrency`, default 4), and all are allowed to finish before a failure is reported. The reference narrates one after another and stops at the first failure.
- (i) The reference's pinned-duration budget (`compute_scene_budgets`, the `target_duration` argument) is not ported. The reference's own production path never used it.
- (j) Each stage has its own reply limit here (the table above: 256, 4096 and 2048 tokens), where the reference uses 4096 for every call. A reply cut off at its limit fails the run. The reference would keep a cut-off annotation sentence; a cut-off outline or narration reply fails there too, as invalid JSON.
- (k) When the brief names a [viewer](docs/brief-to-deck.md), the outline and narration prompts end with words about who is watching and what they should be able to do afterwards. Without one nothing is added.

### Known reference quirks (step 2)

These are copied from the reference on purpose, so the plans match it exactly. Each one looks like a mistake; fixing it here would make the plans differ from the reference's, except the last, which changes nothing a user can see.

- **Chart axis titles never become evidence.** The reference reads axis labels from fields (`x_axis`, `y_axis`) that step 1 does not write; step 1 writes `axis_titles`. So narration cannot cite units such as "Revenue (€m)" from a .pptx chart.
- **Every .pptx chart is audited as missing its title and both axis labels.** The reference reads `title`, `x_axis` and `y_axis`; step 1 writes none of them (it writes `axis_titles`), so all three are always missing. Most charts are also audited as an uncommon chart type, because python-pptx names such as `COLUMN_CLUSTERED` or `LINE_MARKERS` are not in the reference's short list of generic types (`PIE`, `LINE` and `AREA` are in it). The audit summary in the chart's analysis shows these findings and the score is lowered to match.
- **A slide the outline neither places nor drops is folded into the last-listed scene that starts before it.** It joins the last-listed scene whose first slide comes before it (the first scene if none does), which with an out-of-order outline is not always the nearest one. Slides the outline drops are not folded. Positions are looked up by slide id, so a repeated id would use its last position; step 1 never repeats ids.
- **A deck with no slides at all gets the whole-number target video length 0 and 0 in the reference** (`derive_target_duration`), not 0.0. The outline prompt prints both the same way ("0"), so no plan differs; this entry is a note so nobody "fixes" the code that mirrors it.

The 400-character cut on the analysis digest is another copied reference behaviour; it is listed under "Known limits" below.

### Known limits (step 2)

- Token counts are estimates, not Anthropic's count.
- No prompt caching yet: the reference never sends the same deck context twice (the outline call sees the deck once, each narration call sees only its scene, and the shared narration prefix is about 350 tokens), so a cache breakpoint would cost the write premium and save nothing.
- Chart one-line summaries are requested as the reference does, although the 400-character digest cut means the outline and narration prompts never show them for native charts.
- Prompts keep the reference's Python formatting (`{'x_axis': None, ...}`, `10.0`, evidence text `None` for a missing value).
- Pictures of charts are refused: reading them is not built yet.
- LangGraph is used only to run the steps in order and report progress.

## Look at a plan and edit it (optional)

```
npm run cli -- inspect <folder> [--json]
npm run cli -- edit <folder> --ops <file.json> [--reassemble]
```

`inspect` lists the slides, elements, evidence and scenes in a job folder, and writes nothing. `edit` applies a list of changes to `plan.json`, all of them or none. With `--reassemble` it also works out the changed scenes' length and camera moves again. Neither calls a model. See [Edit a plan](docs/editing-a-plan.md).

## Update one changed fact (optional)

```
npm run cli -- update <folder> --brief <brief.json> [--words <file.json>] [--apply <digest>]
```

When a fact in the brief changes, this updates only the slides and scenes the change reaches. It first shows the old and new words and a digest, and writes nothing; with `--apply` and that digest it makes exactly that update. Other scenes, your own edits and their audio stay. It calls no model. It works for videos made from a brief. See [Update one changed fact](docs/updating-a-fact.md).

## Edit the script in a browser (optional)

```
npm run cli -- script <folder> [--port <n>]
```

This prints the address of a page on your own computer. The page shows each scene with its slide, words, sources, audio and fact check. You can change the words, save, check, practise with a teleprompter, record your own voice, and remake the voice; a paid voice first shows its highest cost and is sent only after a second click. See [the script editor](docs/script-editor.md).

## Open all your videos in a browser (optional)

```
npm run cli -- app [<videos folder>] [--port <n>] [--isolated]
```

This prints the address of a page on your own computer, by default `http://127.0.0.1:4181/`. It lists the videos in the folder, by default `briefrender-videos` in your home folder, opens each one in the script editor, and makes new ones: from a brief at once, and from a link, a PowerPoint, PDF, Word, notebook, text or web page file with a story that you approve first. See [the web app](docs/web-app.md).

## Try new versions on your Mac (optional)

```
npm run on -- [<videos folder>] [--branch <name>] [--port <n>]
npm run off
npm run try -- <folder> [--branch <name>] [--port <n>]
```

`on` starts everything in the background: PostgreSQL and, if you have set it up, Langfuse in Docker, and the page with your videos. `off` ends it and keeps the data. `try` runs the page alone, in the terminal. See [the steps](docs/try-on-your-mac.md).

`on` and `try` keep the page at the newest version of `main` or of the branch fixes are pushed to: a pushed fix runs on your computer about 15 seconds later. With `--branch` they follow that branch alone. They run what is pushed without asking, so read [who can put code on your Mac this way](docs/try-on-your-mac.md#who-can-put-code-on-your-mac-this-way) first.

## Save a project (optional)

```
npm run cli -- project create <folder> [--name <name>] [--original <deck.pptx>]
npm run cli -- project save <folder>
npm run cli -- project open <project-id> --out <folder> [--with-original]
```

These keep a job folder, with every version you save, in a PostgreSQL database on your own computer, and write it back into a folder. Only these and the `job` commands need the database. The voice is kept too, with every clip you paid for. The video is not kept yet. See [Save a project](docs/saved-projects.md).

```
npm run cli -- job work
npm run cli -- job plan <project-id> --stand-in
npm run cli -- job follow <project-id>
```

These write the plan of a saved project in the background, with a worker that you leave running. `--stand-in` is a free practice run; without it you see the price first. See [Background jobs](docs/background-jobs.md).

## Check the narration against the deck (optional)

```
npm run cli -- check <folder> [--strict]
```

This compares the narration in `plan.json` with the deck's evidence by matching words and numbers, prints what it found, and records the result in `plan.json` under `fact_check`. It calls no model. It does not prove that the narration is correct: many wrong sentences pass, and a good plan for a large table can fail. See [The fact check](docs/fact-check.md) for what it can and cannot find.

It is a word-matching check ported from the older pipeline, and it does not compare the sentences of a scene that cites evidence. So on a plan whose scenes all cite evidence, and show no table or chart it can ask about, it compares nothing, says so and exits with 1. That is expected until the number audit is added.

## Give the video a voice (optional)

```
npm run cli -- voice <folder> --driver say|files|silence [--voice <name>]
npm run cli -- voice <folder> --driver elevenlabs --voice <voice id> [--model <id>] [--confirm-cost <digest>]
```

This makes one audio file per scene with the `say` program of macOS, takes your own recordings (`files`; the [script editor](docs/script-editor.md#record-your-voice) can make them), or writes silence to try the audio path. It records them in `voice.json`, and `render` then times the scenes from the audio and adds it to the video. Those three make no network call and cost nothing. `elevenlabs` makes the voice with ElevenLabs, which costs money: without `--confirm-cost` it only shows what would be sent and what it would cost, and the captions follow the words as they are spoken. See [A voice for the video](docs/voice.md).

## Render a video (pipeline step 3a)

This turns a folder holding step 1's `deck.json` (with slide pictures) and step 2's `plan.json` into a video. It makes no model call, and it costs nothing. It makes no network call either, unless the plan run was recorded and tracking is set up when you render: then it adds a few counts, and no text, on your own tracking server or in your trace storage, which can be a bucket (see [Tracking of plan runs](docs/tracing-with-langfuse.md#what-the-check-matched-and-how-much-was-changed)).

```
npm run cli -- render <folder> [--size 1080p|720p] [--no-burned-captions] [--watermark <text>] [--no-voice] [--isolated]
```

For example, from a deck to a video with the free stand-in plan:

```
npm run cli -- decompose path/to/deck.pptx --out path/to/job
npm run cli -- plan path/to/job --stand-in
npm run cli -- render path/to/job
```

It writes into the same folder, and never changes `deck.json`, `plan.json`, `voice.json` or `presenter.json`:

- `manifest.json`: everything the video shows, decided once in whole frames at 30 frames a second: each scene's first frame and frame count, its slide picture and where it sits in the frame, its camera segments (a start and an end view, in a straight line), and the caption cues with their exact line breaks and frames. The export reads only this file; the script editor's player shows the same manifest through the same frame function.
- `captions.vtt` and `captions.srt`: the same cues as sidecar files.
- `video.mp4`: H.264, `yuv420p`, bt709 colours in limited range (and tagged so), 30 frames a second, 1920x1080 (or 1280x720 with `--size 720p`), index at the front for web playback, with an AAC audio track when the folder has a `voice.json` (`--no-voice` leaves it out) and none otherwise. Made by exactly one FFmpeg run, then checked with ffprobe (frame count, size, rate, codec, pixel format, colour tags) before it is kept.
- `render-report.json`: the FFmpeg version and build configuration, the encoder and its settings, frames, length, wall-clock time and file size.

Captions are cut from each scene's narration: at most 2 lines a cue, at most 42 characters and 35 em (measured with the font) a line, breaks between words, and a line that ends a sentence ends its cue. A word too long for one line is cut at the line's limit and continues on the next line, with no hyphen. Cues share the scene's frames by word count and fill it exactly; a scene with no narration has no captions. Captions are burned into the picture by default, because a video may have no sound; `--no-burned-captions` keeps them in the sidecar files only. `--watermark <text>` draws the text in the bottom-right corner, in the bottom margin below the caption band, so the watermark never covers a caption.

A slide made from a brief has no picture. FFmpeg draws it from the instructions in `manifest.json`, with the committed fonts.

Captions and the watermark use one committed font, Inter SemiBold (SIL Open Font License; see `packages/render/fonts/README.md`). There is no fallback font: drawn text with a character Inter lacks (an emoji, CJK) is refused, naming the characters (the first 10, then how many more). With `--no-burned-captions` the narration is not drawn, so it is not checked.

You need FFmpeg 6.1 or later (`ffmpeg` and `ffprobe` on PATH) built with `libx264` and the filters `scale`, `pad`, `setsar`, `format`, `setparams`, `perspective`, `loop`, `settb`, `setpts`, `fps`, `trim`, `concat`, `drawbox`, `drawtext`, `color` and `overlay` (`sudo apt-get install ffmpeg`; on a Mac `brew install ffmpeg@6` and [put it on your PATH](docs/try-on-your-mac.md#set-up-once), because plain `brew install ffmpeg` no longer has `drawtext`). A video with sound also needs the `aac` encoder and the filters `anullsrc`, `aresample`, `aformat`, `asetpts`, `apad` and `atrim`. A video that shows the speaker's face also needs the filter `crop`. Nothing else is used in its place: a missing tool, encoder or filter, or an FFmpeg older than 6.1, is reported by name. The tests that export video need FFmpeg too, and fail with a plain sentence when it is absent.

FFmpeg and ffprobe are started with `PATH` as their only environment variable, so a provider key set for the `plan` step is not handed to a program that reads the slide pictures. On Linux a program run by the same user can still normally read it from `/proc` while the command runs, so this lowers the risk and does not remove it.

### Exit codes and refusals

0 when the video was written, 1 when an input could not be read, the plan was refused, or the export failed, and 2 for bad usage. Ctrl-C (SIGINT), SIGTERM or a closed terminal (SIGHUP) stops FFmpeg, removes the temporary files and exits with 130, 143 or 129; the new manifest and caption files stay.

A refused plan prints `Cannot render: <n> problem(s) found. Nothing was written.` and one line per problem (the first 20, then how many more): a scene with no usable duration, a slide with no picture (run `decompose` with LibreOffice installed), a picture path that is not inside the folder or is a link out of it (the file is not read), a picture that is missing, not a PNG, 0 pixels wide or high, or changed since `decompose` (its sha256 is not the one in the deck; the brand's logo is checked the same way), a plan made from another deck, two scenes with the same id, characters the font cannot draw, a narration with more cues than its scene has frames, a watermark wider than its corner, or a video over the limits (60 scenes, 600 seconds, 1,000 camera segments). A failed export prints `Export failed: <reason>`, ending `No video was written.` (or `so it was not kept.` when the ffprobe check rejects the file); the new manifest and caption files stay, as they are correct without a video. A `video.mp4` and `render-report.json` from an earlier render are removed before the new manifest is put in place, so whatever fails, neither is left beside a manifest it does not match. A refused plan removes nothing.

### Known differences from the reference (step 3)

The Python reference is `aacc` `dev` at 6b93724.

- A slide that is not 16:9 is fitted and centred on `#1a1a2e`; the reference squashes it to 16:9.
- No flat-colour stand-in: a scene whose slide has no picture is refused; the reference draws the canvas colour.
- Render never changes `plan.json`; the reference overwrites durations and rescales moves from measured audio.
- Without a `voice.json` the video has no audio track; the reference adds silence.
- Captions exist (the reference has none): cut once by the compiler, burned in by default, also written as VTT and SRT.
- Watermark only on request (`--watermark <text>`), in the pinned font, in the bottom margin below the caption band, right-aligned to the side margin; the reference draws a fixed text with FFmpeg's default font on the free tier.
- One FFmpeg run per video: no per-scene `.ts` segments, no segment cache, no concat demuxer.
- The camera uses the reference's viewport and timeline rules exactly, but draws them with `perspective` to sub-pixel accuracy; `zoompan` rounds the window to whole input pixels (up to 7.5 px off at zoom 3.3 and 21.8 px at zoom 10, measured).
- Each scene is exactly its frame count; the reference cut each segment with `-t <seconds>`.
- Encoder settings are pinned (`veryfast`, crf 20, `stillimage`, `+faststart`, `-r 30`); the reference used libx264 defaults with `stillimage` into MPEG-TS.
- Picture paths must be plain relative paths whose real path is inside the job folder; the reference falls back to finding a file by content hash.
- The video is `video.mp4` in the job folder (the reference: `output.mp4`), with `manifest.json`, `captions.vtt`, `captions.srt` and `render-report.json` beside it.

### Known limits (step 3a)

- libx264 is GPL, and codec patents are a separate open question. Which FFmpeg build and codec the hosted service uses is the owner's decision before deploy.
- FFmpeg kerns when it draws but lines are broken by unkerned widths, so a drawn line is up to 3.4 % narrower than measured (on the safe side).
- The camera relies on `perspective` counting frames from 1. The marker export test pins this, so a new FFmpeg version must pass that test before it is used. On FFmpeg 7 and later the filter graph file is passed with `-/filter_complex`; this was tested only on FFmpeg 6.1.1. Builds from git (`n7.1.1`, `N-…`, or a version with `git` in it) count as 7 or later, and an FFmpeg whose version cannot be read is refused by name rather than guessed.
- Memory grows with the number of scenes, not with the camera steps: at 1080p FFmpeg peaks at 0.8 GB for a 3-minute video of 10 scenes and 100 camera steps, and at 3.0 GB for the most scenes allowed (60, with 960 steps), before captions. A scene that shows the speaker's face adds about 30 MB.
- Every drawn caption line is a filter, so long videos with many cues are slower: a 300 s video with 542 drawn lines took 94 s at 720p on 2 cores.
- The picture seen through the caption band has the right brightness but almost no colour: FFmpeg 6.1's `drawbox` applies the band's opacity four times to the colour part of a `yuv420p` picture (measured: green 0,160,80 under the 75 % black band shows as gray 28,30,27 instead of 0,40,20).
- A render that is killed outright (`kill -9`, a crash) can leave FFmpeg running, a `.video.mp4.<hex>.partial` file or files such as `manifest.json.<hex>.tmp` in the job folder, which the next render removes, and a temporary folder holding the filter graph and the narration text files in the system's temporary directory.
