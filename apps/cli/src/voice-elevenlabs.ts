// `voice --driver elevenlabs`: a paid voice, so it works like `plan`. Without --confirm-cost it
// prints what would be sent and the most it can cost, and sends nothing. With the digest from
// that preview it sends exactly that. When every scene already has its audio, nothing needs to
// be sent and voice.json is written at once.
import { realpath } from 'node:fs/promises';
import type { VideoPlan } from '../../../packages/contracts/src/video-plan.ts';
import { LONG_TEXT, quoted } from '../../../packages/contracts/src/printable-text.ts';
import { createSpeechClient } from '../../media-executor/src/voice/elevenlabs/client.ts';
import { sendApprovedScenes } from '../../media-executor/src/voice/elevenlabs/paid-run.ts';
import type { PaidRunResult, SpeechCallRecord } from '../../media-executor/src/voice/elevenlabs/paid-run.ts';
import { previewSpeech } from '../../media-executor/src/voice/elevenlabs/preview.ts';
import type { VoicePreview } from '../../media-executor/src/voice/elevenlabs/preview.ts';
import { SPEECH_PRICES, speechModel } from '../../media-executor/src/voice/elevenlabs/prices.ts';
import type { SpeechModel } from '../../media-executor/src/voice/elevenlabs/prices.ts';
import { prepareClipFolder } from '../../media-executor/src/voice/elevenlabs/saved-clips.ts';
import { createSpeechGuard } from '../../media-executor/src/voice/elevenlabs/spending-guard.ts';
import { surveyVoice } from '../../media-executor/src/voice/elevenlabs/survey.ts';
import type { VoiceSurvey } from '../../media-executor/src/voice/elevenlabs/survey.ts';
import { writeVoiceFile } from '../../media-executor/src/voice/produce-voice.ts';
import { voiceFolderOutside } from '../../media-executor/src/voice/voice-issues.ts';
import { dollarsRoundedUp } from '../../orchestrator/gateway/usage-ledger.ts';
import type { CliIo } from './cli.ts';
import type { InterruptSignal, PlanEnvironment } from './plan-command.ts';
import { fileSystemError } from './plan-files.ts';
import { charactersWithOutcome, keepEarlierRecord, VOICE_COST_FILE, VOICE_COST_HISTORY_FILE, writeVoiceCost } from './voice-cost.ts';
import type { VoiceRunOutcome } from './voice-cost.ts';
import { readVoiceCostState } from './voice-cost-state.ts';
import type { VoiceCostState } from './voice-cost-state.ts';
import { withVoiceLock } from './voice-lock.ts';
import { printVoiceRefusal, printVoiceTrack } from './voice-output.ts';

const EXIT_OK = 0;
const EXIT_FAILED = 1;
// As a shell reports a program ended by a signal: 128 and the signal's number.
const INTERRUPTED_EXIT_CODES: Record<InterruptSignal, number> = { SIGHUP: 129, SIGINT: 130, SIGTERM: 143 };

// After an interruption the reply already on its way is waited for this long: it has probably
// been paid for, and usually arrives within seconds.
const LAST_REPLY_WAIT_MS = 10_000;

// What this command may use of the outside world; see PlanEnvironment.
export interface VoiceEnvironment {
  elevenLabsApiKey: string | undefined;
  fetch: typeof fetch;
  onInterrupt?: PlanEnvironment['onInterrupt'];
  // Told of each preview besides its being printed: the script editor page asks for the approval
  // with a button of its own.
  onPreview?: (shown: ShownPreview) => void;
  // Told once of a run that was approved and began, however it ended.
  onPaidRun?: (run: PaidVoiceRun) => void;
  // Replaced only by tests.
  requestTimeoutMs?: number;
  lastReplyWaitMs?: number;
}

export interface ShownPreview {
  preview: VoicePreview;
  // All that was printed but the last line, which says how to approve on the command line.
  lines: string[];
}

export interface PaidVoiceRun {
  preview: VoicePreview;
  outcome: Exclude<VoiceRunOutcome, 'in_progress'>;
  records: readonly SpeechCallRecord[];
  startedAt: Date;
  endedAt: Date;
}

