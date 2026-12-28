// The `voice` command: plan.json in a job folder -> one audio file per scene with narration, and
// voice.json, which records them for the render command. It never changes plan.json.
// Only the elevenlabs driver uses the network and costs money, and only with --confirm-cost
// (voice-elevenlabs.ts).
import { realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { parseVideoPlan } from '../../../packages/contracts/src/video-plan.ts';
import type { VideoPlan } from '../../../packages/contracts/src/video-plan.ts';
import { DEFAULT_SPEECH_MODEL } from '../../media-executor/src/voice/elevenlabs/prices.ts';
import { driversForPaidScenes } from '../../media-executor/src/voice/elevenlabs/survey.ts';
import { filesDriver } from '../../media-executor/src/voice/files-driver.ts';
import { findRecordingsForOtherWords } from '../../media-executor/src/voice/other-words.ts';
import { produceVoice } from '../../media-executor/src/voice/produce-voice.ts';
import type { VoiceRunResult } from '../../media-executor/src/voice/produce-voice.ts';
import { sayDriver } from '../../media-executor/src/voice/say-driver.ts';
import { silenceDriver } from '../../media-executor/src/voice/silence-driver.ts';
import type { VoiceDriver, VoiceDriverName } from '../../media-executor/src/voice/voice-driver.ts';
import type { VoiceIssue } from '../../media-executor/src/voice/voice-issues.ts';
import type { CliIo } from './cli.ts';
import { readInput } from './job-manifest.ts';
import type { OutcomeTracking } from './outcome-recording.ts';
import { fileSystemError } from './plan-files.ts';
import { runElevenLabsVoice } from './voice-elevenlabs.ts';
import type { PaidVoiceRun, VoiceEnvironment } from './voice-elevenlabs.ts';
import { printVoiceRefusal, printVoiceTrack } from './voice-output.ts';
import { prepareVoiceRecording, recordPaidVoice } from './voice-recording.ts';

export const VOICE_USAGE_LINE = 
  'Usage: npm run cli -- voice <folder> (--driver say|files|silence [--voice <name>] | --driver elevenlabs --voice <voice id> [--model <id>] [--confirm-cost <digest>])';

const EXIT_OK = 0;
const EXIT_FAILED = 1;
const EXIT_USAGE = 2;

// Programs a test replaces; each is looked up on PATH when left out.
export interface VoiceTools {
  say?: string;
  ffprobe?: string;
}

interface VoiceArguments {
  folder: string;
  driver: VoiceDriverName;
  voice: string | null;
  // Only for elevenlabs.
  model: string;
  confirmedDigest: string | null;
}

// A voice id goes into the address of the request.
export const ELEVENLABS_VOICE_ID = /^[A-Za-z0-9_-]{1,64}$/;

function isDriverName(value: string | undefined): value is VoiceDriverName {
  return value === 'say' || value === 'files' || value === 'silence' || value === 'elevenlabs';
}

// argv is what follows 'voice'. Null is bad usage: no folder, no known driver, an unknown
// option, --voice with a driver that has no voices, an elevenlabs run with no voice id, or one of
// its options with another driver.
function parseVoiceArguments(argv: string[]): VoiceArguments | null {
  let parsed;
  try {
    parsed = parseArgs({ args: argv, allowPositionals: true, options: { driver: { type: 'string' }, voice: { type: 'string' }, model: { type: 'string' }, 'confirm-cost': { type: 'string' } } });
  } catch {
    return null;
  }
  const folder = parsed.positionals[0];
  if (parsed.positionals.length !== 1 || folder === undefined || folder.trim() === '') {
    return null;
  }
  const driver = parsed.values.driver;
  const voice = parsed.values.voice ?? null;
  const { model, 'confirm-cost': confirmedDigest } = parsed.values;
  if (!isDriverName(driver)) {
    return null;
  }
  if (driver === 'elevenlabs') {
    const hasVoiceId = voice !== null && ELEVENLABS_VOICE_ID.test(voice);
    return hasVoiceId ? { folder, driver, voice, model: model ?? DEFAULT_SPEECH_MODEL, confirmedDigest: confirmedDigest ?? null } : null;
  }
  const hasPaidOption = model !== undefined || confirmedDigest !== undefined;
  if (hasPaidOption || (voice !== null && driver !== 'say')) {
    return null;
  }
  return { folder, driver, voice, model: '', confirmedDigest: null };
}

function chooseFreeDriver(args: VoiceArguments, driver: Exclude<VoiceDriverName, 'elevenlabs'>, plan: VideoPlan, tools: VoiceTools): { driver: VoiceDriver } | { issue: VoiceIssue } {
  switch (driver) {
    case 'say':
      // As the reference: the plan's voice is used unless this run names one.
      return sayDriver(args.voice ?? plan.voice_id, tools.say);
    case 'files':
      return { driver: filesDriver() };
    case 'silence':
      return { driver: silenceDriver() };
  }
}

// Used when the caller passes no environment: no key, and a fetch that refuses.
const NO_NETWORK: VoiceEnvironment = {
  elevenLabsApiKey: undefined,
  fetch: async () => {
    throw new Error('No network access was given to this command.');
  },
};

function cannotWrite(io: CliIo, folder: string, error: unknown): number {
  const problem = fileSystemError(error);
  if (problem === null) throw error;
  io.stderr.write(`Cannot write output: ${problem.path ?? folder} (${problem.code})\n`);
  return EXIT_FAILED;
}

// Previews or sends; what was sent is added to the trace once the work and its files are done.
async function runPaidDriver(args: VoiceArguments, plan: VideoPlan, io: CliIo, options: VoiceCommandOptions): Promise<number> {
  const speech = { folder: args.folder, voice: args.voice ?? '', model: args.model, confirmedDigest: args.confirmedDigest };
  const isPreview = args.confirmedDigest === null;
  const recording = isPreview ? null : await prepareVoiceRecording(args.folder, options.tracking);
  // One at most.
  const paidRuns: PaidVoiceRun[] = [];
  const environment = { ...(options.environment ?? NO_NETWORK), onPaidRun: (run: PaidVoiceRun) => void paidRuns.push(run) };
  try {
    return await runElevenLabsVoice(speech, plan, environment, io, options.tools?.ffprobe);
  } catch (error) {
    return cannotWrite(io, args.folder, error);
  } finally {
    // Also after an unexpected error, which cannotWrite throws again: the money is spent.
    const [paidRun] = paidRuns;
    if (recording !== null && paidRun !== undefined) {
      const record = () => recordPaidVoice(io, recording, paidRun);
      await (options.recordLater === undefined ? record() : options.recordLater(record));
    }
  }
}

export interface VoiceCommandOptions {
  tools?: VoiceTools;
  environment?: VoiceEnvironment;
  // Only a paid run is recorded. The caller sends what was recorded, with flushTracing.
  tracking?: OutcomeTracking;
  // Takes over recording a paid run, for a caller in whose process other voice runs may end at the
  // same moment. It is told before the command ends, and the command does not wait for it.
  recordLater?: (record: () => Promise<void>) => void;
}

export async function runVoiceCommand(argv: string[], io: CliIo, options: VoiceCommandOptions = {}): Promise<number> {
  const args = parseVoiceArguments(argv);
  if (args === null) {
    io.stderr.write(`${VOICE_USAGE_LINE}\n`);
    return EXIT_USAGE;
  }
  const planRead = await readInput(join(args.folder, 'plan.json'), 'plan', 'a video plan', parseVideoPlan);
  if ('problem' in planRead) {
    io.stderr.write(`${planRead.problem}\n`);
    return EXIT_FAILED;
  }
  const plan = planRead.value;
  const tools = options.tools ?? {};
  if (args.driver === 'elevenlabs') {
    return runPaidDriver(args, plan, io, options);
  }
  const chosen = chooseFreeDriver(args, args.driver, plan, tools);
  if ('issue' in chosen) {
    printVoiceRefusal(io, [chosen.issue]);
    return EXIT_FAILED;
  }

  let result: VoiceRunResult;
  try {
    if (args.driver === 'files') {
      const otherWords = await findRecordingsForOtherWords(await realpath(args.folder), plan);
      if (otherWords.length > 0) {
        printVoiceRefusal(io, otherWords);
        return EXIT_FAILED;
      }
    }
    // A scene without a recording keeps the clip already paid for it.
    const sceneDrivers = args.driver === 'files' ? await driversForPaidScenes(args.folder, plan) : undefined;
    result = await produceVoice({ jobFolder: args.folder, plan, driver: chosen.driver, sceneDrivers, ffprobe: tools.ffprobe });
  } catch (error) {
    return cannotWrite(io, args.folder, error);
  }
  if (result.status === 'refused') {
    printVoiceRefusal(io, result.issues);
    return EXIT_FAILED;
  }

  printVoiceTrack(io, args.folder, args.driver, result);
  return EXIT_OK;
}
