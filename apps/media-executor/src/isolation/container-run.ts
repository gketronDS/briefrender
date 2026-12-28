// Runs one command in a throwaway Docker container that can reach nothing: no network, no
// folder of this computer, no environment variables, no way to gain rights, and limits on
// memory, processes, time and output. Bytes go in on standard input and come out on standard
// output. There is no other way in or out, and no fallback: without Docker, nothing runs.
import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import type { Writable } from 'node:stream';
import { setTimeout as sleep } from 'node:timers/promises';
import { programSearchPath } from '../program-search-path.ts';

export interface ContainerTask {
  // The Docker program: a name looked up on PATH, or a path.
  docker: string;
  image: string;
  command: readonly string[];
  // Pieces are asked for only as fast as the container takes them.
  input: Uint8Array | AsyncIterable<Uint8Array>;
  timeoutMs: number;
  maxOutputBytes: number;
  // Threads count too. Default 256.
  maxProcesses?: number;
  // Aborting this stops the container, for example on Ctrl-C.
  signal?: AbortSignal | undefined;
}

export type ContainerRun =
  | { outcome: 'finished'; output: Buffer }
  | { outcome: 'docker_missing' }
  | { outcome: 'timed_out' }
  | { outcome: 'interrupted' }
  | { outcome: 'output_too_large' }
  | { outcome: 'failed'; exitCode: number | null; stderr: string };

// Only the end of the error output is kept.
const STDERR_KEPT_CHARACTERS = 2000;
// The container's own time limit ends this long after ours. It matters only when this process
// was itself killed and could not remove the container. Hostile code can switch that limit off,
// so the next run also removes containers that are past it (removeExpiredContainers).
const CONTAINER_TIMEOUT_MARGIN_SECONDS = 30;
const EXPIRY_LABEL = 'briefrender.reader.expires';
const DEFAULT_MAX_PROCESSES = 256;
const DOCKER_COMMAND_TIMEOUT_MS = 10_000;
// When Docker hangs, no further clean-up command is started after this. It is longer than one
// command, so a first removal that hangs is tried again.
const CLEAN_UP_LIMIT_MS = 15_000;
const REMOVAL_WAITS_MS = [0, 500, 1000, 2000];

// Docker's client copies the proxy settings of its config file into every container, and a proxy
// address can hold a password. An explicit empty value wins over the copy.
const PROXY_VARIABLES = ['HTTP_PROXY', 'HTTPS_PROXY', 'FTP_PROXY', 'ALL_PROXY', 'NO_PROXY'];
const BLANK_PROXY_ARGUMENTS = PROXY_VARIABLES.flatMap((name) => ['--env', `${name}=`, '--env', `${name.toLowerCase()}=`]);

export function containerArguments(task: Pick<ContainerTask, 'image' | 'command' | 'timeoutMs' | 'maxProcesses'>, name: string): string[] {
  const timeoutSeconds = Math.ceil(task.timeoutMs / 1000) + CONTAINER_TIMEOUT_MARGIN_SECONDS;
  const expiresAt = Math.ceil(Date.now() / 1000) + timeoutSeconds;
  return [
    'run',
    '--rm',
    '--interactive',
    `--name=${name}`,
    `--label=${EXPIRY_LABEL}=${expiresAt}`,
    // Never downloads an image by itself.
    '--pull=never',
    // A small first process that passes signals on and clears up ended ones.
    '--init',
    '--network=none',
    // Nothing can be written but /tmp, which is memory and counts towards the memory limit.
    '--read-only',
    '--tmpfs=/tmp:rw,noexec,nosuid,nodev,size=1g,mode=1777',
    '--ipc=none',
    // "nobody", with no rights and no way to gain any.
    '--user=65534:65534',
    '--cap-drop=ALL',
    '--security-opt=no-new-privileges',
    '--memory=4g',
    '--memory-swap=4g',
    '--cpus=2',
    `--pids-limit=${task.maxProcesses ?? DEFAULT_MAX_PROCESSES}`,
    '--ulimit=core=0',
    // Otherwise Docker keeps a copy of the output, the customer's content, in its log.
    '--log-driver=none',
    ...BLANK_PROXY_ARGUMENTS,
    // Replaces any entry point of the image. `timeout` ends the command from inside.
    '--entrypoint=timeout',
    task.image,
    '--kill-after=5',
    String(timeoutSeconds),
    ...task.command,
  ];
}

// What the Docker client needs to find its server, and nothing else of this process. None of it
// goes into the container.
function dockerEnvironment(): NodeJS.ProcessEnv {
  const environment: NodeJS.ProcessEnv = { PATH: programSearchPath() };
  for (const name of ['HOME', 'DOCKER_HOST', 'DOCKER_CONTEXT', 'DOCKER_CONFIG', 'DOCKER_CERT_PATH', 'DOCKER_TLS_VERIFY']) {
    if (process.env[name] !== undefined) {
      environment[name] = process.env[name];
    }
  }
  return environment;
}

// Collects output in few, large pieces. Hostile code could write one byte at a time, and each
// piece Node hands over takes far more memory than its one byte.
class OutputCollector {
  byteCount = 0;
  private readonly large: Buffer[] = [];
  private small: Buffer[] = [];

  add(chunk: Buffer): void {
    this.byteCount += chunk.length;
    this.small.push(chunk);
    if (this.small.length === 1000) {
      this.large.push(Buffer.concat(this.small));
      this.small = [];
    }
  }

  all(): Buffer {
    return Buffer.concat([...this.large, ...this.small]);
  }
}

// What a failed container printed, as one short line.
export function shortReason(stderr: string): string {
  return stderr.trim().replace(/\s+/g, ' ').slice(0, 300);
}

