// The `voice` command: plan.json in a job folder -> one audio file per scene with narration, and
// voice.json, which records them for the render command. It never changes plan.json, makes no
// network call and costs nothing (where a paid voice would go is marked in voice-driver.ts).
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { parseVideoPlan } from '../../../packages/contracts/src/video-plan.ts';
import type { VideoPlan } from '../../../packages/contracts/src/video-plan.ts';
import { filesDriver } from '../../media-executor/src/voice/files-driver.ts';
import { produceVoice } from '../../media-executor/src/voice/produce-voice.ts';
import type { VoiceRunResult } from '../../media-executor/src/voice/produce-voice.ts';
import { sayDriver } from '../../media-executor/src/voice/say-driver.ts';
import { silenceDriver } from '../../media-executor/src/voice/silence-driver.ts';
import type { VoiceDriver, VoiceDriverName } from '../../media-executor/src/voice/voice-driver.ts';
import { VOICE_FILE } from '../../media-executor/src/voice/voice-file.ts';
import { damageWarning } from '../../media-executor/src/voice/voice-issues.ts';
import type { VoiceIssue } from '../../media-executor/src/voice/voice-issues.ts';
import type { CliIo } from './cli.ts';
import { fileSystemError } from './plan-files.ts';
import { readInput } from './render-command.ts';

export const VOICE_USAGE_LINE = 'Usage: npm run cli -- voice <folder> --driver say|files|silence [--voice <name>]';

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
  driver: Exclude<VoiceDriverName, 'elevenlabs'>;
  voice: string | null;
}

function isDriverName(value: string | undefined): value is VoiceArguments['driver'] {
  return value === 'say' || value === 'files' || value === 'silence';
}

// argv is what follows 'voice'. Null is bad usage: no folder, no known driver, an unknown
// option, or --voice with a driver that has no voices.
function parseVoiceArguments(argv: string[]): VoiceArguments | null {
  let parsed;
  try {
    parsed = parseArgs({ args: argv, allowPositionals: true, options: { driver: { type: 'string' }, voice: { type: 'string' } } });
  } catch {
    return null;
  }
  const folder = parsed.positionals[0];
  if (parsed.positionals.length !== 1 || folder === undefined || folder.trim() === '') {
    return null;
  }
  const driver = parsed.values.driver;
  const voice = parsed.values.voice ?? null;
  if (!isDriverName(driver) || (voice !== null && driver !== 'say')) {
    return null;
  }
  return { folder, driver, voice };
}

function chooseDriver(args: VoiceArguments, plan: VideoPlan, tools: VoiceTools): { driver: VoiceDriver } | { issue: VoiceIssue } {
  switch (args.driver) {
    case 'say':
      // As the reference: the plan's voice is used unless this run names one.
      return sayDriver(args.voice ?? plan.voice_id, tools.say);
    case 'files':
      return { driver: filesDriver() };
    case 'silence':
      return { driver: silenceDriver() };
  }
}

function printRefusal(io: CliIo, issues: VoiceIssue[]): void {
  io.stderr.write(`Cannot make the voice track: ${issues.length} problem(s) found. ${VOICE_FILE} was not written.\n`);
  for (const issue of issues) {
    io.stderr.write(`  ${issue.message}\n`);
  }
}

export async function runVoiceCommand(argv: string[], io: CliIo, options: { tools?: VoiceTools } = {}): Promise<number> {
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
  const chosen = chooseDriver(args, plan, tools);
  if ('issue' in chosen) {
    printRefusal(io, [chosen.issue]);
    return EXIT_FAILED;
  }

  let result: VoiceRunResult;
  try {
    result = await produceVoice({ jobFolder: args.folder, plan, driver: chosen.driver, ffprobe: tools.ffprobe });
  } catch (error) {
    const problem = fileSystemError(error);
    if (problem === null) throw error;
    io.stderr.write(`Cannot write output: ${problem.path ?? args.folder} (${problem.code})\n`);
    return EXIT_FAILED;
  }
  if (result.status === 'refused') {
    printRefusal(io, result.issues);
    return EXIT_FAILED;
  }

  for (const entry of result.entries.filter((candidate) => candidate.maybe_damaged === true)) {
    io.stderr.write(`${damageWarning(entry.scene_id, entry.file)}\n`);
  }
  const totalMs = result.entries.reduce((sum, entry) => sum + entry.duration_ms, 0);
  const counts = `${result.entries.length} scenes with narration, ${result.madeCount} made, ${result.keptCount} unchanged`;
  io.stdout.write(`Voice (${args.driver}): ${counts}, ${(totalMs / 1000).toFixed(2)} s of audio\n`);
  io.stdout.write(`Wrote ${join(args.folder, VOICE_FILE)}\n`);
  return EXIT_OK;
}
