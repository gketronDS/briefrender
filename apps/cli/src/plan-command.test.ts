// These tests run the `plan` command in this process, with an environment written in the
// test and a fake fetch that answers from the recorded reference run. Nothing here can
// reach a model provider: the fake never calls the real fetch, and the key is not real.
import assert from 'node:assert/strict';
import { chmod, copyFile, link, mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { parseDeck } from '../../../packages/contracts/src/deck.ts';
import type { Deck } from '../../../packages/contracts/src/deck.ts';
import { parseVideoPlan, planNotes } from '../../../packages/contracts/src/video-plan.ts';
import { FIXTURE_DECKS_DIR } from '../../media-executor/src/testing/fixture-decks.ts';
import { runDirector } from '../../orchestrator/director/director-graph.ts';
import { FREE_STAND_IN_NOTE } from '../../orchestrator/director/free-stand-in.ts';
import { defaultPlanSettings } from '../../orchestrator/director/plan-settings.ts';
import { previewPlanRun } from '../../orchestrator/director/preview.ts';
import { readInputDeck, readReferenceRun } from '../../orchestrator/director/testing/reference-runs.ts';
import type { ReferenceRun } from '../../orchestrator/director/testing/reference-runs.ts';
import { createAnthropicGateway } from '../../orchestrator/gateway/anthropic-gateway.ts';
import { withBudgetGuard } from '../../orchestrator/gateway/budget-guard.ts';
import { flushTracing } from '../../orchestrator/gateway/langfuse-setup.ts';
import { GatewayError } from '../../orchestrator/gateway/model-gateway.ts';
import { ceilingCostUsd } from '../../orchestrator/gateway/token-estimate.ts';
import type { MessagesRequestBody } from '../../orchestrator/gateway/model-gateway.ts';
import { createFakeAnthropicFetch } from '../../orchestrator/gateway/testing/fake-anthropic.ts';
import type { FakeAnswer } from '../../orchestrator/gateway/testing/fake-anthropic.ts';
import { MemoryTraceExporter } from '../../orchestrator/gateway/testing/memory-trace-exporter.ts';
import { runCheckCommand } from './check-command.ts';
import type { CliIo } from './cli.ts';
import { runPlanCommand } from './plan-command.ts';
import type { InterruptSignal, PlanEnvironment } from './plan-command.ts';

const TEST_KEY = 'test-key-not-real';
const KEY_ENV = { ANTHROPIC_API_KEY: TEST_KEY };

interface CapturedIo {
  io: CliIo;
  stdout: () => string;
  stderr: () => string;
}

function captureIo(): CapturedIo {
  let stdoutText = '';
  let stderrText = '';
  const io: CliIo = {
    stdout: { write: (text: string) => (stdoutText += text) },
    stderr: { write: (text: string) => (stderrText += text) },
  };
  return { io, stdout: () => stdoutText, stderr: () => stderrText };
}

// Gives the test a fresh folder holding the charts deck.json, as step 1 would have written it.
async function withDeckFolder(run: (folder: string, deck: Deck) => Promise<void>): Promise<void> {
  const folder = await mkdtemp(join(tmpdir(), 'briefrender-plan-'));
  try {
    await copyFile(join(FIXTURE_DECKS_DIR, 'charts.deck.json'), join(folder, 'deck.json'));
    const deck = parseDeck(JSON.parse(await readFile(join(folder, 'deck.json'), 'utf8')));
    await run(folder, deck);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

function promptOf(body: MessagesRequestBody): string {
  return body.messages[0].content[0].text;
}

// Answers each request with the reference's recorded reply to the same prompt.
function referenceAnswer(run: ReferenceRun, body: MessagesRequestBody): FakeAnswer {
  const call = run.calls.find((recorded) => recorded.prompt === promptOf(body));
  assert.ok(call !== undefined, 'the fake was asked something the reference never sent');
  const text = call.stage === 'annotate' ? (call.reply_text ?? '') : JSON.stringify(call.reply);
  return { text, usage: { input_tokens: 100, output_tokens: 20 } };
}

function referenceFetch(run: ReferenceRun, override?: (body: MessagesRequestBody) => FakeAnswer | null) {
  return createFakeAnthropicFetch((body) => override?.(body) ?? referenceAnswer(run, body));
}

// A fetch for runs that must send nothing: it fails the test if it is ever called.
const refusingFetch: typeof fetch = async () => {
  throw new Error('this test must not send any request');
};

function environment(env: Record<string, string>, fetchFunction: typeof fetch): PlanEnvironment {
  return { env, fetch: fetchFunction };
}

async function previewDigest(folder: string, extraArgs: string[] = []): Promise<string> {
  const captured = captureIo();
  const exitCode = await runPlanCommand(['plan', folder, '--preview', ...extraArgs], captured.io, environment({}, refusingFetch));
  assert.equal(exitCode, 0, captured.stderr());
  const digestLine = captured.stdout().split('\n').find((line) => line.startsWith('Digest: '));
  assert.ok(digestLine !== undefined, captured.stdout());
  return digestLine.slice('Digest: '.length);
}

interface CostFile {
  gateway: string;
  approved: { digest: string; max_requests: number; max_cost_usd: number } | null;
  stages: { stage: string; replies_from_cache: number; requests_sent: number }[];
  total_cost_usd: number;
  counted_against_approval: { requests_sent: number; requests_in_flight: number; cost_usd: number } | null;
  calls: { stage: string; label: string; outcome: string; usage_known: boolean; cost_usd: number; from_cache: boolean }[];
}

type HistoryLine = CostFile & { outcome: string };

async function readHistory(folder: string): Promise<HistoryLine[]> {
  const historyText = await readFile(join(folder, 'plan-cost-history.jsonl'), 'utf8');
  return historyText.trimEnd().split('\n').map((line) => JSON.parse(line) as HistoryLine);
}

const COUNTED_LINE_PATTERN = /^Counted against the approved limit: \$\d+\.\d{4} \(includes requests whose cost is not known\)$/m;

async function readCostFile(folder: string): Promise<CostFile> {
  return JSON.parse(await readFile(join(folder, 'plan-cost.json'), 'utf8')) as CostFile;
}

test('--preview prints the cost and the digest and writes nothing', async () => {
  await withDeckFolder(async (folder) => {
    const before = await readdir(folder);
    const { fetch, requests } = createFakeAnthropicFetch(() => ({ status: 500 }));
    const captured = captureIo();

    const exitCode = await runPlanCommand(['plan', folder, '--preview'], captured.io, environment(KEY_ENV, fetch));

    assert.equal(exitCode, 0, captured.stderr());
    assert.deepEqual(await readdir(folder), before);
    assert.equal(requests.length, 0);
    assert.ok(captured.stdout().includes('Nothing has been sent.'), captured.stdout());
    assert.match(captured.stdout(), /^Digest: [0-9a-f]{64}$/m);
  });
});

test('a real run without ANTHROPIC_API_KEY sends nothing', async () => {
  await withDeckFolder(async (folder) => {
    const digest = await previewDigest(folder);
    const { fetch, requests } = createFakeAnthropicFetch(() => ({ status: 500 }));
    const captured = captureIo();

    const exitCode = await runPlanCommand(['plan', folder, '--confirm-cost', digest], captured.io, environment({}, fetch));

    assert.equal(exitCode, 1);
    assert.equal(captured.stderr(), 'ANTHROPIC_API_KEY is not set. Nothing was sent.\n');
    assert.equal(requests.length, 0);
  });
});

test('a real run with a digest that does not match sends nothing', async () => {
  await withDeckFolder(async (folder) => {
    const digest = await previewDigest(folder);
    const otherDigest = digest.startsWith('0') ? `1${digest.slice(1)}` : `0${digest.slice(1)}`;
    for (const wrongDigest of [otherDigest, digest.slice(1)]) {
      const { fetch, requests } = createFakeAnthropicFetch(() => ({ status: 500 }));
      const captured = captureIo();

      const exitCode = await runPlanCommand(['plan', folder, '--confirm-cost', wrongDigest], captured.io, environment(KEY_ENV, fetch));

      assert.equal(exitCode, 1);
      assert.equal(
        captured.stderr(),
        'The cost confirmation does not match what this run would send. Nothing was sent. Run with --preview and confirm the digest it prints.\n',
      );
      assert.ok(!captured.stderr().includes(digest));
      assert.equal(requests.length, 0);
    }
  });
});

test('a real run with the previewed digest sends the previewed annotation requests and writes plan.json and plan-cost.json', async () => {
  await withDeckFolder(async (folder, deck) => {
    const run = await readReferenceRun('charts', 'standard');
    const preview = await previewPlanRun(deck, defaultPlanSettings(deck));
    const digest = await previewDigest(folder);
    assert.equal(digest, preview.digest);
    const { fetch, requests } = referenceFetch(run);
    const captured = captureIo();

    const exitCode = await runPlanCommand(['plan', folder, '--confirm-cost', digest], captured.io, environment(KEY_ENV, fetch));

    assert.equal(exitCode, 0, captured.stderr());
    assert.deepEqual(
      requests.slice(0, 7).map((request) => request.body),
      preview.knownRequests,
    );
    assert.equal(requests.length, 11);

    const plan = JSON.parse(await readFile(join(folder, 'plan.json'), 'utf8')) as unknown;
    const expectedPlan = { ...(run.video_plan as Record<string, unknown>), id: `plan_${deck.id}`, job_id: deck.id };
    assert.deepStrictEqual(plan, expectedPlan);

    const costFile = await readCostFile(folder);
    assert.equal(costFile.gateway, 'anthropic');
    assert.equal(costFile.approved?.digest, digest);
    const callsTotal = costFile.calls.reduce((sum, call) => sum + call.cost_usd, 0);
    assert.equal(costFile.total_cost_usd, callsTotal);
    assert.ok(costFile.total_cost_usd > 0);

    const stdout = captured.stdout();
    assert.ok(stdout.includes('Done: annotate\n'), stdout);
    assert.ok(stdout.includes(`Plan plan_${deck.id}: `), stdout);
    assert.ok(stdout.includes(`Wrote ${join(folder, 'plan.json')}\n`), stdout);
    assert.match(stdout, /^Total: \$\d+\.\d{4} \(approved at most \$\d+\.\d{4}\)$/m);
  });
});

test('a second real run is answered from the cache and costs nothing', async () => {
  await withDeckFolder(async (folder) => {
    const run = await readReferenceRun('charts', 'standard');
    const digest = await previewDigest(folder);
    const first = referenceFetch(run);
    assert.equal(await runPlanCommand(['plan', folder, '--confirm-cost', digest], captureIo().io, environment(KEY_ENV, first.fetch)), 0);

    const second = referenceFetch(run);
    const captured = captureIo();
    const exitCode = await runPlanCommand(['plan', folder, '--confirm-cost', digest], captured.io, environment(KEY_ENV, second.fetch));

    assert.equal(exitCode, 0, captured.stderr());
    assert.equal(second.requests.length, 0);
    const costFile = await readCostFile(folder);
    assert.equal(costFile.total_cost_usd, 0);
    for (const row of costFile.stages) {
      const stageCalls = costFile.calls.filter((call) => call.stage === row.stage);
      assert.equal(row.replies_from_cache, stageCalls.length, row.stage);
      assert.equal(row.requests_sent, 0, row.stage);
    }
  });
});

test('one failed narration call fails the run, records what was spent, and the next run asks only for that scene', async () => {
  await withDeckFolder(async (folder) => {
    const run = await readReferenceRun('charts', 'standard');
    // The reference narrates scn_01, scn_02, scn_03 in order: the second narration prompt is scn_02's.
    const narrationPrompts = run.calls.filter((call) => call.stage === 'narration').map((call) => call.prompt);
    const sceneTwoPrompt = narrationPrompts[1];
    let sceneTwoFailed = false;
    const failSceneTwoOnce = (body: MessagesRequestBody): FakeAnswer | null => {
      if (promptOf(body) === sceneTwoPrompt && !sceneTwoFailed) {
        sceneTwoFailed = true;
        return { status: 529 };
      }
      return null;
    };
    const digest = await previewDigest(folder);

    const first = referenceFetch(run, failSceneTwoOnce);
    const firstIo = captureIo();
    const firstExit = await runPlanCommand(['plan', folder, '--confirm-cost', digest], firstIo.io, environment(KEY_ENV, first.fetch));

    assert.equal(firstExit, 1);
    assert.ok(firstIo.stderr().startsWith('Plan failed: Narration for scene scn_02 failed'), firstIo.stderr());
    const costFile = await readCostFile(folder);
    assert.equal(costFile.calls.length, 11);
    assert.equal(costFile.calls.filter((call) => call.outcome === 'ok').length, 10);
    const failedCalls = costFile.calls.filter((call) => call.outcome === 'failed');
    assert.equal(failedCalls.length, 1);
    assert.equal(failedCalls[0]?.usage_known, false);
    assert.ok(firstIo.stdout().includes('1 failed request may have been billed; its cost is not included.'), firstIo.stdout());

    // Errors are shown as their message only: no key, no stack trace, no cause.
    for (const printed of [firstIo.stderr(), firstIo.stdout()]) {
      assert.ok(!printed.includes(TEST_KEY), printed);
      assert.ok(!printed.split('\n').some((line) => line.startsWith('    at ')), printed);
    }

    const second = referenceFetch(run);
    const secondIo = captureIo();
    const secondExit = await runPlanCommand(['plan', folder, '--confirm-cost', digest], secondIo.io, environment(KEY_ENV, second.fetch));

    assert.equal(secondExit, 0, secondIo.stderr());
    assert.equal(second.requests.length, 1);
    assert.equal(promptOf(second.requests[0]!.body), sceneTwoPrompt);

    // plan-cost.json now describes the second run only; the history keeps both runs, so
    // what the first, failed run spent is still on record.
    const historyText = await readFile(join(folder, 'plan-cost-history.jsonl'), 'utf8');
    const history = historyText.trimEnd().split('\n').map((line) => JSON.parse(line) as CostFile & { outcome: string });
    assert.deepEqual(
      history.map((entry) => entry.outcome),
      ['failed', 'ok'],
    );
    assert.equal(history[0]?.calls.length, 11);
    assert.ok((history[0]?.total_cost_usd ?? 0) > 0);
    assert.deepEqual(history[1], { ...(await readCostFile(folder)), outcome: 'ok' });
  });
});

test('the budget guard stops a run that needs more than was approved', async () => {
  const run = await readReferenceRun('charts', 'standard');
  const deck = parseDeck(JSON.parse(await readFile(join(FIXTURE_DECKS_DIR, 'charts.deck.json'), 'utf8')));
  const { fetch, requests } = referenceFetch(run);
  const anthropic = createAnthropicGateway({ apiKey: TEST_KEY, fetch, baseURL: 'http://127.0.0.1:9/fake' });
  const gateway = withBudgetGuard(anthropic, { maxRequests: 9, maxCostUsd: 1 });

  await assert.rejects(runDirector(deck, gateway, defaultPlanSettings(deck)), (error: unknown) => {
    assert.ok(error instanceof Error);
    // A narration failure is reported as the scene's PlanError, with the guard's error as its cause.
    const gatewayError = error instanceof GatewayError ? error : error.cause;
    assert.ok(gatewayError instanceof GatewayError, String(error));
    assert.equal(gatewayError.code, 'over_approved_budget');
    return true;
  });
  assert.equal(requests.length, 9);
});

test('--stand-in writes a labelled plan with no key and no network', async () => {
  await withDeckFolder(async (folder, deck) => {
    const captured = captureIo();

    const exitCode = await runPlanCommand(['plan', folder, '--stand-in'], captured.io, environment({}, refusingFetch));

    assert.equal(exitCode, 0, captured.stderr());
    const plan = parseVideoPlan(JSON.parse(await readFile(join(folder, 'plan.json'), 'utf8')));
    assert.ok(planNotes(plan).includes(FREE_STAND_IN_NOTE));
    assert.equal(plan.id, `plan_${deck.id}`);
    const costFile = await readCostFile(folder);
    assert.equal(costFile.gateway, 'free-stand-in');
    assert.equal(costFile.approved, null);
    assert.equal(costFile.total_cost_usd, 0);
    // The stand-in has no budget guard, so nothing was counted against an approval.
    assert.equal(costFile.counted_against_approval, null);
    assert.ok(captured.stdout().includes('not by a model'), captured.stdout());
    assert.ok(captured.stdout().includes('Cost: $0.0000'), captured.stdout());
  });
});

test('tracing turned on is refused', async () => {
  await withDeckFolder(async (folder) => {
    const digest = await previewDigest(folder);
    const env = { LANGSMITH_TRACING: 'true', ANTHROPIC_API_KEY: TEST_KEY };
    for (const modeArgs of [['--stand-in'], ['--confirm-cost', digest]]) {
      const { fetch, requests } = createFakeAnthropicFetch(() => ({ status: 500 }));
      const captured = captureIo();

      const exitCode = await runPlanCommand(['plan', folder, ...modeArgs], captured.io, environment(env, fetch));

      assert.equal(exitCode, 1, modeArgs[0]);
      assert.equal(
        captured.stderr(),
        'LangSmith tracing is turned on (LANGSMITH_TRACING), which would send the deck\'s text to LangSmith. Unset it and run again.\n',
      );
      assert.equal(requests.length, 0);
    }
  });
});

test('ANTHROPIC_CUSTOM_HEADERS set is refused for a real run', async () => {
  await withDeckFolder(async (folder) => {
    const digest = await previewDigest(folder);
    const env = { ANTHROPIC_CUSTOM_HEADERS: 'X-Extra: 1', ANTHROPIC_API_KEY: TEST_KEY };
    const { fetch, requests } = createFakeAnthropicFetch(() => ({ status: 500 }));
    const captured = captureIo();

    const exitCode = await runPlanCommand(['plan', folder, '--confirm-cost', digest], captured.io, environment(env, fetch));

    assert.equal(exitCode, 1);
    assert.equal(
      captured.stderr(),
      'ANTHROPIC_CUSTOM_HEADERS is set, which would add headers to every request. Unset it and run again. Nothing was sent.\n',
    );
    assert.equal(requests.length, 0);
  });
});

test('a folder that cannot hold the reply cache is refused before anything is sent', async () => {
  await withDeckFolder(async (folder) => {
    const digest = await previewDigest(folder);
    // A plain file where the cache folder must go (tests may run as root, so permissions cannot be used).
    await writeFile(join(folder, 'model-replies'), 'in the way');
    const { fetch, requests } = createFakeAnthropicFetch(() => ({ status: 500 }));
    const captured = captureIo();

    const exitCode = await runPlanCommand(['plan', folder, '--confirm-cost', digest], captured.io, environment(KEY_ENV, fetch));

    assert.equal(exitCode, 1);
    assert.match(captured.stderr(), /^Cannot write to .*model-replies \([A-Z]+\)\. Nothing was sent\.\n$/);
    assert.equal(requests.length, 0);
  });
});

test('an unknown model is refused before anything else', async () => {
  const captured = captureIo();

  // The folder does not exist: the model is checked first.
  const exitCode = await runPlanCommand(
    ['plan', join(tmpdir(), 'briefrender-no-such-folder'), '--preview', '--outline-model', 'claude-imaginary-1'],
    captured.io,
    environment({}, refusingFetch),
  );

  assert.equal(exitCode, 2);
  assert.equal(
    captured.stderr(),
    'No price is known for model claude-imaginary-1. Add it to apps/orchestrator/gateway/model-prices.ts with its source before using it.\n',
  );
});

test('--outline-model changes the preview\'s digest and the model it shows', async () => {
  await withDeckFolder(async (folder) => {
    const defaultDigest = await previewDigest(folder);
    const captured = captureIo();

    const exitCode = await runPlanCommand(['plan', folder, '--preview', '--outline-model', 'claude-opus-5-5'], captured.io, environment({}, refusingFetch));

    assert.equal(exitCode, 0, captured.stderr());
    const stdout = captured.stdout();
    assert.match(stdout, /^outline +claude-opus-5-5 /m);
    assert.ok(stdout.includes('--outline-model claude-opus-5-5'), stdout);
    const digestLine = stdout.split('\n').find((line) => line.startsWith('Digest: '));
    assert.ok(digestLine !== undefined && digestLine !== `Digest: ${defaultDigest}`);
  });
});

test('the run command the preview prints works for a folder with a space in its name', async () => {
  const parent = await mkdtemp(join(tmpdir(), 'briefrender-plan-'));
  const folder = join(parent, "Q4 deck's output");
  try {
    await mkdir(folder);
    await copyFile(join(FIXTURE_DECKS_DIR, 'charts.deck.json'), join(folder, 'deck.json'));
    const captured = captureIo();
    assert.equal(await runPlanCommand(['plan', folder, '--preview'], captured.io, environment({}, refusingFetch)), 0);

    const runLine = captured.stdout().split('\n').find((line) => line.startsWith('To run it: '));
    const quotedFolder = `'${folder.replaceAll("'", "'\\''")}'`;
    assert.ok(runLine?.startsWith(`To run it: npm run cli -- plan ${quotedFolder} --confirm-cost `), runLine);
  } finally {
    await rm(parent, { recursive: true, force: true });
  }
});

test('a missing deck, a file that is not a deck, and no mode are each refused plainly', async () => {
  await withDeckFolder(async (folder) => {
    const empty = await mkdtemp(join(tmpdir(), 'briefrender-plan-empty-'));
    try {
      const missing = captureIo();
      assert.equal(await runPlanCommand(['plan', empty, '--preview'], missing.io, environment({}, refusingFetch)), 1);
      assert.equal(missing.stderr(), `Cannot read deck: ${join(empty, 'deck.json')} (ENOENT)\n`);
    } finally {
      await rm(empty, { recursive: true, force: true });
    }

    await writeFile(join(folder, 'deck.json'), JSON.stringify({ id: 'x' }));
    const notADeck = captureIo();
    assert.equal(await runPlanCommand(['plan', folder, '--preview'], notADeck.io, environment({}, refusingFetch)), 1);
    assert.ok(notADeck.stderr().startsWith(`Cannot read deck: ${join(folder, 'deck.json')} is not a deck (`), notADeck.stderr());

    for (const badArgs of [['plan', folder], ['plan', folder, '--preview', '--stand-in'], ['plan', '--preview']]) {
      const usage = captureIo();
      assert.equal(await runPlanCommand(badArgs, usage.io, environment({}, refusingFetch)), 2, badArgs.join(' '));
      assert.ok(usage.stderr().includes('plan <folder> (--preview | --stand-in | --confirm-cost <digest>)'), usage.stderr());
    }
  });
});

test('a deck whose id holds terminal control codes is refused before anything is printed, in every mode', async () => {
  await withDeckFolder(async (folder, deck) => {
    const hiddenId = 'deck_\u001b[8mHIDDEN';
    await writeFile(join(folder, 'deck.json'), JSON.stringify({ ...deck, id: hiddenId }));
    const aValidLookingDigest = 'a'.repeat(64);

    const modeArguments = [['--preview'], ['--stand-in'], ['--confirm-cost', aValidLookingDigest]];
    for (const modeArgs of modeArguments) {
      const captured = captureIo();
      // Without tracking, whose own first line would be printed before the deck is checked.
      const env = { ...KEY_ENV, DO_NOT_TRACK: '1' };
      const exitCode = await runPlanCommand(['plan', folder, ...modeArgs], captured.io, environment(env, refusingFetch));

      const everythingPrinted = captured.stdout() + captured.stderr();
      assert.equal(exitCode, 1, modeArgs[0]);
      // The deck check must be what refused it (the confirmed path would otherwise stop at
      // the digest comparison, which also exits 1 and prints nothing to stdout).
      assert.ok(captured.stderr().includes('The deck has an id that uses a character outside'), `${modeArgs[0]}: ${captured.stderr()}`);
      assert.ok(!everythingPrinted.includes('\u001b'), `${modeArgs[0]} printed an ESC character`);
      assert.ok(!everythingPrinted.includes('HIDDEN'), `${modeArgs[0]} printed the deck id`);
      assert.equal(captured.stdout(), '', `${modeArgs[0]} printed to stdout before refusing`);
    }
  });
});

test('a request of unknown cost is counted at its ceiling in both cost files and in one extra printed line', async () => {
  await withDeckFolder(async (folder) => {
    const run = await readReferenceRun('charts', 'standard');
    const sceneTwoPrompt = run.calls.filter((call) => call.stage === 'narration')[1]?.prompt;
    const failSceneTwo = (body: MessagesRequestBody): FakeAnswer | null => (promptOf(body) === sceneTwoPrompt ? { status: 529 } : null);
    const digest = await previewDigest(folder);
    const { fetch } = referenceFetch(run, failSceneTwo);
    const captured = captureIo();

    const exitCode = await runPlanCommand(['plan', folder, '--confirm-cost', digest], captured.io, environment(KEY_ENV, fetch));

    assert.equal(exitCode, 1);
    const costFile = await readCostFile(folder);
    const counted = costFile.counted_against_approval;
    assert.ok(counted !== null);
    assert.equal(counted.requests_sent, 11);
    assert.equal(counted.requests_in_flight, 0);
    // The failed request is recorded at $0 in the total, and at its whole ceiling here.
    assert.ok(counted.cost_usd > costFile.total_cost_usd, JSON.stringify(costFile));
    const [historyLine] = await readHistory(folder);
    assert.deepEqual(historyLine?.counted_against_approval, counted);
    assert.match(captured.stdout(), COUNTED_LINE_PATTERN);
  });
});

test('a clean real run counts what it spent and prints no extra line', async () => {
  await withDeckFolder(async (folder) => {
    const run = await readReferenceRun('charts', 'standard');
    const digest = await previewDigest(folder);
    const { fetch } = referenceFetch(run);
    const captured = captureIo();

    const exitCode = await runPlanCommand(['plan', folder, '--confirm-cost', digest], captured.io, environment(KEY_ENV, fetch));

    assert.equal(exitCode, 0, captured.stderr());
    const costFile = await readCostFile(folder);
    assert.deepEqual(costFile.counted_against_approval, {
      requests_sent: 11,
      requests_in_flight: 0,
      cost_usd: costFile.total_cost_usd,
    });
    assert.doesNotMatch(captured.stdout(), /Counted against/);
  });
});

// Stands in for the process's signal handling: the test fires an interruption itself, so
// no real signal is ever sent to the test process.
// `whenRemoved`, if given, runs at the moment the command removes its listener.
function fakeInterrupts(whenRemoved?: () => void) {
  let listener: ((signal: InterruptSignal) => void) | null = null;
  let removals = 0;
  const onInterrupt: NonNullable<PlanEnvironment['onInterrupt']> = (newListener) => {
    listener = newListener;
    return () => {
      removals += 1;
      listener = null;
      whenRemoved?.();
    };
  };
  return {
    onInterrupt,
    // Returns false when no listener was registered: on a real process the signal would
    // then have had Node's default effect and ended the process.
    fire: (signal: InterruptSignal): boolean => {
      if (listener === null) return false;
      listener(signal);
      return true;
    },
    isListening: () => listener !== null,
    removals: () => removals,
  };
}

// Answers from the reference run, except that the second request waits until the test
// releases it. Counts every request that reaches it.
function fetchHoldingSecondRequest(run: ReferenceRun) {
  const reference = referenceFetch(run);
  let releaseSecond = () => {};
  const secondReleased = new Promise<void>((resolve) => (releaseSecond = resolve));
  let reportSecondStarted = () => {};
  const secondStarted = new Promise<void>((resolve) => (reportSecondStarted = resolve));
  const bodies: MessagesRequestBody[] = [];

  const heldFetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    bodies.push(JSON.parse(String(init?.body)) as MessagesRequestBody);
    const requestCount = bodies.length;
    if (requestCount === 2) {
      reportSecondStarted();
      await secondReleased;
    }
    return reference.fetch(input, init);
  };
  return {
    fetch: heldFetch as typeof fetch,
    bodies,
    requestCount: () => bodies.length,
    secondStarted,
    releaseSecond: () => releaseSecond(),
  };
}

// Lets every pending callback and timer of this turn run, so work that the released reply
// would start has a chance to happen before the test looks.
async function letPendingWorkRun(): Promise<void> {
  for (let turn = 0; turn < 20; turn += 1) {
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
}

// The command's exit code, or a failure if it has not returned within a few seconds: an
// interruption the command ignores would otherwise hang the test. On a failure the held
// request is released so the test process can still end.
async function exitCodeSoonAfterInterrupt(commandDone: Promise<number>, releaseHeldRequest: () => void): Promise<number> {
  let timer: NodeJS.Timeout | undefined;
  const tooLate = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      releaseHeldRequest();
      reject(new Error('the command did not return after the interruption'));
    }, 5_000);
  });
  try {
    return await Promise.race([commandDone, tooLate]);
  } finally {
    clearTimeout(timer);
  }
}

