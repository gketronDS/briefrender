// What `check` and `render` add to the trace of the plan run, and that they do the same work
// whatever tracking does. Only the free stand-in is used, and nothing leaves this machine.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { JsonTraceSerializer } from '@opentelemetry/otlp-transformer';
import type { ReadableSpan } from '@opentelemetry/sdk-trace-node';
import { parseDeck } from '../../../packages/contracts/src/deck.ts';
import { StoredFactCheckSchema } from '../../../packages/contracts/src/fact-check.ts';
import { parseVideoPlan } from '../../../packages/contracts/src/video-plan.ts';
import type { VideoPlan } from '../../../packages/contracts/src/video-plan.ts';
import { writeMarkerJob } from '../../media-executor/src/testing/marker-job.ts';
import { draftScenes } from '../../orchestrator/director/draft-comparison.ts';
import { NARRATION_PROMPT_VERSION } from '../../orchestrator/director/narrate.ts';
import { OUTLINE_PROMPT_VERSION } from '../../orchestrator/director/outline.ts';
import { planFingerprint } from '../../orchestrator/director/plan-fingerprint.ts';
import { readInputDeck } from '../../orchestrator/director/testing/reference-runs.ts';
import type { PlanTrace } from '../../orchestrator/gateway/langfuse-run.ts';
import { flushTracing, startTracing } from '../../orchestrator/gateway/langfuse-setup.ts';
import type { TracingDecision } from '../../orchestrator/gateway/langfuse-setup.ts';
import { MemoryTraceExporter } from '../../orchestrator/gateway/testing/memory-trace-exporter.ts';
import { checkWithDeck } from './check-command.ts';
import { runCli } from './cli.ts';
import { DRAFT_FILE, RENDER_COUNT_FILE, readDraft, rememberDraft } from './draft-record.ts';
import type { DraftRecord } from './draft-record.ts';
import { checkFacts, recordAfterWork, resultFacts } from './outcome-recording.ts';
import type { LateRecord } from './outcome-recording.ts';
import type { PlanEnvironment } from './plan-command.ts';

const MAIN = fileURLToPath(new URL('./main.ts', import.meta.url));
const REFUSE_LANGFUSE = new URL('../../orchestrator/gateway/testing/refuse-langfuse.ts', import.meta.url).href;
const KEYS = { LANGFUSE_PUBLIC_KEY: 'public-not-real', LANGFUSE_SECRET_KEY: 'secret-not-real' };
const PLAN_TRACE: PlanTrace = {
  environment: 'stand-in',
  sessionId: '6f1c1f5e-0f0e-4f53-9d0c-0b7a1f6d2c11',
  traceId: '0af7651916cd43dd8448eb211c80319c',
  rootSpanId: 'b7ad6b7169203331',
  prompts: [{ id: 'plan.outline', version: '1.0.0' }],
};

const scratch = await mkdtemp(join(tmpdir(), 'briefrender-outcome-'));
after(() => rm(scratch, { recursive: true, force: true }));
// A home folder without a stored choice, so tracking is on, and one for each other case.
const HOME = join(scratch, 'home');
const HOME_OFF = join(scratch, 'home-off');
const HOME_DAMAGED = join(scratch, 'home-damaged');
await mkdir(HOME);
for (const [home, settings] of [[HOME_OFF, '{"tracking":"off"}'], [HOME_DAMAGED, '{"tracking"']] as const) {
  await mkdir(join(home, '.config', 'briefrender'), { recursive: true });
  await writeFile(join(home, '.config', 'briefrender', 'settings.json'), settings);
}
const markerJob = join(scratch, 'markers');
await writeMarkerJob(markerJob);

let folderCount = 0;
function newFolder(): string {
  folderCount += 1;
  return join(scratch, `job-${folderCount}`);
}

async function copyOf(folder: string): Promise<string> {
  const copy = newFolder();
  await cp(folder, copy, { recursive: true });
  return copy;
}

async function chartsFolder(): Promise<string> {
  const folder = newFolder();
  await mkdir(folder);
  await writeFile(join(folder, 'deck.json'), JSON.stringify(await readInputDeck('charts')));
  return folder;
}

