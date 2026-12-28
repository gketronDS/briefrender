// npm run experiment: connects the command to git, the terminal and the real Briefrender commands.
import { spawn } from 'node:child_process';
import type { ChildProcess, ChildProcessByStdio } from 'node:child_process';
import { realpath } from 'node:fs/promises';
import { isAbsolute, join, relative } from 'node:path';
import { createInterface } from 'node:readline';
import type { Interface } from 'node:readline';
import type { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { ignoreWriteErrors } from '../../cli/src/output-drain.ts';
import { paidRunRefusal } from '../../cli/src/plan-command.ts';
import { readTrackingChoice } from '../../cli/src/tracking-choice.ts';
import { tracingVariablesSet } from '../director/director-graph.ts';
import { isRecorded, readTracingSettings } from '../gateway/langfuse-setup.ts';
import { experimentCommand } from './experiment-command.ts';
import { langfuseCommand } from './langfuse/langfuse-command.ts';
import type { Conversation } from './review-run.ts';
import type { CommandRunner } from './run-attempt.ts';
import type { CodeVersion } from './run-experiment.ts';

const REPOSITORY = fileURLToPath(new URL('../../../', import.meta.url));
const CLI = fileURLToPath(new URL('../../cli/src/main.ts', import.meta.url));
const LONGEST_ATTEMPT_MS = 15 * 60_000;

interface Ended {
  exitCode: number | null;
  output: string;
  errors: string;
}

// `output` holds what the program printed, errors included, in the order in which it came.
function untilEnd(child: ChildProcessByStdio<null, Readable, Readable>): Promise<Ended> {
  return new Promise((resolve) => {
    let output = '';
    let errors = '';
    child.stdout.setEncoding('utf8').on('data', (text: string) => (output += text));
    child.stderr.setEncoding('utf8').on('data', (text: string) => {
      output += text;
      errors += text;
    });
    child.on('error', (error) => resolve({ exitCode: null, output, errors: `${errors}\n${error.message}` }));
    child.on('close', (exitCode) => resolve({ exitCode, output, errors }));
  });
}

async function git(...args: string[]): Promise<string> {
  // Without the locks that a status takes, so that it does not disturb a person at work. `detached`
  // keeps Ctrl-C away from it: a run that is being stopped still has to know what it tested.
  const child = spawn('git', ['--no-optional-locks', ...args], { cwd: REPOSITORY, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
  const { exitCode, output, errors } = await untilEnd(child);
  if (exitCode !== 0) {
    throw new Error(`git ${args[0]} failed: ${errors.trim()}`);
  }
  return output.trim();
}

async function readCode(experimentFolder: string): Promise<CodeVersion> {
  // An experiment may be kept in the repository. What it leaves there is no change of the code.
  const place = relative(await realpath(REPOSITORY), await realpath(experimentFolder));
  const isInside = !place.startsWith('..') && !isAbsolute(place);
  const ownFolders = isInside ? ['runs', 'approvals'].map((name) => `:(exclude,literal)${join(place, name)}`) : [];
  const [commit, branch, status, difference] = await Promise.all([
    git('rev-parse', 'HEAD'),
    git('branch', '--show-current'),
    git('status', '--porcelain', '--untracked-files=all', '--', '.', ...ownFolders),
    git('diff', 'HEAD'),
  ]);
  // The status names new files, which a diff leaves out. Their content is not kept.
  return { commit, branch: branch || null, changes: status === '' ? null : `${status}\n\n${difference}\n` };
}

let running: ChildProcess | null = null;
let isStopped = false;

const runCommand: CommandRunner = async (args, { contentInTraces }) => {
  // Set or removed for each command, so that a value left in the terminal decides nothing.
  const { BRIEFRENDER_TRACE_CONTENT: _, ...env } = process.env;
  const child = spawn(process.execPath, [CLI, ...args], {
    stdio: ['ignore', 'pipe', 'pipe'],
    // In a group of its own, so that Ctrl-C reaches it once, from here, and not from the terminal too.
    detached: true,
    env: contentInTraces ? { ...env, BRIEFRENDER_TRACE_CONTENT: '1' } : env,
    // Asks it to end, which leaves it time to write down what it cost.
    timeout: LONGEST_ATTEMPT_MS,
  });
  running = child;
  const lastResort = setTimeout(() => child.kill('SIGKILL'), LONGEST_ATTEMPT_MS + 60_000);
  const { exitCode, output, errors } = await untilEnd(child);
  clearTimeout(lastResort);
  running = null;
  return { exitCode, output, lastError: errors.trim().split('\n').slice(-3).join(' ') };
};

// Reads the answers of a person line by line. Opened by the first question, because an open terminal
// keeps the program from ending.
class Answers {
  #terminal: Interface | null = null;
  #lines: AsyncIterator<string> | null = null;

  async next(): Promise<string | null> {
    this.#terminal ??= createInterface({ input: process.stdin });
    this.#lines ??= this.#terminal[Symbol.asyncIterator]();
    const { done, value } = await this.#lines.next();
    return done === true ? null : value;
  }

  close(): void {
    this.#terminal?.close();
  }
}

const answers = new Answers();
const conversation: Conversation = {
  say: (line) => console.log(line),
  ask: (question) => {
    process.stdout.write(question);
    return answers.next();
  },
};

// What the commands check before they send anything.
async function refusalHere(): Promise<string | null> {
  const [langSmithVariable] = tracingVariablesSet(process.env);
  if (langSmithVariable !== undefined) {
    return `${langSmithVariable} is set, which would send texts to LangSmith. Unset it and run again. Nothing was sent.`;
  }
  const tracing = readTracingSettings(process.env, await readTrackingChoice(process.env));
  return tracing.kind === 'refused' ? tracing.refusal.message : paidRunRefusal(process.env);
}

async function isTraced(): Promise<boolean> {
  return isRecorded(readTracingSettings(process.env, await readTrackingChoice(process.env)));
}

// A closed terminal, or `run … | head -1`, must not end a run before its record is written.
ignoreWriteErrors(process.stdout);
ignoreWriteErrors(process.stderr);

const argv = process.argv.slice(2);
if (argv[0] === 'run' || argv[0] === 'review') {
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
    process.on(signal, () => {
      // The command under way writes down what it cost and ends, and no other one starts. A review
      // saves the answers it has.
      isStopped = true;
      running?.kill(signal);
      answers.close();
    });
  }
}

process.exitCode =
  argv[0] === 'langfuse'
    ? await langfuseCommand(argv.slice(1), process, { env: process.env, trackingChoice: await readTrackingChoice(process.env), fetch })
    : await experimentCommand(argv, { readCode, paidRunRefusal: refusalHere, isTraced, runCommand, isStopped: () => isStopped, conversation });
answers.close();