async function interruptDuringSecondRequest(folder: string, signal: InterruptSignal) {
  const run = await readReferenceRun('charts', 'standard');
  const digest = await previewDigest(folder);
  const held = fetchHoldingSecondRequest(run);
  const interrupts = fakeInterrupts();
  const captured = captureIo();
  const planEnvironment: PlanEnvironment = { env: KEY_ENV, fetch: held.fetch, onInterrupt: interrupts.onInterrupt };

  const commandDone = runPlanCommand(['plan', folder, '--confirm-cost', digest], captured.io, planEnvironment);
  await held.secondStarted;
  interrupts.fire(signal);
  const exitCode = await exitCodeSoonAfterInterrupt(commandDone, held.releaseSecond);
  return { exitCode, captured, held, interrupts };
}

test('an interrupted paid run records what was sent, sends nothing more and exits 130', async () => {
  await withDeckFolder(async (folder) => {
    const { exitCode, captured, held, interrupts } = await interruptDuringSecondRequest(folder, 'SIGINT');

    assert.equal(exitCode, 130, captured.stderr());
    assert.equal(interrupts.removals(), 1);
    assert.equal(interrupts.isListening(), false);
    await assert.rejects(readFile(join(folder, 'plan.json')), { code: 'ENOENT' });

    const costFile = await readCostFile(folder);
    assert.equal(costFile.calls.length, 1);
    assert.equal(costFile.calls[0]?.outcome, 'ok');
    const counted = costFile.counted_against_approval;
    assert.ok(counted !== null && counted !== undefined);
    assert.equal(counted.requests_sent, 2);
    assert.equal(counted.requests_in_flight, 1);
    const secondCeilingUsd = ceilingCostUsd(held.bodies[1]!);
    assert.ok(counted.cost_usd >= costFile.total_cost_usd + secondCeilingUsd - 1e-12, JSON.stringify(counted));

    const history = await readHistory(folder);
    assert.equal(history.length, 1);
    assert.equal(history[0]?.outcome, 'interrupted');
    assert.deepEqual(history[0], { ...costFile, outcome: 'interrupted' });

    assert.equal(
      captured.stderr(),
      `Interrupted by SIGINT. What was sent so far is recorded in ${join(folder, 'plan-cost.json')}.\n`,
    );
    assert.match(captured.stdout(), /^Total: \$\d+\.\d{4} \(approved at most \$\d+\.\d{4}\)$/m);
    assert.match(captured.stdout(), COUNTED_LINE_PATTERN);

    // The reply that was in flight arrives after the interruption: nothing else is sent.
    held.releaseSecond();
    await letPendingWorkRun();
    assert.equal(held.requestCount(), 2);
    await assert.rejects(readFile(join(folder, 'plan.json')), { code: 'ENOENT' });
  });
});