async function readPlan(folder: string): Promise<VideoPlan> {
  return parseVideoPlan(JSON.parse(await readFile(join(folder, 'plan.json'), 'utf8')));
}

async function run(argv: string[], env: Record<string, string>, onInterrupt?: PlanEnvironment['onInterrupt']) {
  let stdout = '';
  let stderr = '';
  const io = { stdout: { write: (text: string) => (stdout += text) }, stderr: { write: (text: string) => (stderr += text) } };
  const traceExporter = new MemoryTraceExporter();
  const noNetwork = async () => {
    throw new Error('this test must not send any request');
  };
  const exitCode = await runCli(argv, io, { env, fetch: noNetwork, traceExporter, onInterrupt });
  assert.equal(await flushTracing(), null);
  return { exitCode, stdout, stderr, spans: traceExporter.getFinishedSpans() };
}

const TRACED = { HOME, ...KEYS };

// The metadata of an observation, read back from the JSON text that Langfuse's library writes.
function metadataOf(span: ReadableSpan | undefined): Record<string, unknown> {
  assert.ok(span !== undefined);
  const prefix = 'langfuse.observation.metadata.';
  const entries = Object.entries(span.attributes).filter(([name]) => name.startsWith(prefix));
  return Object.fromEntries(entries.map(([name, value]) => [name.slice(prefix.length), JSON.parse(String(value))]));
}

function assertOnTrace(span: ReadableSpan | undefined, planTrace: PlanTrace): void {
  assert.ok(span !== undefined);
  assert.equal(span.spanContext().traceId, planTrace.traceId);
  assert.equal(span.parentSpanContext?.spanId, planTrace.rootSpanId);
  assert.equal(span.attributes['session.id'], planTrace.sessionId);
  assert.equal(span.attributes['langfuse.environment'], planTrace.environment);
}

// A marker job whose plan counts as the draft of a recorded run.
async function draftedMarkerJob(): Promise<string> {
  const folder = await copyOf(markerJob);
  await rememberDraft(folder, await readPlan(folder), PLAN_TRACE);
  return folder;
}

const render720 = (folder: string) => ['render', folder, '--size', '720p'];

test('check adds its counts to the trace of the plan run, and is otherwise the same command', async () => {
  const folder = await chartsFolder();
  const planned = await run(['plan', folder, '--stand-in'], TRACED);
  assert.equal(planned.exitCode, 0, planned.stderr);
  const root = planned.spans.find((span) => span.name === 'briefrender.plan');
  const untracedFolder = await copyOf(folder);

  const checked = await run(['check', folder], TRACED);
  const untraced = await run(['check', untracedFolder], { HOME: HOME_OFF, ...KEYS });

  assert.equal(checked.spans.length, 1);
  const [span] = checked.spans;
  assert.equal(span?.name, 'briefrender.check');
  const draft = await readDraft(folder);
  assert.ok(draft !== null && root !== undefined);
  assert.equal(draft.planTrace.traceId, root.spanContext().traceId);
  assert.equal(draft.planTrace.rootSpanId, root.spanContext().spanId);
  assertOnTrace(span, draft.planTrace);

  const plan = await readPlan(folder);
  const { summary } = StoredFactCheckSchema.parse(plan.fact_check);
  assert.ok(summary.sentences_audited === 0 && draft.scenes.length > 0);
  assert.deepEqual(metadataOf(span), {
    plan_revision: 0,
    checker_failures: summary.failures.length,
    scenes: plan.scenes.length,
    scenes_compared: summary.scenes_compared,
    scenes_not_compared: summary.scenes_not_compared.length,
    sentences_audited: summary.sentences_audited,
    // Every scene of this plan cites evidence, so the check compared none of its sentences.
    sentences_not_audited: draft.scenes.flatMap((scene) => scene.fingerprints).length,
    checker_matched_claims: 0,
    checker_unmatched_claims: 0,
    questions_asked: summary.questions_asked,
    questions_answered: summary.questions_answered,
    questions_not_answered: summary.questions_asked - summary.questions_answered,
    questions_unanswerable: summary.questions_unanswerable,
    elements_differing: summary.elements_differing.length,
    elements_not_compared: summary.elements_not_compared.length,
    annotate_chart_oneliner_version: '1',
    plan_narration_version: NARRATION_PROMPT_VERSION,
    plan_outline_version: OUTLINE_PROMPT_VERSION,
  });

  const line = 'Adding counts of this check, and no text, to the trace of its plan run at http://localhost:3000. To turn tracking off, run: npm run cli -- tracking off\n';
  assert.equal(checked.stdout, untraced.stdout.replaceAll(untracedFolder, folder) + line);
  assert.deepEqual([checked.exitCode, checked.stderr], [untraced.exitCode, untraced.stderr]);
  assert.deepEqual(await readFile(join(folder, 'plan.json')), await readFile(join(untracedFolder, 'plan.json')));
});

