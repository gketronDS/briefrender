// The `local` command: the services in Docker, and beside them the same loop as `npm run try`.
import { homedir } from 'node:os';
import { join } from 'node:path';
import { runTryCommand } from '../try-loop/try-command.ts';
import type { TrySettings } from '../try-loop/try-command.ts';
import { ServiceStarter } from './start-services.ts';
import type { ServiceSettings } from './start-services.ts';
import { stopServices } from './stop-services.ts';

const USAGE_LINE = 'Usage: npm run local -- [<folder>] [--branch <name>] [--port <n>]   or: npm run local -- stop';
const EXIT_USAGE = 2;
const DEFAULT_VIDEO = 'briefrender-videos/first';
const HOW_TO_MAKE_VIDEO = [
  'Make a video folder first. Both commands are free and need no key:',
  `  npm run cli -- brief apps/media-executor/src/brief-deck/samples/week-of-pull-requests.brief.json --out ~/${DEFAULT_VIDEO}`,
  `  npm run cli -- plan ~/${DEFAULT_VIDEO} --stand-in`,
];

export type LocalSettings = TrySettings & ServiceSettings;

// Runs the command and ends the process.
export async function runLocalCommand(argv: string[], settings: LocalSettings): Promise<void> {
  if (argv[0] === 'stop') {
    await runStop(argv, settings);
    return;
  }
  const starter = new ServiceStarter(settings);
  await runTryCommand(argv, {
    ...settings,
    extras: {
      usageLine: USAGE_LINE,
      defaultFolder: join(homedir(), DEFAULT_VIDEO),
      howToMakeDefaultFolder: HOW_TO_MAKE_VIDEO,
      onStart: (say, stop) => {
        // An error nobody expected must not end the page either.
        starter.start(say, stop).catch(() => say('Something unexpected went wrong while the services were started. The page is not affected.'));
      },
      lastLines: () => starter.lastLines(),
    },
  });
}

async function runStop(argv: string[], settings: LocalSettings): Promise<void> {
  if (argv.length > 1) {
    process.stderr.write(`${USAGE_LINE}\n`);
    process.stdout.write('Stopped: the command was not understood; the line with "Usage" shows how to write it.\n');
    process.exitCode = EXIT_USAGE;
    return;
  }
  const end = await stopServices(settings.checkoutRoot, settings.services);
  process.stdout.write(`Stopped: ${end.reason}\n`);
  process.exitCode = end.exitCode;
}