test('SIGTERM and SIGHUP exit with 128 plus the signal number', async () => {
  for (const [signal, expectedExitCode] of [['SIGTERM', 143], ['SIGHUP', 129]] as const) {
    await withDeckFolder(async (folder) => {
      const { exitCode, held } = await interruptDuringSecondRequest(folder, signal);
      assert.equal(exitCode, expectedExitCode, signal);
      held.releaseSecond();
      await letPendingWorkRun();
      assert.equal(held.requestCount(), 2, signal);
    });
  }
});

test('a paid run that ends normally stops listening for interruptions once', async () => {
  await withDeckFolder(async (folder) => {
    const run = await readReferenceRun('charts', 'standard');
    const digest = await previewDigest(folder);
    const { fetch } = referenceFetch(run);
    const interrupts = fakeInterrupts();
    const captured = captureIo();
    const planEnvironment: PlanEnvironment = { env: KEY_ENV, fetch, onInterrupt: interrupts.onInterrupt };

    const exitCode = await runPlanCommand(['plan', folder, '--confirm-cost', digest], captured.io, planEnvironment);

    assert.equal(exitCode, 0, captured.stderr());
    assert.equal(interrupts.removals(), 1);
    assert.equal(interrupts.isListening(), false);
    await readFile(join(folder, 'plan.json'));
    const history = await readHistory(folder);
    assert.deepEqual(history.map((line) => line.outcome), ['ok']);
  });
});