test('a check names what the checker matched, and counts the short sentences it passed over', async () => {
  const folder = await copyOf(markerJob);
  const plan = await readPlan(folder);
  const [first] = plan.scenes;
  assert.ok(first !== undefined);
  // No scene cites evidence, so a sentence of three words or more is compared.
  first.narration = { ...first.narration, text: 'Yes. Our churn moon is cheese.', evidence_refs: [] };
  const checked = await checkWithDeck({ ...plan, scenes: [first] }, parseDeck(JSON.parse(await readFile(join(folder, 'deck.json'), 'utf8'))));
  assert.ok(!('issue' in checked));
  const facts = checkFacts(checked);
  assert.deepEqual([facts.sentences_audited, facts.sentences_not_audited, facts.checker_matched_claims, facts.checker_unmatched_claims], [1, 1, 0, 1]);
});

test('render adds how much of the draft is left, once for each render, numbered', async () => {
  const folder = await draftedMarkerJob();
  const first = await run(render720(folder), TRACED);
  assert.equal(first.exitCode, 0, first.stderr);
  assert.deepEqual(first.spans.map((span) => span.name), ['briefrender.result']);
  assertOnTrace(first.spans[0], PLAN_TRACE);
  const { seconds_since_draft: seconds, ...firstFacts } = metadataOf(first.spans[0]);
  assert.ok(typeof seconds === 'number' && seconds >= 0 && seconds < 600);
  // Nobody changed anything, which is not approval, so share_kept is missing.
  // The marker plan has one sentence in each of its first two scenes and none in the third.
  assert.deepEqual(firstFacts, {
    render_number: 1, plan_revision: 0, times_edited: 0, edited: false,
    draft_sentences: 2, kept_sentences: 2, rewritten_sentences: 0, removed_sentences: 0, added_sentences: 0,
    scenes: 3, scenes_touched: 0, plan_outline_version: '1.0.0',
  });

  const plan = await readPlan(folder);
  const opsPath = join(folder, 'ops.json');
  const edits = { base_revision: 0, base_fingerprint: planFingerprint(plan), ops: [{ op: 'replace', path: '/scenes/scn_01/narration/text', value: 'A person wrote this. And this.' }] };
  await writeFile(opsPath, JSON.stringify(edits));
  const edited = await run(['edit', folder, '--ops', opsPath], TRACED);
  assert.equal(edited.exitCode, 0, edited.stderr);
  assert.equal(edited.spans.length, 0);

  const second = await run(render720(folder), TRACED);
  const { seconds_since_draft: _seconds, ...secondFacts } = metadataOf(second.spans[0]);
  assert.deepEqual(secondFacts, {
    render_number: 2, plan_revision: 1, times_edited: 1, edited: true,
    draft_sentences: 2, kept_sentences: 1, rewritten_sentences: 1, removed_sentences: 0, added_sentences: 1, share_kept: 0.5,
    scenes: 3, scenes_touched: 1, plan_outline_version: '1.0.0',
  });
});

