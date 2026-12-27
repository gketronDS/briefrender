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
import { StoredFactCheckSchema } from '../../../packages/contracts/src/fact-check.ts';
import { parseVideoPlan } from '../../../packages/contracts/src/video-plan.ts';
import type { VideoPlan } from '../../../packages/contracts/src/video-plan.ts';
import { writeMarkerJob } from '../../media-executor/src/testing/marker-job.ts';
import { planFingerprint } from '../../orchestrator/director/plan-fingerprint.ts';
import { readInputDeck } from '../../orchestrator/director/testing/reference-runs.ts';
import type { PlanTrace } from '../../orchestrator/gateway/langfuse-run.ts';
import { flushTracing } from '../../orchestrator/gateway/langfuse-setup.ts';
import { MemoryTraceExporter } from '../../orchestrator/gateway/testing/memory-trace-exporter.ts';
import { runCli } from './cli.ts';
import { DRAFT_FILE, RENDER_COUNT_FILE, readDraft, rememberDraft } from './draft-record.ts';
import type { DraftRecord } from './draft-record.ts';
import { resultFacts } from './outcome-recording.ts';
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
  const { summary, unsupported_claims: unsupported } = StoredFactCheckSchema.parse(plan.fact_check);
  assert.deepEqual(metadataOf(span), {
    plan_revision: 0,
    failures: summary.failures.length,
    scenes: plan.scenes.length,
    scenes_compared: summary.scenes_compared,
    scenes_not_compared: summary.scenes_not_compared.length,
    sentences_audited: summary.sentences_audited,
    supported_claims: summary.sentences_audited - unsupported.length,
    unsupported_claims: unsupported.length,
    questions_asked: summary.questions_asked,
    questions_answered: summary.questions_answered,
    questions_unanswerable: summary.questions_unanswerable,
    elements_differing: summary.elements_differing.length,
    elements_not_compared: summary.elements_not_compared.length,
    annotate_chart_oneliner_version: '1',
    plan_narration_version: '1.0.0',
    plan_outline_version: '1.0.0',
  });

  const line = 'Adding counts of this check, and no text, to the trace of its plan run at http://localhost:3000. To turn tracking off, run: npm run cli -- tracking off\n';
  assert.equal(checked.stdout, untraced.stdout.replaceAll(untracedFolder, folder) + line);
  assert.deepEqual([checked.exitCode, checked.stderr], [untraced.exitCode, untraced.stderr]);
  assert.deepEqual(await readFile(join(folder, 'plan.json')), await readFile(join(untracedFolder, 'plan.json')));
});

test('render adds how much of the draft is left, once for each render, numbered', async () => {
  const folder = await draftedMarkerJob();
  const first = await run(render720(folder), TRACED);
  assert.equal(first.exitCode, 0, first.stderr);
  assert.deepEqual(first.spans.map((span) => span.name), ['briefrender.result']);
  assertOnTrace(first.spans[0], PLAN_TRACE);
  const { seconds_since_draft: seconds, ...firstFacts } = metadataOf(first.spans[0]);
  assert.ok(typeof seconds === 'number' && seconds >= 0 && seconds < 600);
  // The marker plan has one sentence in each of its first two scenes and none in the third.
  assert.deepEqual(firstFacts, {
    render_number: 1, plan_revision: 0, times_edited: 0,
    draft_sentences: 2, kept_sentences: 2, rewritten_sentences: 0, removed_sentences: 0, added_sentences: 0, share_kept: 1,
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
    render_number: 2, plan_revision: 1, times_edited: 1,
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

// The real program, in a process where loading a tracing library is an error.
function runWithoutLibraries(argv: string[], env: Record<string, string>) {
  return new Promise<{ exitCode: number; stdout: string; stderr: string }>((resolve) => {
    const nodeArgs = ['--import', REFUSE_LANGFUSE, MAIN, ...argv];
    const child = execFile(process.execPath, nodeArgs, { env: { PATH: process.env.PATH, ...env } }, (_error, stdout, stderr) => {
      resolve({ exitCode: child.exitCode ?? -1, stdout, stderr });
    });
  });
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
    const env = { PATH: process.env.PATH, ...TRACED, LANGFUSE_BASE_URL: 'http://127.0.0.1:9' };
    const down = await new Promise<{ exitCode: number | null; stderr: string }>((resolve) => {
      const child = execFile(process.execPath, [MAIN, ...argvFor(folder)], { env }, (_error, _stdout, stderr) => resolve({ exitCode: child.exitCode, stderr }));
    });
    assert.equal(down.exitCode, exitCode);
    assert.match(down.stderr, /^The trace of this run could not be sent to http:\/\/127\.0\.0\.1:9 [^\n]+\n$/);
    assert.ok(existsSync(join(folder, command === 'check' ? 'plan.json' : 'video.mp4')));
  });
}

test('what cannot be true is left out: a time before the draft, a revision below its own', async () => {
  const plan = await readPlan(markerJob);
  const draftedAt = new Date('2026-01-01T00:00:00Z');
  const draft: DraftRecord = { planTrace: PLAN_TRACE, draftedAt, revision: 2, scenes: [] };
  const early = resultFacts(draft, plan, 1, new Date('2025-12-31T00:00:00Z'));
  assert.ok(!('times_edited' in early) && !('seconds_since_draft' in early));
  const later = resultFacts({ ...draft, revision: 0 }, { ...plan, revision: 3 }, 1, new Date('2026-01-01T00:01:30Z'));
  assert.deepEqual([later.times_edited, later.seconds_since_draft], [3, 90]);
});
