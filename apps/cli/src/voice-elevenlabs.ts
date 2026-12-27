// `voice --driver elevenlabs`: a paid voice, so it works like `plan`. Without --confirm-cost it
// prints what would be sent and the most it can cost, and sends nothing. With the digest from
// that preview it sends exactly that. When every scene already has its audio, nothing needs to
// be sent and voice.json is written at once.
import { realpath } from 'node:fs/promises';
import type { VideoPlan } from '../../../packages/contracts/src/video-plan.ts';
import { quoted } from '../../../packages/contracts/src/printable-text.ts';
import { createSpeechClient } from '../../media-executor/src/voice/elevenlabs/client.ts';
import { sendApprovedScenes } from '../../media-executor/src/voice/elevenlabs/paid-run.ts';
import type { PaidRunResult, SpeechCallRecord } from '../../media-executor/src/voice/elevenlabs/paid-run.ts';
import { previewSpeech } from '../../media-executor/src/voice/elevenlabs/preview.ts';
import type { VoicePreview } from '../../media-executor/src/voice/elevenlabs/preview.ts';
import { SPEECH_PRICES, speechCostUsd, speechModel } from '../../media-executor/src/voice/elevenlabs/prices.ts';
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
import { charactersWithOutcome, costHistoryIsLink, keepRecordOfKilledRun, VOICE_COST_FILE, writeVoiceCost } from './voice-cost.ts';
import type { VoiceRunOutcome } from './voice-cost.ts';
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
  // Replaced only by tests.
  requestTimeoutMs?: number;
  lastReplyWaitMs?: number;
}

export interface ElevenLabsArguments {
  folder: string;
  voice: string;
  model: string;
  confirmedDigest: string | null;
}

// ── The preview ──────────────────────────────────────────────────────────────

function ownRecordingLines(survey: VoiceSurvey): string[] {
  const recorded = [...survey.entries.values()].filter((entry) => entry.driver === 'files');
  return recorded.map((entry) => `Scene ${quoted(entry.scene_id)} uses your own recording ${quoted(entry.file)}; it is not sent.`);
}

function previewLines(preview: VoicePreview, survey: VoiceSurvey): string[] {
  const paidBefore = [...survey.entries.values()].filter((entry) => entry.driver === 'elevenlabs').length;
  return [
    `Voice preview for ElevenLabs: voice ${quoted(preview.voice)}, model ${preview.model}. Nothing has been sent.`,
    ...ownRecordingLines(survey),
    ...(paidBefore === 0 ? [] : [`Already saved, so not sent again: ${paidBefore} scene(s).`]),
    'Would be sent, as the text of the narration:',
    ...preview.scenes.map((scene) => `  ${quoted(scene.sceneId)}  ${scene.characters} characters`),
    `Total: ${preview.requests} request(s), ${preview.characters} characters, at most ${dollarsRoundedUp(preview.maxCostUsd)}`,
    `Price: $${preview.usdPer1000Characters.toFixed(2)} per 1,000 characters (${SPEECH_PRICES.source}, read ${SPEECH_PRICES.readOn}).`,
    `To send exactly this, repeat the command with: --confirm-cost ${preview.digest}`,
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
    return 'The cost confirmation does not match what this run would send. Nothing was sent. Run without --confirm-cost and confirm the digest it prints.';
  }
  if (await costHistoryIsLink(realJobFolder)) {
    return 'voice-cost-history.jsonl is a link, so the cost would be recorded somewhere else. Nothing was sent. Remove that link.';
  }
  if ((await prepareClipFolder(realJobFolder)) === 'outside') {
    return `${voiceFolderOutside().message} Nothing was sent.`;
  }
  return null;
}

function costLines(preview: VoicePreview, records: readonly SpeechCallRecord[]): string[] {
  const dollarsFor = (characters: number): string => dollarsRoundedUp(speechCostUsd(characters, { usdPer1000Characters: preview.usdPer1000Characters, maxCharacters: characters }));
  const savedCharacters = charactersWithOutcome(records, ['saved']);
  const uncertain = records.filter((record) => record.outcome === 'uncertain');
  const lines = [`Cost at the listed price: ${dollarsFor(savedCharacters)} (approved at most ${dollarsRoundedUp(preview.maxCostUsd)})`];
  if (uncertain.length > 0) {
    const scenes = uncertain.map((record) => quoted(record.sceneId)).join(', ');
    lines.push(`Scene ${scenes} may have cost up to ${dollarsFor(charactersWithOutcome(records, ['uncertain']))} more; that is not known.`);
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
    });
    const outcomes: Record<PaidRunResult['status'], VoiceRunOutcome> = { finished: 'ok', failed: 'failed', interrupted: 'interrupted' };
    await writeVoiceCost(folder, preview, records, signal === null ? outcomes[result.status] : 'interrupted');
    return { result, signal, records };
  } finally {
    clearTimeout(waitTimer);
    stopListening?.();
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

async function runPaid(args: ElevenLabsArguments, survey: VoiceSurvey, preview: VoicePreview, environment: VoiceEnvironment, io: CliIo): Promise<number> {
  const refusal = await refusalBeforeSending(args, preview, survey.work.realJobFolder, environment.elevenLabsApiKey);
  if (refusal !== null) {
    io.stderr.write(`${refusal}\n`);
    return EXIT_FAILED;
  }
  await keepRecordOfKilledRun(survey.work.realJobFolder);
  const { result, signal, records } = await sendWithRecord(args, survey, preview, environment.elevenLabsApiKey ?? '', environment, io);
  if (result.status === 'finished' && signal === null) {
    const exitCode = await finishTrack(args, survey, io);
    printLines(io.stdout, costLines(preview, records));
    return exitCode;
  }

  if (result.status === 'failed') {
    io.stderr.write(`${result.issue.message}\n`);
  }
  io.stderr.write('The voice track is not finished, and voice.json was not changed. Clips already saved are kept: run the command again without --confirm-cost to see what is left.\n');
  printLines(io.stdout, costLines(preview, records));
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
    printLines(io.stdout, [...ownRecordingLines(survey), 'Every scene has its audio already, so nothing was sent and nothing was paid.']);
    return finishTrack(args, survey, io);
  }

  const preview = previewSpeech({ planId: plan.id, voice: args.voice, model: args.model, price }, survey.toSend);
  if (args.confirmedDigest === null) {
    printLines(io.stdout, previewLines(preview, survey));
    return EXIT_OK;
  }
  try {
    return await runPaid(args, survey, preview, environment, io);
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