test('preview and stand-in never listen for interruptions', async () => {
  await withDeckFolder(async (folder) => {
    const interrupts = fakeInterrupts();
    for (const modeArgs of [['--preview'], ['--stand-in']]) {
      const captured = captureIo();
      const planEnvironment: PlanEnvironment = { env: {}, fetch: refusingFetch, onInterrupt: interrupts.onInterrupt };
      assert.equal(await runPlanCommand(['plan', folder, ...modeArgs], captured.io, planEnvironment), 0, captured.stderr());
    }
    assert.equal(interrupts.removals(), 0);
    assert.equal(interrupts.isListening(), false);
  });
});

test('a second signal while the cost files are written is caught, and both files are complete', async () => {
  await withDeckFolder(async (folder) => {
    const run = await readReferenceRun('charts', 'standard');
    const digest = await previewDigest(folder);
    const held = fetchHoldingSecondRequest(run);
    const costPath = join(folder, 'plan-cost.json');
    const historyPath = join(folder, 'plan-cost-history.jsonl');
    let filesExistedAtRemoval = false;
    const interrupts = fakeInterrupts(() => {
      filesExistedAtRemoval = existsSync(costPath) && existsSync(historyPath);
    });
    const captured = captureIo();
    const planEnvironment: PlanEnvironment = { env: KEY_ENV, fetch: held.fetch, onInterrupt: interrupts.onInterrupt };

    const commandDone = runPlanCommand(['plan', folder, '--confirm-cost', digest], captured.io, planEnvironment);
    await held.secondStarted;
    // A closed terminal often sends SIGHUP and SIGTERM together. The second one arrives on
    // a later turn of the event loop, once the command has begun writing the cost files.
    assert.equal(interrupts.fire('SIGHUP'), true);
    const secondSignalCaught = new Promise<boolean>((resolve) => setImmediate(() => resolve(interrupts.fire('SIGTERM'))));
    const exitCode = await exitCodeSoonAfterInterrupt(commandDone, held.releaseSecond);

    assert.equal(await secondSignalCaught, true, 'the second signal arrived with no listener registered');
    assert.equal(filesExistedAtRemoval, true, 'the listener was removed before both cost files were written');
    assert.equal(exitCode, 129);
    assert.equal(interrupts.removals(), 1);
    const costFile = await readCostFile(folder);
    const history = await readHistory(folder);
    assert.equal(history.length, 1);
    assert.deepEqual(history[0], { ...costFile, outcome: 'interrupted' });

    held.releaseSecond();
    await letPendingWorkRun();
    assert.equal(held.requestCount(), 2);
  });
});