test('nothing that could name the draft leaves: no word, fingerprint, scene id, file name or folder', async () => {
  const folder = await draftedMarkerJob();
  const checked = await run(['check', folder], { ...TRACED, BRIEFRENDER_TRACE_CONTENT: '1' });
  const rendered = await run(render720(folder), { ...TRACED, BRIEFRENDER_TRACE_CONTENT: '1' });
  const spans = [...checked.spans, ...rendered.spans];
  assert.equal(spans.length, 2);
  const sent = new TextDecoder().decode(JsonTraceSerializer.serializeRequest(spans)).toLowerCase();
  assert.ok(sent.includes(PLAN_TRACE.traceId));

  const draft = await readDraft(folder);
  assert.ok(draft !== null);
  const fingerprints = draft.scenes.flatMap((scene) => scene.fingerprints);
  assert.equal(fingerprints.length, 2);
  const plan = await readPlan(folder);
  const words = plan.scenes.flatMap((scene) => scene.narration.text.toLowerCase().match(/[a-z]{5,}/g) ?? []);
  const names = [...plan.scenes.flatMap((scene) => [scene.id, scene.source_unit_id]), plan.id, plan.job_id, plan.deck_id, 'markers.pptx', '.json', basename(folder), basename(scratch)];
  assert.ok(words.length > 5);
  for (const secret of [...fingerprints, ...words, ...names]) {
    assert.ok(!sent.includes(secret), secret);
  }
});

test('a plan run that is not recorded leaves no draft, and removes the one of an earlier run', async () => {
  const folder = await chartsFolder();
  await run(['plan', folder, '--stand-in'], { HOME: HOME_OFF, ...KEYS });
  assert.ok(!existsSync(join(folder, DRAFT_FILE)));
  await run(['plan', folder, '--stand-in'], TRACED);
  assert.ok(existsSync(join(folder, DRAFT_FILE)));
  await run(['plan', folder, '--stand-in'], { HOME });
  assert.ok(!existsSync(join(folder, DRAFT_FILE)));
  const checked = await run(['check', folder], TRACED);
  assert.equal(checked.spans.length, 0);
});

test('a refused check and a failed render are not recorded', async () => {
  const folder = await draftedMarkerJob();
  await writeFile(join(folder, 'deck.json'), '{}');
  for (const argv of [['check', folder], render720(folder)]) {
    const failed = await run(argv, TRACED);
    assert.equal(failed.exitCode, 1);
    assert.equal(failed.spans.length, 0);
    assert.doesNotMatch(failed.stdout + failed.stderr, /trac(e|k)/i);
  }
  assert.ok(!existsSync(join(folder, RENDER_COUNT_FILE)));
});

test('a render whose draft was replaced meanwhile is not recorded', async () => {
  const folder = await draftedMarkerJob();
  const plan = await readPlan(folder);
  let replacing: Promise<void> | undefined;
  // The command registers its listener after it has read the plan and before it exports the video.
  const replaceDraft = () => {
    replacing = rememberDraft(folder, plan, { ...PLAN_TRACE, traceId: '1af7651916cd43dd8448eb211c80319c' });
    return () => {};
  };
  const rendered = await run(render720(folder), TRACED, replaceDraft);
  await replacing;
  assert.equal(rendered.exitCode, 0, rendered.stderr);
  assert.equal(rendered.spans.length, 0);
});

test('a signal while the libraries load ends the recording only', async () => {
  const folder = await draftedMarkerJob();
  let listenerCount = 0;
  const interruptAtOnce: PlanEnvironment['onInterrupt'] = (listener) => {
    listenerCount += 1;
    listener('SIGINT');
    return () => {
      listenerCount -= 1;
    };
  };
  const checked = await run(['check', folder], TRACED, interruptAtOnce);
  // The marker plan does not pass the check, so 1 is the command's own exit code.
  assert.deepEqual([checked.exitCode, checked.spans.length], [1, 0]);
  assert.equal(checked.stderr, 'This check is not recorded: it was interrupted after its own work was done.\n');
  assert.equal(listenerCount, 0);
});

const NEVER = new Promise<never>(() => {});
const SHORT_LIMIT_MS = 50;

// A trace storage whose drive answers when `checking` does.
function savingTo(checking: Promise<void>): TracingDecision {
  const refuse = () => Promise.reject(new Error('not used in this test'));
  const store = { address: '/drive/traces', checkSetup: () => checking, put: refuse, list: refuse, get: refuse };
  return { kind: 'save', store, includeContent: false };
}

