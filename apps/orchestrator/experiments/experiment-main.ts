// npm run experiment: connects the command to git, the terminal and the real Briefrender commands.
import { execFile, spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { createInterface } from 'node:readline';
import type { Interface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { ignoreReaderGone } from '../../cli/src/output-drain.ts';
import { readTrackingChoice } from '../../cli/src/tracking-choice.ts';
import { experimentCommand } from './experiment-command.ts';
import { langfuseCommand } from './langfuse/langfuse-command.ts';
import type { Conversation } from './review-run.ts';
import type { CommandRunner } from './run-attempt.ts';
import type { CodeVersion } from './run-experiment.ts';

const REPOSITORY = fileURLToPath(new URL('../../../', import.meta.url));
const CLI = fileURLToPath(new URL('../../cli/src/main.ts', import.meta.url));
const LONGEST_ATTEMPT_MS = 15 * 60_000;
const runFile = promisify(execFile);

// Without the locks that a status takes, so that it does not disturb a person at work.
async function git(...args: string[]): Promise<string> {
  const { stdout } = await runFile('git', ['--no-optional-locks', ...args], { cwd: REPOSITORY, maxBuffer: 100_000_000 });
  return stdout.trim();
}

async function readCode(): Promise<CodeVersion> {
  const [commit, branch, status, difference] = await Promise.all([git('rev-parse', 'HEAD'), git('branch', '--show-current'), git('status', '--porcelain'), git('diff', 'HEAD')]);
  // The status names new files, which a diff leaves out. Their content is not kept.
  return { commit, branch: branch || null, changes: status === '' ? null : `${status}\n\n${difference}\n` };
}

let running: ChildProcess | null = null;
let isStopped = false;

const runCommand: CommandRunner = (args, { contentInTraces }) =>
  new Promise((resolve) => {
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
    let output = '';
    let errors = '';
    child.stdout.setEncoding('utf8').on('data', (text: string) => (output += text));
    child.stderr.setEncoding('utf8').on('data', (text: string) => {
      output += text;
      errors += text;
    });
    const end = (exitCode: number | null) => {
      clearTimeout(lastResort);
      running = null;
      resolve({ exitCode, output, lastError: errors.trim().split('\n').slice(-3).join(' ') });
    };
    child.on('error', (error) => {
      errors += error.message;
      end(null);
    });
    child.on('close', end);
  });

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

// `run … | head -1` must not end a run that costs money.
ignoreReaderGone(process.stdout);
ignoreReaderGone(process.stderr);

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
    : await experimentCommand(argv, { readCode, hasKey: Boolean(process.env.ANTHROPIC_API_KEY), runCommand, isStopped: () => isStopped, conversation });
answers.close();
