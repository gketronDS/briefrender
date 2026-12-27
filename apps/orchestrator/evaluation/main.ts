// The entry point of `npm run evaluate`: it only connects the command to the real process.
import { flushed, ignoreReaderGone } from '../../cli/src/output-drain.ts';
import { readTrackingChoice } from '../../cli/src/tracking-choice.ts';
import { flushTracing } from '../gateway/langfuse-setup.ts';
import { runEvaluateCommand } from './evaluate-command.ts';

// `npm run evaluate -- … | head -1` ends quietly; see output-drain.ts.
ignoreReaderGone(process.stdout);
ignoreReaderGone(process.stderr);

const io = { stdout: process.stdout, stderr: process.stderr };
process.exitCode = await runEvaluateCommand(process.argv.slice(2), io, {
  env: process.env,
  trackingChoice: await readTrackingChoice(process.env),
  fetch: globalThis.fetch,
  resultsFolder: 'evaluation-results',
  now: () => new Date(),
});

// Sends the traces still in memory. Waits at most 10 seconds.
const traceProblem = await flushTracing();
if (traceProblem !== null) {
  process.stderr.write(`${traceProblem}\n`);
  // Traces that could not be sent may still be waiting for a slow server and would keep Node
  // running, so the process is ended here, once everything printed has left.
  await Promise.all([flushed(process.stdout), flushed(process.stderr)]);
  process.exit();
}