async function recordWithin(limitMs: number, decision: TracingDecision, exporter: MemoryTraceExporter, changes: Partial<LateRecord>) {
  let printed = '';
  const stream = { write: (text: string) => (printed += text) };
  const record: LateRecord = {
    command: 'voice run',
    adding: 'Adding the cost',
    target: 'its trace',
    readRunFacts: async () => PLAN_TRACE,
    prepare: async () => () => {},
    ...changes,
  };
  await recordAfterWork({ stdout: stream, stderr: stream }, { decision, exporter }, record, limitMs);
  return printed;
}

test('a trace storage that does not answer is given up after a while, in one line', async () => {
  let isPrepared = false;
  const prepare = async () => {
    isPrepared = true;
    return () => {};
  };
  const printed = await recordWithin(SHORT_LIMIT_MS, savingTo(NEVER), new MemoryTraceExporter(), { prepare });
  assert.equal(printed, 'This voice run is not recorded: the trace storage /drive/traces did not answer in time.\n');
  // So no number is used up for a render that is not recorded.
  assert.equal(isPrepared, false);
});

test('what follows the storage check is given up as well', async () => {
  const slowParts: Partial<LateRecord>[] = [{ prepare: () => NEVER }, { readRunFacts: () => NEVER }];
  for (const slowPart of slowParts) {
    const printed = await recordWithin(SHORT_LIMIT_MS, savingTo(Promise.resolve()), new MemoryTraceExporter(), slowPart);
    assert.equal(printed, 'This voice run is not recorded: tracing did not start in time.\n');
  }
});

test('a recording that was given up does not take the place of the next one when it goes on after all', async () => {
  const decision = savingTo(Promise.resolve());
  let answerLate = (): void => {};
  const lateFacts = new Promise<PlanTrace>((resolve) => (answerLate = () => resolve(PLAN_TRACE)));
  // Loads the libraries first, so that the limit is spent on the facts.
  await startTracing(decision, new MemoryTraceExporter(), async () => PLAN_TRACE);
  await recordWithin(SHORT_LIMIT_MS, decision, new MemoryTraceExporter(), { readRunFacts: () => lateFacts });

  const nextExporter = new MemoryTraceExporter();
  const nextRun = await startTracing(decision, nextExporter, async () => PLAN_TRACE);
  answerLate();
  await new Promise((resolve) => setImmediate(resolve));
  nextRun?.recordOutcome(PLAN_TRACE, 'briefrender.check', { plan_revision: 1 } as Parameters<NonNullable<typeof nextRun>['recordOutcome']>[2]);
  assert.equal(await flushTracing(), null);
  assert.equal(nextExporter.getFinishedSpans().length, 1);
});

// The real program, in a process of its own.
// A test machine at AWS (some of GitHub's are) would otherwise tell the program its region.
function runMain(argv: string[], env: Record<string, string>, nodeOptions: string[] = []) {
  return new Promise<{ exitCode: number; stdout: string; stderr: string }>((resolve) => {
    const nodeArgs = [...nodeOptions, MAIN, ...argv];
    const child = execFile(process.execPath, nodeArgs, { env: { PATH: process.env.PATH, AWS_EC2_METADATA_DISABLED: 'true', ...env } }, (_error, stdout, stderr) => {
      resolve({ exitCode: child.exitCode ?? -1, stdout, stderr });
    });
  });
}

// The same where loading a tracing library is an error.
function runWithoutLibraries(argv: string[], env: Record<string, string>) {
  return runMain(argv, env, ['--import', REFUSE_LANGFUSE]);
}

// `check` finds unsupported claims in the marker plan, so its exit code is 1 in any case.
const COMMANDS = [['check', 1, (folder: string) => ['check', folder]], ['render', 0, render720]] as const;

