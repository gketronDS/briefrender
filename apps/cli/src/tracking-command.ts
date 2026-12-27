// The `tracking` command: says whether plan runs are recorded, and turns that on or off for
// the person signed in on this computer. See docs/tracing-with-langfuse.md.
import { LONG_TEXT, printableLine } from '../../../packages/contracts/src/printable-text.ts';
import type { CliIo } from './cli.ts';
import type { PlanEnvironment } from './plan-command.ts';
import { NO_HOME_PROBLEM, doNotTrackIsSet, readSettings, settingsPath, storeTrackingChoice } from './tracking-choice.ts';
import type { TrackingWord } from './tracking-choice.ts';

export const TRACKING_USAGE_LINE = 'Usage: npm run cli -- tracking [on|off|status]';

const EXIT_OK = 0;
const EXIT_FAILED = 1;
const EXIT_USAGE = 2;

const ON_LINE = 'Tracking is on: plan runs are recorded on your own Langfuse server, if you have set one up.';
const OFF_LINE = 'Tracking is off: plan runs are not recorded.';
const DO_NOT_TRACK_LINE = 'Tracking is off: DO_NOT_TRACK is set, so plan runs are not recorded.';

// argv is what follows 'tracking'.
export async function runTrackingCommand(argv: string[], io: CliIo, env: PlanEnvironment['env']): Promise<number> {
  const action = argv[0] ?? 'status';
  const isKnownAction = action === 'on' || action === 'off' || action === 'status';
  if (argv.length > 1 || !isKnownAction) {
    io.stderr.write(`${TRACKING_USAGE_LINE}\n`);
    return EXIT_USAGE;
  }

  const path = settingsPath(env);
  if (action !== 'status') {
    const stored = await storeChoice(path, action, io);
    if (!stored) return EXIT_FAILED;
  }
  const exitCode = await printStatus(path, doNotTrackIsSet(env), io);
  if (action === 'off') {
    io.stdout.write('What was recorded earlier is not deleted.\n');
  }
  return exitCode;
}

function printNoHome(io: CliIo): void {
  io.stderr.write(`There is no place for your tracking choice: ${NO_HOME_PROBLEM}\n`);
}

async function storeChoice(path: string | null, choice: TrackingWord, io: CliIo): Promise<boolean> {
  if (path === null) {
    printNoHome(io);
    return false;
  }
  const result = await storeTrackingChoice(path, choice);
  if (!result.ok) {
    io.stderr.write(`${result.message}\n`);
    return false;
  }
  if (result.replacedUnusableFile) {
    io.stdout.write('The earlier settings file could not be used and was replaced.\n');
  }
  return true;
}

async function printStatus(path: string | null, doNotTrack: boolean, io: CliIo): Promise<number> {
  if (doNotTrack) {
    io.stdout.write(`${DO_NOT_TRACK_LINE}\n`);
  }
  if (path === null) {
    printNoHome(io);
    return EXIT_FAILED;
  }
  const settings = await readSettings(path);
  if (settings.kind === 'unusable') {
    io.stderr.write(`${settings.message}\n`);
    return EXIT_FAILED;
  }

  const { tracking } = settings;
  const file = printableLine(path, LONG_TEXT);
  if (doNotTrack) {
    const storedLine =
      tracking === undefined
        ? `No choice of your own is stored in ${file}.`
        : `Your choice stored in ${file} is "${tracking}"; it counts once DO_NOT_TRACK is unset.`;
    io.stdout.write(`${storedLine}\n`);
    return EXIT_OK;
  }
  io.stdout.write(`${tracking === 'off' ? OFF_LINE : ON_LINE}\n`);
  const whereLine = tracking === undefined ? `That is the default. Your own choice would be stored in ${file}.` : `This choice is stored in ${file}.`;
  io.stdout.write(`${whereLine}\n`);
  return EXIT_OK;
}
