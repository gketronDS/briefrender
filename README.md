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