for (const [command, exitCode, argvFor] of COMMANDS) {
  test(`${command}: with nothing to record it loads no library and says nothing about tracking`, async () => {
    const drafted = await draftedMarkerJob();
    const damaged = await copyOf(drafted);
    await writeFile(join(damaged, DRAFT_FILE), '{"trace_id":"Secret"}');
    const cases: [string, Record<string, string>][] = [
      [drafted, { HOME: HOME_OFF, ...KEYS }],
      [drafted, { ...TRACED, DO_NOT_TRACK: '1' }],
      [drafted, { HOME }],
      [drafted, {}],
      [await copyOf(markerJob), TRACED],
      [await copyOf(markerJob), { HOME: HOME_DAMAGED, ...KEYS }],
      [damaged, TRACED],
    ];
    for (const [folder, env] of cases) {
      const filesBefore = (await readdir(folder)).filter((name) => name.startsWith('trace-'));
      const result = await runWithoutLibraries(argvFor(folder), env);
      assert.equal(result.exitCode, exitCode, result.stderr);
      assert.equal(result.stderr, '');
      assert.doesNotMatch(result.stdout, /track|trac(e|ing)|recorded/i);
      assert.deepEqual((await readdir(folder)).filter((name) => name.startsWith('trace-')), filesBefore);
    }
  });

  test(`${command}: a tracking setting that stops a plan run costs one line`, async () => {
    const folder = await draftedMarkerJob();
    const cases: [Record<string, string>, RegExp][] = [
      [{ HOME: HOME_DAMAGED, ...KEYS }, /Cannot tell whether you turned tracking off: .*is not a JSON object/],
      [{ ...KEYS }, /Cannot tell whether you turned tracking off: neither HOME/],
      [{ ...TRACED, BRIEFRENDER_TRACKING: 'off' }, /BRIEFRENDER_TRACKING is no longer used/],
      [{ ...TRACED, LANGFUSE_BASE_URL: 'https://cloud.langfuse.com' }, /cloud/],
      [{ HOME, LANGFUSE_PUBLIC_KEY: 'public-not-real' }, /LANGFUSE_SECRET_KEY/],
    ];
    for (const [env, reason] of cases) {
      const result = await runWithoutLibraries(argvFor(folder), env);
      assert.equal(result.exitCode, exitCode);
      assert.match(result.stderr, reason);
      assert.match(result.stderr, new RegExp(`^This ${command} is not recorded\\. [^\\n]+\\n$`));
      assert.doesNotMatch(result.stdout, /trac(e|ing)/i);
    }
  });

  test(`${command}: libraries that cannot be loaded, or a server that is down, change neither exit code nor files`, async () => {
    const folder = await draftedMarkerJob();
    const blocked = await runWithoutLibraries(argvFor(folder), TRACED);
    assert.equal(blocked.exitCode, exitCode);
    assert.equal(blocked.stderr, `This ${command} is not recorded: tracing could not be started.\n`);

    // Port 9 of this machine: nothing listens there.
    const down = await runMain(argvFor(folder), { ...TRACED, LANGFUSE_BASE_URL: 'http://127.0.0.1:9' });
    assert.equal(down.exitCode, exitCode);
    assert.equal(down.stderr, `The counts of this ${command} could not be sent to http://127.0.0.1:9 (the server could not be reached). The ${command} itself is not affected.\n`);
    assert.ok(existsSync(join(folder, command === 'check' ? 'plan.json' : 'video.mp4')));
  });

  test(`${command}: with only a trace storage set, a file with the counts and no text is written there`, async () => {
    const folder = await draftedMarkerJob();
    const store = newFolder();
    const result = await runMain(argvFor(folder), { HOME, BRIEFRENDER_TRACE_STORE: store, BRIEFRENDER_TRACE_CONTENT: '1' });
    assert.deepEqual([result.exitCode, result.stderr], [exitCode, '']);
    assert.ok(result.stdout.includes(`Adding counts of this ${command}, and no text, for the trace of its plan run, to ${store}. `), result.stdout);

    const [file = '', ...others] = await readdir(store);
    assert.deepEqual(others, []);
    const saved = await readFile(join(store, file), 'utf8');
    const { spans } = JSON.parse(saved).resourceSpans[0].scopeSpans[0];
    assert.equal(spans.length, 1);
    const { name, traceId, parentSpanId } = spans[0];
    assert.deepEqual([name, traceId, parentSpanId], [command === 'check' ? 'briefrender.check' : 'briefrender.result', PLAN_TRACE.traceId, PLAN_TRACE.rootSpanId]);
    const plan = await readPlan(folder);
    const words = plan.scenes.flatMap((scene) => scene.narration.text.toLowerCase().match(/[a-z]{5,}/g) ?? []);
    assert.ok(words.length > 5);
    for (const word of words) {
      assert.ok(!saved.toLowerCase().includes(word), word);
    }
  });

  test(`${command}: a storage that can never work costs one line that says why, and promises nothing`, async () => {
    const folder = await draftedMarkerJob();
    const aFile = join(folder, 'deck.json');
    const cases: [string, string][] = [
      [aFile, `The trace storage ${aFile} is not a folder.`],
      ['s3://my-bucket/traces', 'No region is set for the trace storage; set BRIEFRENDER_TRACE_STORE_REGION (many providers other than AWS use "auto" or "us-east-1").'],
    ];
    for (const [place, reason] of cases) {
      const result = await runMain(argvFor(folder), { HOME, BRIEFRENDER_TRACE_STORE: place });
      assert.equal(result.exitCode, exitCode);
      assert.equal(result.stderr, `This ${command} is not recorded. ${reason} To turn tracking off, run: npm run cli -- tracking off\n`);
      assert.doesNotMatch(result.stdout, /Adding counts/);
    }
    // No number was used up for a render that could not be recorded.
    assert.ok(!existsSync(join(folder, RENDER_COUNT_FILE)));
  });
}