export interface ElevenLabsArguments {
  folder: string;
  voice: string;
  model: string;
  confirmedDigest: string | null;
}

// ── The preview ──────────────────────────────────────────────────────────────

// The scenes whose audio a person made or edited: they are never sent, and this says so.
function ownAudioLines(survey: VoiceSurvey): string[] {
  const recorded = [...survey.entries.values()].filter((entry) => entry.driver === 'files');
  return [
    ...recorded.map((entry) => `Scene ${quoted(entry.scene_id)} uses your own recording ${quoted(entry.file)}; it is not sent.`),
    ...survey.editedClips.map(
      (entry) => `Scene ${quoted(entry.scene_id)} uses its paid audio ${quoted(entry.file, LONG_TEXT)}, which was edited since it was saved; it is kept like a recording of your own and not sent.`,
    ),
  ];
}

function dollarsFor(characters: number, preview: VoicePreview): string {
  return dollarsRoundedUp((characters * preview.usdPer1000Characters) / 1000);
}

type PreviewedScene = VoicePreview['scenes'][number];

function scenesBilledBefore(preview: VoicePreview, costState: VoiceCostState): PreviewedScene[] {
  return preview.scenes.filter((scene) => costState.possiblyBilled.has(scene.sceneId));
}

// What a person must know before paying again: an earlier request may have been billed too.
function billedBeforeLines(preview: VoicePreview, costState: VoiceCostState): string[] {
  return [
    ...scenesBilledBefore(preview, costState).map(
      (scene) =>
        `Warning: scene ${quoted(scene.sceneId)} was sent before without its audio being saved, so it may already have been billed. ` +
        `Sending it again could cost up to ${dollarsFor(scene.characters, preview)} a second time.`,
    ),
    ...costState.unreadableFiles.map((file) => `Warning: part of ${file} cannot be read, so scenes that may already have been billed can be missing here. Check your ElevenLabs usage.`),
  ];
}

function previewLines(preview: VoicePreview, survey: VoiceSurvey, costState: VoiceCostState): string[] {
  const paidClips = [...survey.entries.values()].filter((entry) => entry.driver === 'elevenlabs');
  const paidBefore = paidClips.length - survey.editedClips.length;
  return [
    `Voice preview for ElevenLabs: voice ${quoted(preview.voice)}, model ${preview.model}. This preview sends nothing.`,
    ...ownAudioLines(survey),
    ...(paidBefore === 0 ? [] : [`Already saved, so not sent again: ${paidBefore} scene(s).`]),
    'Would be sent, as the text of the narration:',
    ...preview.scenes.map((scene) => `  ${quoted(scene.sceneId)}  ${scene.characters} characters`),
    ...billedBeforeLines(preview, costState),
    `Total: ${preview.requests} request(s), ${preview.characters} characters, at most ${dollarsRoundedUp(preview.maxCostUsd)}`,
    `Price: $${preview.usdPer1000Characters.toFixed(2)} per 1,000 characters (${SPEECH_PRICES.source}, read ${SPEECH_PRICES.readOn}).`,
  ];
}

// ── The paid run ─────────────────────────────────────────────────────────────

// Why nothing may be sent, or null. Everything here is checked before the first request.
async function refusalBeforeSending(args: ElevenLabsArguments, preview: VoicePreview, realJobFolder: string, apiKey: string | undefined): Promise<string | null> {
  if (apiKey === undefined || apiKey === '') {
    return 'ELEVENLABS_API_KEY is not set. Nothing was sent.';
  }
  // A key with a line break or a space cannot be a header, and is a paste gone wrong.
  if (!/^[\x21-\x7e]{1,500}$/.test(apiKey)) {
    return 'ELEVENLABS_API_KEY holds characters that a key cannot have, such as a space or a line break. Nothing was sent.';
  }
  if (args.confirmedDigest !== preview.digest) {
    // The expected digest is not printed: it must come from a preview the owner read.
    return 'The cost confirmation does not match what this run would send. Nothing was sent. An approval works only once, and not after a change. Run without --confirm-cost and confirm the digest it prints.';
  }
  if ((await prepareClipFolder(realJobFolder)) === 'outside') {
    return `${voiceFolderOutside().message} Nothing was sent.`;
  }
  return null;
}

