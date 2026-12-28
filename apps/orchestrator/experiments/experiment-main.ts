// npm run experiment: connects the command to git, the terminal and the real Briefrender commands.
import { execFile, spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { experimentCommand } from './experiment-command.ts';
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
  // The status names new files, which a diff leaves out.
  return { commit, branch: branch || null, changes: status === '' ? null : `${status}\n\n${difference}\n` };
}

let running: ChildProcess | null = null;
let isStopped = false;
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
  process.on(signal, () => {
    // The command under way writes down what it cost and ends; no other one is started.
    isStopped = true;
    running?.kill(signal);
  });
}

const runCommand: CommandRunner = (args, { contentInTraces }) =>
  new Promise((resolve, reject) => {
    // Set or removed for each command, so that a value left in the terminal decides nothing.
    const { BRIEFRENDER_TRACE_CONTENT: _, ...env } = process.env;
    // `detached` keeps Ctrl-C from reaching the command twice, from the terminal and from here.
    const child = spawn(process.execPath, [CLI, ...args], { stdio: ['ignore', 'pipe', 'pipe'], detached: true, env: contentInTraces ? { ...env, BRIEFRENDER_TRACE_CONTENT: '1' } : env, timeout: LONGEST_ATTEMPT_MS });
    running = child;
    let output = '';
    let errors = '';
    child.stdout.setEncoding('utf8').on('data', (text: string) => (output += text));
    child.stderr.setEncoding('utf8').on('data', (text: string) => {
      output += text;
      errors += text;
    });
    child.on('error', reject);
    child.on('close', (exitCode) => {
      running = null;
      resolve({ exitCode, output, lastError: errors.trim().split('\n').at(-1) ?? '' });
    });
  });

// Opened by the first question, because an open terminal keeps the program from ending.
let closeTerminal = () => {};
let answers: AsyncIterator<string> | null = null;
function readAnswers(): AsyncIterator<string> {
  const terminal = createInterface({ input: process.stdin });
  closeTerminal = () => terminal.close();
  return terminal[Symbol.asyncIterator]();
}

const conversation: Conversation = {
  say: (line) => console.log(line),
  ask: async (question) => {
    process.stdout.write(question);
    answers ??= readAnswers();
    const { done, value } = await answers.next();
    return done === true ? null : value;
  },
};

process.exitCode = await experimentCommand(process.argv.slice(2), { readCode, runCommand, isStopped: () => isStopped, conversation });
closeTerminal();