type StopReason = 'timed_out' | 'output_too_large' | 'interrupted';

// Rejects only with an error of the task's own `input`.
export async function runInContainer(task: ContainerTask): Promise<ContainerRun> {
  await removeExpiredContainers(task.docker);
  // Checked after the wait above, so an interruption during it counts too.
  if (task.signal?.aborted === true) {
    return { outcome: 'interrupted' };
  }
  const name = `briefrender-read-${randomUUID()}`;
  let run: ContainerRun;
  try {
    run = await runClient(task, name);
  } catch (error) {
    await removeContainer(task.docker, name);
    throw error;
  }
  const wasStopped = run.outcome === 'timed_out' || run.outcome === 'output_too_large' || run.outcome === 'interrupted';
  if (wasStopped) {
    // Ending the client leaves the container running, so it is removed by its name.
    await removeContainer(task.docker, name);
  }
  return run;
}

// Runs the Docker client until it ends or has to be stopped.
function runClient(task: ContainerTask, name: string): Promise<ContainerRun> {
  const child = spawn(task.docker, containerArguments(task, name), { stdio: 'pipe', shell: false, env: dockerEnvironment() });
  return new Promise((resolve, reject) => {
    const stopWaiting = (): void => {
      clearTimeout(timer);
      task.signal?.removeEventListener('abort', interrupt);
    };
    const settle = (run: ContainerRun): void => {
      stopWaiting();
      resolve(run);
    };
    // Does not wait for the client: something it started could hold its pipes open for ever.
    const endClient = (): void => {
      child.kill('SIGKILL');
      child.stdin.destroy();
      child.stdout.destroy();
      child.stderr.destroy();
    };
    const stop = (outcome: StopReason): void => {
      endClient();
      settle({ outcome });
    };
    const timer = setTimeout(() => stop('timed_out'), task.timeoutMs);
    const interrupt = (): void => stop('interrupted');
    task.signal?.addEventListener('abort', interrupt);

    const output = new OutputCollector();
    child.stdout.on('data', (chunk: Buffer) => {
      output.add(chunk);
      if (output.byteCount > task.maxOutputBytes) {
        stop('output_too_large');
      }
    });
    let stderr = '';
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk: string) => {
      stderr = (stderr + chunk).slice(-STDERR_KEPT_CHARACTERS);
    });

    child.on('error', (error: NodeJS.ErrnoException) => {
      settle(error.code === 'ENOENT' ? { outcome: 'docker_missing' } : { outcome: 'failed', exitCode: null, stderr: error.message });
    });
    child.on('close', (exitCode) => {
      settle(exitCode === 0 ? { outcome: 'finished', output: output.all() } : { outcome: 'failed', exitCode, stderr });
    });

    // A container that ends before it has read everything closes this pipe. The exit code says
    // what happened, so the write error itself is not needed.
    child.stdin.on('error', () => {});
    if (task.input instanceof Uint8Array) {
      child.stdin.end(task.input);
      return;
    }
    sendPieces(task.input, child.stdin).catch((error: unknown) => {
      endClient();
      stopWaiting();
      reject(error as Error);
    });
  });
}

// Fails only when the pieces themselves cannot be had; that the container takes no more of them is
// no error here either.
async function sendPieces(pieces: AsyncIterable<Uint8Array>, stdin: Writable): Promise<void> {
  for await (const piece of pieces) {
    if (stdin.destroyed) {
      return;
    }
    if (!stdin.write(piece)) {
      await new Promise<void>((resolve) => {
        const goOn = (): void => {
          stdin.off('drain', goOn);
          stdin.off('close', goOn);
          resolve();
        };
        stdin.on('drain', goOn);
        stdin.on('close', goOn);
      });
    }
  }
  stdin.end();
}

// One short Docker command. Gives what it printed, or '' when it failed or took too long.
function askDocker(docker: string, args: readonly string[]): Promise<string> {
  const options = { env: dockerEnvironment(), timeout: DOCKER_COMMAND_TIMEOUT_MS, killSignal: 'SIGKILL' as const };
  return new Promise((resolve) => {
    execFile(docker, args, options, (error, stdout) => resolve(error === null ? stdout : ''));
  });
}

// Docker may still be creating the container when it is told to remove it, and then finds
// nothing. It prints the name of what it removed, so until it does, this asks again.
async function removeContainer(docker: string, name: string): Promise<void> {
  const deadline = Date.now() + CLEAN_UP_LIMIT_MS;
  for (const waitMs of REMOVAL_WAITS_MS) {
    if (Date.now() >= deadline) {
      return;
    }
    await sleep(waitMs);
    const removed = await askDocker(docker, ['rm', '--force', '--volumes', name]);
    if (removed.includes(name)) {
      return;
    }
  }
}

// Clears up after a run whose own process was killed before it could do so. Every container says
// on a label when its time is over, so one that is still at work is left alone.
async function removeExpiredContainers(docker: string): Promise<void> {
  const format = `{{.ID}} {{.Label "${EXPIRY_LABEL}"}}`;
  const listed = await askDocker(docker, ['ps', '--all', `--filter=label=${EXPIRY_LABEL}`, `--format=${format}`]);
  const nowSeconds = Date.now() / 1000;
  const deadline = Date.now() + CLEAN_UP_LIMIT_MS;
  for (const line of listed.trim().split('\n')) {
    const [id, expiresAt] = line.split(' ');
    if (id && Number(expiresAt) < nowSeconds && Date.now() < deadline) {
      await askDocker(docker, ['rm', '--force', '--volumes', id]);
    }
  }
}