function costLines(preview: VoicePreview, records: readonly SpeechCallRecord[], costState: VoiceCostState): string[] {
  const savedCharacters = charactersWithOutcome(records, ['saved']);
  const uncertain = records.filter((record) => record.outcome === 'uncertain');
  const lines = [`Cost at the listed price: ${dollarsFor(savedCharacters, preview)} (approved at most ${dollarsRoundedUp(preview.maxCostUsd)})`];
  if (uncertain.length > 0) {
    const scenes = uncertain.map((record) => quoted(record.sceneId)).join(', ');
    lines.push(`Scene ${scenes} may have cost up to ${dollarsFor(charactersWithOutcome(records, ['uncertain']), preview)} more; that is not known.`);
  }
  const billedBefore = scenesBilledBefore(preview, costState);
  if (billedBefore.length > 0) {
    const scenes = billedBefore.map((scene) => quoted(scene.sceneId)).join(', ');
    lines.push(`Not counted here: earlier requests for ${scenes}, which may have been billed too; see ${VOICE_COST_HISTORY_FILE}.`);
  }
  return [...lines, `The cost is recorded in ${VOICE_COST_FILE}.`];
}

interface PaidOutcome {
  result: PaidRunResult;
  signal: InterruptSignal | null;
  records: readonly SpeechCallRecord[];
}

// Sends the approved scenes with an ear for Ctrl-C. The listener stays until the cost files are
// written, so a second signal cannot cut the record short.
async function sendWithRecord(args: ElevenLabsArguments, survey: VoiceSurvey, preview: VoicePreview, apiKey: string, environment: VoiceEnvironment, io: CliIo): Promise<PaidOutcome> {
  const guard = createSpeechGuard({ maxRequests: preview.requests, maxCharacters: preview.characters });
  const abandon = new AbortController();
  let signal: InterruptSignal | null = null;
  let waitTimer: NodeJS.Timeout | undefined;
  const stopListening = environment.onInterrupt?.((heard) => {
    // A second signal changes nothing: the run is ending already.
    if (signal !== null) {
      return;
    }
    signal = heard;
    guard.stop('the run was interrupted');
    waitTimer = setTimeout(() => abandon.abort(), environment.lastReplyWaitMs ?? LAST_REPLY_WAIT_MS);
    io.stderr.write(`Interrupted by ${heard}: nothing more is sent; waiting a few seconds for the last reply.\n`);
  });

  let records: readonly SpeechCallRecord[] = [];
  // Stays so when the disk fails.
  let outcome: PaidVoiceRun['outcome'] = 'failed';
  const startedAt = new Date();
  const folder = survey.work.realJobFolder;
  const send = createSpeechClient({ apiKey, fetch: environment.fetch, timeoutMs: environment.requestTimeoutMs });
  try {
    const result = await sendApprovedScenes({
      survey,
      voice: args.voice,
      model: args.model,
      send,
      guard,
      abandon: abandon.signal,
      saveRecords: async (latest) => {
        records = latest;
        await writeVoiceCost(folder, preview, latest, 'in_progress');
      },
      report: (issue) => io.stderr.write(`${issue.message}\n`),
    });
    const outcomes: Record<PaidRunResult['status'], PaidVoiceRun['outcome']> = { finished: 'ok', failed: 'failed', interrupted: 'interrupted' };
    outcome = signal === null ? outcomes[result.status] : 'interrupted';
    await writeVoiceCost(folder, preview, records, outcome);
    return { result, signal, records };
  } finally {
    clearTimeout(waitTimer);
    stopListening?.();
    environment.onPaidRun?.({ preview, outcome, records, startedAt, endedAt: new Date() });
  }
}

// ── The command ──────────────────────────────────────────────────────────────

function printLines(stream: CliIo['stdout'], lines: string[]): void {
  for (const line of lines) {
    stream.write(`${line}\n`);
  }
}

async function finishTrack(args: ElevenLabsArguments, survey: VoiceSurvey, io: CliIo): Promise<number> {
  const entries = survey.narrated.flatMap((scene) => survey.entries.get(scene.id) ?? []);
  await writeVoiceFile(survey.work.realJobFolder, entries, survey.earlierFiles);
  const madeCount = survey.toSend.length;
  printVoiceTrack(io, args.folder, 'elevenlabs', { entries, madeCount, keptCount: entries.length - madeCount });
  return EXIT_OK;
}

