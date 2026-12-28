// The loop of `npm run try`, running without a terminal, with the services beside it. All that it
// prints is in the log file, which `npm run on` opened for it.
import { runLoopCommand } from '../try-loop/try-command.ts';
import type { LoopRequest } from '../try-loop/try-command.ts';
import { DatabaseTables } from './database-tables.ts';
import { keepLogSmall } from './log-file.ts';
import type { LocalSettings } from './settings.ts';
import { ServiceStarter } from './start-services.ts';

const LOOK_AT_LOG_EVERY_MS = 10_000;

// `requestText` is a LoopRequest as JSON. Runs until it is asked to end, and ends the process.
export async function runInBackground(requestText: string, settings: LocalSettings): Promise<void> {
  setInterval(() => keepLogSmall(settings.logPath), LOOK_AT_LOG_EVERY_MS).unref();
  const starter = new ServiceStarter(settings);
  const tables = new DatabaseTables(settings.database);
  await runLoopCommand(async () => JSON.parse(requestText) as LoopRequest, settings, {
    isInBackground: true,
    howToStop: 'This runs in the background, so Ctrl-C does not end it. To end it: npm run off',
    restart: 'npm run off and then npm run on',
    onStart: (say, stop, onServices) => {
      // An error nobody expected must not end the page either.
      starter.start(say, stop, onServices).catch(() => say('Something unexpected went wrong while the services were started. The page is not affected.'));
    },
    // Always the database that `npm run on` starts, whatever the user's terminal names, because
    // its tables are changed without asking.
    pageVariables: { BRIEFRENDER_DATABASE_URL: settings.database.url, BRIEFRENDER_OBJECTS_FOLDER: settings.objectsFolder },
    prepareVersion: (version, say, stop) => tables.prepare(version, say, stop),
    lastLines: () => starter.lastLines(),
  });
}
