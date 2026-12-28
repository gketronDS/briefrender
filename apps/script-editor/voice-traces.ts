// Sends what paid voice runs cost, one recording after another. gateway/langfuse-setup.ts knows of
// one such run at a time in the whole process (a story has its own), but the web app has many editors in one process,
// and their paid runs can end at the same moment.
import { flushTracing } from '../orchestrator/gateway/langfuse-setup.ts';
import type { CliIo } from '../cli/src/cli.ts';

// Ends when the recording that came last has had its turn. One for all editors of this process.
let latestTurn: Promise<void> = Promise.resolve();

// Runs `record` when it is its turn, then sends what it recorded. Ends when that was sent, or could
// not be. Never rejects. No voice run waits for this: its work is done and its files are written.
export async function recordInTurn(terminal: CliIo, record: () => Promise<void>): Promise<void> {
  const turnBefore = latestTurn;
  let endTurn = (): void => {};
  latestTurn = new Promise((resolve) => (endTurn = resolve));
  await turnBefore;

  let sending: Promise<string | null>;
  try {
    await record();
  } catch {
    terminal.stderr.write('The cost of this voice run is not recorded, because of an error in this program.\n');
  } finally {
    // flushTracing takes the traced run over at once, so the next recording can begin now. Only
    // recording needs a turn: a slow tracking server is waited for by all of them together.
    sending = flushTracing();
    endTurn();
  }
  const problem = await sending;
  if (problem !== null) {
    terminal.stderr.write(`${problem}\n`);
  }
}

// How long the end of an editor waits for its recordings: the 10 seconds that recording may take
// (outcome-recording.ts) and the 10 that sending may take (FLUSH_LIMIT_MS). With several videos and
// a trace storage that does not answer, waiting for a turn can take longer than this.
const TRACES_LIMIT_MS = 20_000;

export async function waitForTraces(terminal: CliIo, tracesSent: Promise<unknown>, limitMs = TRACES_LIMIT_MS): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const timeIsUp = new Promise<'time is up'>((resolve) => {
    timer = setTimeout(() => resolve('time is up'), limitMs);
  });
  const ending = await Promise.race([tracesSent, timeIsUp]);
  clearTimeout(timer);
  if (ending === 'time is up') {
    terminal.stderr.write('Stopped waiting for the cost of a voice run to be sent or saved, so it may be missing from the trace. The voice run itself had finished.\n');
  }
}