async function runPaid(args: ElevenLabsArguments, survey: VoiceSurvey, preview: VoicePreview, costState: VoiceCostState, environment: VoiceEnvironment, io: CliIo): Promise<number> {
  const refusal = await refusalBeforeSending(args, preview, survey.work.realJobFolder, environment.elevenLabsApiKey);
  if (refusal !== null) {
    io.stderr.write(`${refusal}\n`);
    return EXIT_FAILED;
  }
  await keepEarlierRecord(survey.work.realJobFolder);
  const { result, signal, records } = await sendWithRecord(args, survey, preview, environment.elevenLabsApiKey ?? '', environment, io);
  if (result.status === 'finished' && signal === null) {
    const exitCode = await finishTrack(args, survey, io);
    printLines(io.stdout, costLines(preview, records, costState));
    return exitCode;
  }

  io.stderr.write('The voice track is not finished, and voice.json was not changed. Clips already saved are kept: run the command again without --confirm-cost to see what is left.\n');
  printLines(io.stdout, costLines(preview, records, costState));
  return signal === null ? EXIT_FAILED : INTERRUPTED_EXIT_CODES[signal];
}

// Surveys the folder, then previews or sends. Runs while holding the folder's lock.
async function surveyAndRun(args: ElevenLabsArguments, plan: VideoPlan, price: SpeechModel, environment: VoiceEnvironment, io: CliIo, realJobFolder: string, ffprobe: string): Promise<number> {
  const surveyed = await surveyVoice({ jobFolder: realJobFolder, plan, voice: args.voice, model: args.model, ffprobe });
  if ('issues' in surveyed) {
    printVoiceRefusal(io, surveyed.issues);
    io.stderr.write('Nothing was sent.\n');
    return EXIT_FAILED;
  }
  const survey = surveyed.survey;
  if (survey.toSend.length === 0) {
    printLines(io.stdout, [...ownAudioLines(survey), 'Every scene has its audio already, so nothing was sent and nothing was paid.']);
    return finishTrack(args, survey, io);
  }

  const costRead = await readVoiceCostState(realJobFolder);
  if ('problem' in costRead) {
    io.stderr.write(`${costRead.problem}\n`);
    return EXIT_FAILED;
  }
  const costState = costRead.state;
  const preview = previewSpeech({ planId: plan.id, voice: args.voice, model: args.model, price, costRecordDigest: costState.digest }, survey.toSend);
  if (args.confirmedDigest === null) {
    const lines = previewLines(preview, survey, costState);
    printLines(io.stdout, [...lines, `To send exactly this, repeat the command with: --confirm-cost ${preview.digest}`]);
    environment.onPreview?.({ preview, lines });
    return EXIT_OK;
  }
  try {
    return await runPaid(args, survey, preview, costState, environment, io);
  } catch (error) {
    // The disk failed. Whatever was paid for before that is in voice-cost.json and in the clips.
    const problem = fileSystemError(error);
    if (problem === null) throw error;
    io.stderr.write(`Cannot write to the job folder (${problem.code}), so the run was stopped. Check ${VOICE_COST_FILE} for what was sent.\n`);
    return EXIT_FAILED;
  }
}

export async function runElevenLabsVoice(args: ElevenLabsArguments, plan: VideoPlan, environment: VoiceEnvironment, io: CliIo, ffprobe = 'ffprobe'): Promise<number> {
  const price = speechModel(args.model);
  if (price === null) {
    const known = Object.keys(SPEECH_PRICES.models).join(', ');
    io.stderr.write(`No price is known for the ElevenLabs model ${quoted(args.model)}, so it cannot be used. Use one of: ${known}.\n`);
    return EXIT_FAILED;
  }
  const realJobFolder = await realpath(args.folder);
  const locked = await withVoiceLock(realJobFolder, () => surveyAndRun(args, plan, price, environment, io, realJobFolder, ffprobe));
  if (!locked.ok) {
    io.stderr.write(`${locked.message}\n`);
    return EXIT_FAILED;
  }
  return locked.value;
}