test('render: the version of the code is the one from before the video was made', async () => {
  const folder = await draftedMarkerJob();
  const store = newFolder();
  const programs = newFolder();
  await mkdir(programs);
  const [before, afterwards] = ['a'.repeat(40), 'b'.repeat(40)];
  const git = `#!/bin/sh\nif [ -e '${join(folder, 'video.mp4')}' ]; then echo '# branch.oid ${afterwards}'; else echo '# branch.oid ${before}'; fi\n`;
  await writeFile(join(programs, 'git'), git, { mode: 0o755 });
  const result = await runMain(render720(folder), { HOME, BRIEFRENDER_TRACE_STORE: store, PATH: `${programs}:${process.env.PATH}` });
  assert.equal(result.exitCode, 0, result.stderr);
  const [file = ''] = await readdir(store);
  const saved = await readFile(join(store, file), 'utf8');
  assert.ok(saved.includes(before) && !saved.includes(afterwards));
});

test('a draft counts as edited when an edit was saved or its words changed, and only then has a share', async () => {
  const plan = await readPlan(markerJob);
  const draftedAt = new Date('2026-01-01T00:00:00Z');
  const draft: DraftRecord = { planTrace: PLAN_TRACE, draftedAt, revision: 0, scenes: draftScenes(plan) };
  const untouched = resultFacts(draft, plan, 1, draftedAt);
  assert.equal(untouched.edited, false);
  assert.ok(!('share_kept' in untouched));

  // An edit that changed no words, for example of a duration, or that was undone.
  const wordsKept = resultFacts(draft, { ...plan, revision: 1 }, 1, draftedAt);
  assert.deepEqual([wordsKept.edited, wordsKept.share_kept], [true, 1]);

  // A text editor changes the words but not the revision.
  const [first, ...others] = plan.scenes;
  assert.ok(first !== undefined);
  const rewordedScene = { ...first, narration: { ...first.narration, text: 'Other words.' } };
  const reworded = resultFacts(draft, { ...plan, scenes: [rewordedScene, ...others] }, 1, draftedAt);
  assert.deepEqual([reworded.edited, reworded.times_edited, reworded.share_kept], [true, 0, 0.5]);
});

test('what cannot be true is left out: a time before the draft, a revision below its own', async () => {
  const plan = await readPlan(markerJob);
  const draftedAt = new Date('2026-01-01T00:00:00Z');
  const draft: DraftRecord = { planTrace: PLAN_TRACE, draftedAt, revision: 2, scenes: [] };
  const early = resultFacts(draft, plan, 1, new Date('2025-12-31T00:00:00Z'));
  assert.ok(!('times_edited' in early) && !('seconds_since_draft' in early));
  const later = resultFacts({ ...draft, revision: 0 }, { ...plan, revision: 3 }, 1, new Date('2026-01-01T00:01:30Z'));
  assert.deepEqual([later.times_edited, later.seconds_since_draft], [3, 90]);
});
