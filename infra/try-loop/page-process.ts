// The page: the `script` command of the tried version, as a process of its own.
import { limitAwakeTime } from './awake-limit.ts';
import { pageEnvironment } from './environment.ts';
import { killGroup, startInOwnGroup } from './run-program.ts';

// The command of the tried version that is the page. Named only here; its folder and port follow.
const PAGE_COMMAND = ['apps/cli/src/main.ts', 'script'];
// What the `script` command prints once its page can be opened.
const PAGE_ADDRESS = /http:\/\/127\.0\.0\.1:\d+\//;
const START_LIMIT_MS = 60_000;
const SAY_WAITING_AFTER_MS = 2_000;
// Making a voice can take minutes. Without any limit, one bad version that never ends would keep
// every later fix out.
const STOP_LIMIT_MS = 5 * 60_000;

export interface PageOptions {
  // The folder of the tried version.
  folder: string;
  jobFolder: string;
  port: number;
  stop: AbortSignal;
  say: (line: string) => void;
  onOutput: (chunk: Buffer) => void;
  // Called when a page that had started ends without having been asked to.
  onUnexpectedEnd: () => void;
  // Only tests set it.
  startLimitMs?: number;
}

export interface Page {
  isRunning(): boolean;
  // Asks the page to end and waits until it has.
  end(): Promise<void>;
}

export type PageStart = { ok: true; page: Page } | { ok: false; problem: string };

export async function startPage(options: PageOptions): Promise<PageStart> {
  const args = [...PAGE_COMMAND, options.jobFolder, '--port', String(options.port)];
  const child = startInOwnGroup(process.execPath, args, {
    cwd: options.folder,
    env: pageEnvironment(process.env),
    isKillable: true,
  });

  let isRunning = true;
  let isAskedToEnd = false;
  const ended = new Promise<void>((resolve) => {
    const finish = () => {
      isRunning = false;
      resolve();
    };
    child.once('error', finish);
    // 'close' and not 'exit', so that all of the page's output is shown first.
    child.once('close', finish);
  });

  const addressPrinted = new Promise<'started'>((resolve) => {
    let firstOutput = '';
    child.stdout?.on('data', (chunk: Buffer) => {
      options.onOutput(chunk);
      // The address can arrive in two pieces. After the start nothing is collected any more.
      if (!PAGE_ADDRESS.test(firstOutput)) {
        firstOutput += chunk.toString('utf8');
      }
      if (PAGE_ADDRESS.test(firstOutput)) {
        resolve('started');
      }
    });
  });
  child.stderr?.on('data', options.onOutput);

  async function end(): Promise<void> {
    if (!isRunning) {
      return;
    }
    isAskedToEnd = true;
    const waiting = setTimeout(() => {
      // While the whole loop stops, try-command.ts says so itself.
      if (!options.stop.aborted) {
        options.say('The page is finishing work that has begun. The update follows when it is done.');
      }
    }, SAY_WAITING_AFTER_MS);
    const forgetStopLimit = limitAwakeTime(STOP_LIMIT_MS, () => {
      options.say('The page did not end within 5 minutes, so it was ended by force.');
      killGroup(child.pid as number, 'SIGKILL');
    });
    // Only to the page itself: it ends the programs it has started in the right order.
    child.kill('SIGTERM');
    await ended;
    clearTimeout(waiting);
    forgetStopLimit();
  }

  const page: Page = { isRunning: () => isRunning, end };
  let forgetStartLimit = () => {};
  const tooSlow = new Promise<'too slow'>((resolve) => {
    // setImmediate lets output that is already there be read first, so that a printed address
    // wins.
    const giveUp = () => setImmediate(() => resolve('too slow'));
    forgetStartLimit = limitAwakeTime(options.startLimitMs ?? START_LIMIT_MS, giveUp);
  });
  let hearStop = () => {};
  const stopped = new Promise<'stopped'>((resolve) => {
    hearStop = () => resolve('stopped');
    options.stop.addEventListener('abort', hearStop);
  });
  const endedEarly = ended.then(() => 'ended' as const);
  const outcome = await Promise.race([addressPrinted, endedEarly, tooSlow, stopped]);
  forgetStartLimit();
  options.stop.removeEventListener('abort', hearStop);

  if (outcome === 'started') {
    void ended.then(() => {
      if (!isAskedToEnd) {
        options.onUnexpectedEnd();
      }
    });
    return { ok: true, page };
  }
  await end();
  const problem = outcome === 'too slow' ? 'the page printed no address within 60 seconds' : 'the page ended before it had started';
  return { ok: false, problem };
}
