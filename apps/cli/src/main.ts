// The command-line entry point: it only connects runCli to the real process.
import { flushTracing } from '../../orchestrator/gateway/langfuse-setup.ts';
import { runCli } from './cli.ts';
import { flushed, ignoreReaderGone, ignoreWriteErrors } from './output-drain.ts';
import type { InterruptSignal, PlanEnvironment } from './plan-command.ts';

// `<any command> | head -1` ends quietly, with the command's own exit code; see output-drain.ts.
ignoreReaderGone(process.stdout);
ignoreReaderGone(process.stderr);

const INTERRUPT_SIGNALS: readonly InterruptSignal[] = ['SIGINT', 'SIGTERM', 'SIGHUP'];

// Set when the plan, story or voice command heard an interruption during a paid run, the render command
// during an export, or the script or app command while its page was open. Also when check, render or
// voice heard one after its work, while its counts or its cost were recorded or sent, or story while
// its trace was sent.
let heardInterruption = false;

// Listens for the three signals on the real process until the returned function is
// called. While a listener is registered, Node does not end the process on these signals
// by itself; the command removes it as soon as that work ends, normally or not.
function onInterrupt(listener: (signal: InterruptSignal) => void): () => void {
  const handleSignal = (signal: InterruptSignal) => {
    if (!heardInterruption) {
      // From here on the cost lines may go to a pipe whose reader died with the same
      // signal; see output-drain.ts.
      ignoreWriteErrors(process.stdout);
      ignoreWriteErrors(process.stderr);
    }
    heardInterruption = true;
    listener(signal);
  };
  for (const signal of INTERRUPT_SIGNALS) {
    process.on(signal, handleSignal);
  }
  return () => {
    for (const signal of INTERRUPT_SIGNALS) {
      process.off(signal, handleSignal);
    }
  };
}

// The only place the real environment and the real fetch enter the program: the plan
// command reads ANTHROPIC_API_KEY from `env` (the job and story commands and
// the app's story page do too);
// these and the check, render, voice and script commands read the tracing variables, and `tracking
// collect` reads those and the ones of the trace storage; all of them and the other tracking
// commands find the user's configuration folder in it (tracking-choice.ts); the voice, script and
// app commands use ELEVENLABS_API_KEY, and the collect and read commands read GITHUB_TOKEN or
// GH_TOKEN.
const io = { stdout: process.stdout, stderr: process.stderr };
const planEnvironment: PlanEnvironment = { env: process.env, fetch: globalThis.fetch, onInterrupt };
process.exitCode = await runCommand();

const command = process.argv[2];

const whatMayBeMissing = command === 'voice' ? 'the cost to be sent or saved, so it' : 'the counts to be sent or saved, so they';
const STOPPED_SENDING = `Stopped waiting for ${whatMayBeMissing} may be missing from the trace. The command itself had finished.`;

async function runCommand(): Promise<number> {
  try {
    return await runCli(process.argv.slice(2), io, planEnvironment);
  } catch (error) {
    // An error in this program. Node prints it and ends the process, so what was recorded, such as
    // the cost of a voice run, is sent first.
    const problem = await flushTracing();
    if (problem !== null) {
      process.stderr.write(`${problem}\n`);
    }
    throw error;
  }
}

// Like flushTracing, but the next signal ends the wait. The process then ends below with the
// command's own exit code.
async function flushUntilInterrupted(): Promise<string | null> {
  const interrupted = new Promise<string>((resolve) => {
    // Never removed: a closed terminal often sends two signals, and the second must not change the
    // exit code either. It ends the process at once, so nothing can hold up a second Ctrl-C.
    let isEnding = false;
    onInterrupt(() => {
      if (isEnding) {
        process.exit();
      }
      isEnding = true;
      resolve(STOPPED_SENDING);
    });
  });
  return Promise.race([flushTracing(), interrupted]);
}

// Sends the traces still in memory. Waits at most 10 seconds. A plan run and a paid voice run wait
// also after an interruption, because their trace shows what was paid for. check and render only
// add a few counts after their work is done, which is not worth holding anybody up. A signal during
// the wait itself ends it for voice too: its files are written.
// A story run has sent its trace itself by now, so for it nothing is left here.
async function sendTraces(): Promise<string | null> {
  switch (command) {
    case 'check':
    case 'render':
      return heardInterruption ? null : flushUntilInterrupted();
    case 'voice':
      return flushUntilInterrupted();
    default:
      return flushTracing();
  }
}

const traceProblem = await sendTraces();
if (traceProblem !== null) {
  process.stderr.write(`${traceProblem}\n`);
}

// The story command waits for its own trace and says in its output what was lost.
const mayStillBeSending = traceProblem !== null || command === 'story';
if (heardInterruption || mayStillBeSending) {
  // An interrupted run returns without waiting for the requests still in flight, and traces
  // that could not be sent may still be waiting for a slow server. Their open connections and
  // timeout timers would keep Node running until each reply arrived or timed out, so the
  // process is ended here, now that every record is written.
  // It waits for stdout and stderr to drain first: on macOS a pipe (`| tee`) is written
  // asynchronously, and ending at once could cut off the last cost lines. If the reader
  // has gone, the drain ends at the write error instead, and the exit code stays 128 + n.
  await Promise.all([flushed(process.stdout), flushed(process.stderr)]);
  process.exit();
}
