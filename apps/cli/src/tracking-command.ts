// The `tracking` command: says whether plan runs are recorded, and turns that on or off for
// the person signed in on this computer. See docs/tracing-with-langfuse.md. `tracking collect` is
// in tracking-collect-command.ts.
import { LONG_TEXT, printableLine } from '../../../packages/contracts/src/printable-text.ts';
import { oldVariableIsSet } from '../../orchestrator/gateway/langfuse-setup.ts';
import type { CliIo } from './cli.ts';
import type { PlanEnvironment } from './plan-command.ts';
import type { TrackingCollectEnvironment } from './tracking-collect-command.ts';
import { doNotTrackIsSet, findSettings, readSettings, storeTrackingChoice, unusableMessage } from './tracking-choice.ts';
import type { Replacement, SettingsPlace, TrackingWord } from './tracking-choice.ts';

export const TRACKING_USAGE_LINE = 'Usage: npm run cli -- tracking [on|off|status]';
export const TRACKING_COLLECT_USAGE_LINE = 'Usage: npm run cli -- tracking collect [<folder> | s3://<bucket>/<folder>] [--watch]';

const EXIT_OK = 0;
const EXIT_FAILED = 1;
const EXIT_USAGE = 2;

const ON_LINE = 'Tracking is on: plan runs are recorded on your own Langfuse server or in your own trace storage, if you have set one up.';
const OFF_LINE = 'Tracking is off: plan runs are not recorded.';
const DO_NOT_TRACK_LINE = 'Tracking is off: DO_NOT_TRACK is set, so plan runs are not recorded.';
const OLD_VARIABLE_LINE =
  'BRIEFRENDER_TRACKING is set, and plan stops while it is (except with --preview). It is no longer used: unset it, and choose with: npm run cli -- tracking off (or on)';

// argv is what follows 'tracking'.
export async function runTrackingCommand(argv: string[], io: CliIo, environment: TrackingCollectEnvironment): Promise<number> {
  if (argv[0] === 'collect') {
    // Loaded only here, because it loads a Langfuse library, which no other command may do unasked.
    const { runTrackingCollectCommand } = await import('./tracking-collect-command.ts');
    return runTrackingCollectCommand(argv.slice(1), io, environment);
  }

  const { env } = environment;
  const action = argv[0] ?? 'status';
  const isKnownAction = action === 'on' || action === 'off' || action === 'status';
  if (argv.length > 1 || !isKnownAction) {
    const collectUsage = TRACKING_COLLECT_USAGE_LINE.replace('Usage: ', '       ');
    io.stderr.write(`${TRACKING_USAGE_LINE}\n${collectUsage}\n`);
    return EXIT_USAGE;
  }

  const place = await findSettings(env);
  if (action !== 'status') {
    const stored = await storeChoice(place, action, io);
    if (!stored) return EXIT_FAILED;
  }
  const exitCode = await printStatus(place, env, io);
  if (action === 'off') {
    io.stdout.write('What was recorded earlier is not deleted.\n');
  }
  return exitCode;
}

function printNoHome(problem: string, io: CliIo): void {
  io.stderr.write(`There is no place for your tracking choice: ${problem}\n`);
}

async function storeChoice(place: SettingsPlace, choice: TrackingWord, io: CliIo): Promise<boolean> {
  if (place.kind === 'no-home') {
    printNoHome(place.problem, io);
    return false;
  }
  const result = await storeTrackingChoice(place.path, choice);
  if (!result.ok) {
    io.stderr.write(`${result.message}\n`);
    return false;
  }
  if (result.replacement !== null) {
    io.stdout.write(`${replacementLine(result.replacement)}\n`);
  }
  return true;
}

function replacementLine(replacement: Replacement): string {
  if (replacement.kind === 'fields-kept') {
    return 'The earlier tracking choice could not be used and was replaced. Other settings were kept.';
  }
  const replaced = 'The earlier settings file could not be used and was replaced.';
  return replacement.kind === 'copied'
    ? `${replaced} It is kept as ${printableLine(replacement.copyPath, LONG_TEXT)}.`
    : `${replaced} No copy of it could be kept (${replacement.code}).`;
}

async function printStatus(place: SettingsPlace, env: PlanEnvironment['env'], io: CliIo): Promise<number> {
  const doNotTrack = doNotTrackIsSet(env);
  const oldVariable = oldVariableIsSet(env);
  if (doNotTrack) {
    io.stdout.write(`${DO_NOT_TRACK_LINE}\n`);
  }
  if (place.kind === 'no-home') {
    printNoHome(place.problem, io);
    if (oldVariable && !doNotTrack) {
      io.stderr.write(`${OLD_VARIABLE_LINE}\n`);
    }
    return EXIT_FAILED;
  }
  const settings = await readSettings(place.path);
  if (settings.kind === 'unusable') {
    io.stderr.write(`${unusableMessage(settings)}\n`);
    return EXIT_FAILED;
  }

  const { tracking } = settings;
  const file = printableLine(place.path, LONG_TEXT);
  if (doNotTrack) {
    const storedLine =
      tracking === undefined
        ? `No choice of your own is stored in ${file}.`
        : `Your choice stored in ${file} is "${tracking}"; it counts once DO_NOT_TRACK is unset.`;
    io.stdout.write(`${storedLine}\n`);
    return EXIT_OK;
  }
  if (tracking === 'off') {
    io.stdout.write(`${OFF_LINE}\n`);
  } else if (oldVariable) {
    // ON_LINE would say that runs are recorded, and no run gets that far.
    io.stdout.write(`Tracking is on.\n${OLD_VARIABLE_LINE}\n`);
  } else {
    io.stdout.write(`${ON_LINE}\n`);
  }
  const whereLine = tracking === undefined ? `That is the default. Your own choice would be stored in ${file}.` : `This choice is stored in ${file}.`;
  io.stdout.write(`${whereLine}\n`);
  return EXIT_OK;
}