// An empty folder of this run: no choice is stored in it, so tracking is on.
const EMPTY_CONFIG_FOLDER = mkdtempSync(join(tmpdir(), 'briefrender-empty-config-'));
after(() => rm(EMPTY_CONFIG_FOLDER, { recursive: true, force: true }));

const TRACING_ENV = {
  XDG_CONFIG_HOME: EMPTY_CONFIG_FOLDER,
  LANGFUSE_BASE_URL: 'http://localhost:3000',
  LANGFUSE_PUBLIC_KEY: 'public-not-real',
  LANGFUSE_SECRET_KEY: 'secret-not-real',
};
const TRACING_LINE =
  'Tracing this run to http://localhost:3000 (prompt and reply text are not included). To turn tracking off, run: npm run cli -- tracking off\n';

test('a traced stand-in run says where its traces go and writes the same files as an untraced one', async () => {
  await withDeckFolder(async (folder) => {
    const readOutputs = async () => [await readFile(join(folder, 'plan.json')), await readFile(join(folder, 'plan-cost.json'))];
    const untraced = captureIo();
    assert.equal(await runPlanCommand(['plan', folder, '--stand-in'], untraced.io, environment({ DO_NOT_TRACK: '1' }, refusingFetch)), 0);
    const untracedOutputs = await readOutputs();
    const traceExporter = new MemoryTraceExporter();
    const traced = captureIo();

    const tracedEnvironment = { ...environment(TRACING_ENV, refusingFetch), traceExporter };
    const exitCode = await runPlanCommand(['plan', folder, '--stand-in'], traced.io, tracedEnvironment);

    assert.equal(exitCode, 0, traced.stderr());
    assert.equal(await flushTracing(), null);
    assert.ok(traceExporter.getFinishedSpans().some((span) => span.name === 'briefrender.plan'));
    assert.equal(traced.stdout(), TRACING_LINE + untraced.stdout());
    assert.deepEqual(await readOutputs(), untracedOutputs);
  });
});

