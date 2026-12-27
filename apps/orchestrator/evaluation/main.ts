// The entry point of `npm run evaluate`: it only connects the command to the real process.
import { ignoreReaderGone } from '../../cli/src/output-drain.ts';
import { readTrackingChoice } from '../../cli/src/tracking-choice.ts';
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