test('a traced real run writes the same plan, and its cached rerun is traced too', async () => {
  await withDeckFolder(async (untracedFolder) => {
    await withDeckFolder(async (folder) => {
      const run = await readReferenceRun('charts', 'standard');
      const digest = await previewDigest(folder);
      const args = (target: string) => ['plan', target, '--confirm-cost', digest];
      const untracedExit = await runPlanCommand(args(untracedFolder), captureIo().io, environment(KEY_ENV, referenceFetch(run).fetch));
      assert.equal(untracedExit, 0);

      const cachedReplies: unknown[][] = [];
      const runsSeen = new Set<string>();
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const traceExporter = new MemoryTraceExporter();
        const captured = captureIo();
        const env = { ...TRACING_ENV, ...KEY_ENV };
        const exitCode = await runPlanCommand(args(folder), captured.io, { ...environment(env, referenceFetch(run).fetch), traceExporter });
        assert.equal(exitCode, 0, captured.stderr());
        assert.ok(captured.stdout().startsWith(TRACING_LINE), captured.stdout());
        assert.equal(await flushTracing(), null);
        const requests = traceExporter.getFinishedSpans().filter((span) => 'briefrender.stage' in span.attributes);
        for (const { attributes } of traceExporter.getFinishedSpans()) {
          runsSeen.add(`${attributes['langfuse.environment']} ${attributes['session.id']}`);
        }
        cachedReplies.push(requests.map((span) => span.attributes['briefrender.from_cache']));
        assert.ok(!JSON.stringify(requests.map((span) => span.attributes)).includes(TEST_KEY));
      }

      const { session_id: sessionId } = JSON.parse(await readFile(join(folder, 'trace-session.json'), 'utf8')) as { session_id: string };
      assert.deepEqual([...runsSeen], [`paid ${sessionId}`]);
      assert.deepEqual(cachedReplies, [Array(11).fill(false), Array(11).fill(true)]);
      assert.deepEqual(await readFile(join(folder, 'plan.json')), await readFile(join(untracedFolder, 'plan.json')));
    });
  });
});

test('a run whose tracing settings are not usable is refused before anything is sent or written', async () => {
  await withDeckFolder(async (folder) => {
    const digest = await previewDigest(folder);
    const before = await readdir(folder);
    const env = { ...TRACING_ENV, ...KEY_ENV, LANGFUSE_BASE_URL: 'https://cloud.langfuse.com' };
    for (const modeArgs of [['--stand-in'], ['--confirm-cost', digest]]) {
      const captured = captureIo();

      const exitCode = await runPlanCommand(['plan', folder, ...modeArgs], captured.io, environment(env, refusingFetch));

      assert.equal(exitCode, 1, modeArgs[0]);
      assert.match(captured.stderr(), /^LANGFUSE_BASE_URL points at Langfuse's cloud, [^\n]*\n$/);
      assert.equal(captured.stdout(), '');
      assert.deepEqual(await readdir(folder), before);
    }
  });
});

test('LangSmith tracing is still refused when Langfuse tracing is on', async () => {
  await withDeckFolder(async (folder) => {
    const captured = captureIo();
    const env = { ...TRACING_ENV, LANGSMITH_TRACING: 'true' };

    const exitCode = await runPlanCommand(['plan', folder, '--stand-in'], captured.io, environment(env, refusingFetch));

    assert.equal(exitCode, 1);
    assert.match(captured.stderr(), /^LangSmith tracing is turned on/);
  });
});

test('the removed --no-tracking stops every mode with a sentence that names the command', async () => {
  await withDeckFolder(async (folder) => {
    const digest = await previewDigest(folder);
    for (const modeArgs of [['--preview'], ['--stand-in'], ['--confirm-cost', digest]]) {
      const captured = captureIo();
      const env = { ...TRACING_ENV, ...KEY_ENV };
      const exitCode = await runPlanCommand(['plan', folder, ...modeArgs, '--no-tracking'], captured.io, environment(env, refusingFetch));
      assert.equal(exitCode, 2, modeArgs[0]);
      assert.equal(captured.stderr(), '--no-tracking is no longer used: turn tracking off for good with: npm run cli -- tracking off\n');
      assert.equal(captured.stdout(), '');
      assert.deepEqual(await readdir(folder), ['deck.json']);
    }
  });
});

test('--preview is not traced', async () => {
  await withDeckFolder(async (folder) => {
    const traceExporter = new MemoryTraceExporter();
    const captured = captureIo();

    const exitCode = await runPlanCommand(['plan', folder, '--preview'], captured.io, { ...environment(TRACING_ENV, refusingFetch), traceExporter });

    assert.equal(exitCode, 0, captured.stderr());
    assert.ok(!captured.stdout().includes('Tracing'), captured.stdout());
    await flushTracing();
    assert.deepEqual(traceExporter.getFinishedSpans(), []);
    assert.ok(!existsSync(join(folder, 'trace-session.json')));
  });
});

// ── Where the output goes ────────────────────────────────────────────────────

test('a stand-in plan of a deck with only short texts has words, and `check` finds no unsupported claim', async () => {
  await withDeckFolder(async (folder) => {
    await writeFile(join(folder, 'deck.json'), JSON.stringify(await readInputDeck('groups-and-pictures')));
    const captured = captureIo();
    assert.equal(await runPlanCommand(['plan', folder, '--stand-in'], captured.io, environment({}, refusingFetch)), 0, captured.stderr());
    const plan = parseVideoPlan(JSON.parse(await readFile(join(folder, 'plan.json'), 'utf8')));
    assert.ok(plan.scenes.some((scene) => scene.narration.text !== ''));
    // Its exit code is 1 all the same: `check` never calls a plan with only quoted prose a pass,
    // because such a plan has no table, axis or number to compare.
    await runCheckCommand([folder], captured.io);
    const checked = JSON.parse(await readFile(join(folder, 'plan.json'), 'utf8'));
    assert.deepEqual([checked.fact_check.passed, checked.fact_check.unsupported_claims], [true, []]);
  });
});

test('an output that is a link out of the folder is refused before anything is sent or written', async () => {
  await withDeckFolder(async (folder) => {
    const digest = await previewDigest(folder);
    const outside = await mkdtemp(join(tmpdir(), 'briefrender-outside-'));
    try {
      await writeFile(join(outside, 'file'), 'not yours');
      const { fetch, requests } = createFakeAnthropicFetch(() => ({ status: 500 }));
      const cases: [mode: string[], name: string, target: string][] = [
        [['--stand-in'], 'plan.json', join(outside, 'file')],
        [['--stand-in'], 'plan-cost.json', join(outside, 'file')],
        [['--stand-in'], 'plan.json', join(outside, 'no-such-file')],
        [['--confirm-cost', digest], 'plan.json', join(outside, 'file')],
        [['--confirm-cost', digest], 'plan-cost-history.jsonl', join(outside, 'file')],
        [['--confirm-cost', digest], 'model-replies', outside],
      ];
      for (const [mode, name, target] of cases) {
        await symlink(target, join(folder, name));
        const captured = captureIo();
        const exitCode = await runPlanCommand(['plan', folder, ...mode], captured.io, environment(KEY_ENV, fetch));
        assert.equal(exitCode, 1, `${mode[0]} ${name}`);
        const sentence = `Cannot write output: ${join(folder, name)} is a link that leads outside the folder, or nowhere; remove that link and run again. Nothing was sent or written.\n`;
        assert.equal(captured.stderr(), sentence);
        assert.deepEqual((await readdir(folder)).sort(), ['deck.json', name].sort());
        await rm(join(folder, name));
      }
      assert.equal(requests.length, 0);
      assert.deepEqual(await readdir(outside), ['file']);
      assert.equal(await readFile(join(outside, 'file'), 'utf8'), 'not yours');
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });
});

test('a saved-replies folder one level down that is a link out of the job folder is refused too', async () => {
  await withDeckFolder(async (folder) => {
    const digest = await previewDigest(folder);
    const outside = await mkdtemp(join(tmpdir(), 'briefrender-outside-'));
    try {
      await mkdir(join(folder, 'model-replies', '00'), { recursive: true });
      const { fetch, requests } = createFakeAnthropicFetch(() => ({ status: 500 }));
      // A Mac takes A7 and a7 for one name.
      const cases = [['a7', outside], ['a7', join(outside, 'nowhere')], ['A7', outside]] as const;
      for (const [name, target] of cases) {
        const linkPath = join(folder, 'model-replies', name);
        await symlink(target, linkPath);
        const captured = captureIo();
        assert.equal(await runPlanCommand(['plan', folder, '--confirm-cost', digest], captured.io, environment(KEY_ENV, fetch)), 1);
        assert.ok(captured.stderr().startsWith(`Cannot write output: ${linkPath} is a link that leads outside the folder`), captured.stderr());
        await rm(linkPath);
      }
      assert.equal(requests.length, 0);
      assert.deepEqual(await readdir(outside), []);
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });
});

test('plan.json is replaced whole, never written in place, and keeps its permissions', async () => {
  await withDeckFolder(async (folder) => {
    const planPath = join(folder, 'plan.json');
    await writeFile(planPath, 'the earlier plan');
    await chmod(planPath, 0o600);
    // A second name for the same file: writing in place would change it too.
    await link(planPath, join(folder, 'earlier'));
    const captured = captureIo();
    assert.equal(await runPlanCommand(['plan', folder, '--stand-in', '--replace'], captured.io, environment({}, refusingFetch)), 0, captured.stderr());
    assert.equal(await readFile(join(folder, 'earlier'), 'utf8'), 'the earlier plan');
    parseVideoPlan(JSON.parse(await readFile(planPath, 'utf8')));
    assert.equal((await stat(planPath)).mode & 0o777, 0o600);
    assert.deepEqual((await readdir(folder)).sort(), ['deck.json', 'earlier', 'plan-cost.json', 'plan-written.json', 'plan.json']);
  });
});
