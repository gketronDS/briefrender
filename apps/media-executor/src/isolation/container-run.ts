// Runs one command in a throwaway Docker container that can reach nothing: no network, no
// folder of this computer, no environment variables, no way to gain rights, and limits on
// memory, processes, time and output. Bytes go in on standard input and come out on standard
// output. There is no other way in or out, and no fallback: without Docker, nothing runs.
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { programSearchPath } from '../program-search-path.ts';

export interface ContainerTask {
  // The Docker program: a name looked up on PATH, or a path.
  docker: string;
  image: string;
  command: readonly string[];
  input: Uint8Array;
  timeoutMs: number;
  maxOutputBytes: number;
}

export type ContainerRun =
  | { outcome: 'finished'; output: Buffer }
  | { outcome: 'docker_missing' }
  | { outcome: 'timed_out' }
  | { outcome: 'output_too_large' }
  | { outcome: 'failed'; exitCode: number | null; stderr: string };

// Only the end of the error output is kept.
const STDERR_KEPT_CHARACTERS = 2000;
// The container's own time limit ends this long after ours. It matters only when this process
// was itself killed and could not remove the container.
const CONTAINER_TIMEOUT_MARGIN_SECONDS = 30;

// Docker's client copies the proxy settings of its config file into every container, and a proxy
// address can hold a password. An explicit empty value wins over the copy.
const PROXY_VARIABLES = ['HTTP_PROXY', 'HTTPS_PROXY', 'FTP_PROXY', 'ALL_PROXY', 'NO_PROXY'];
const BLANK_PROXY_ARGUMENTS = PROXY_VARIABLES.flatMap((name) => ['--env', `${name}=`, '--env', `${name.toLowerCase()}=`]);

export function containerArguments(task: Pick<ContainerTask, 'image' | 'command' | 'timeoutMs'>, name: string): string[] {
  const timeoutSeconds = Math.ceil(task.timeoutMs / 1000) + CONTAINER_TIMEOUT_MARGIN_SECONDS;
  return [
    'run',
    '--rm',
    '--interactive',
    `--name=${name}`,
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
    '--pids-limit=256',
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

export function runInContainer(task: ContainerTask): Promise<ContainerRun> {
  const name = `briefrender-read-${randomUUID()}`;
  const environment = dockerEnvironment();
  const child = spawn(task.docker, containerArguments(task, name), { stdio: 'pipe', shell: false, env: environment });

  return new Promise((resolve) => {
    // Set when this process ended the run itself, and why.
    let stopReason: 'timed_out' | 'output_too_large' | null = null;
    const stop = (reason: 'timed_out' | 'output_too_large'): void => {
      if (stopReason !== null) {
        return;
      }
      stopReason = reason;
      // Ending the client alone would leave the container running, so the container is removed.
      const removal = spawn(task.docker, ['rm', '--force', name], { stdio: 'ignore', shell: false, env: environment });
      removal.on('error', () => child.kill('SIGKILL'));
      removal.on('exit', () => child.kill('SIGKILL'));
    };
    const timer = setTimeout(() => stop('timed_out'), task.timeoutMs);

    const chunks: Buffer[] = [];
    let outputBytes = 0;
    child.stdout.on('data', (chunk: Buffer) => {
      outputBytes += chunk.length;
      if (outputBytes > task.maxOutputBytes) {
        stop('output_too_large');
      } else {
        chunks.push(chunk);
      }
    });
    let stderr = '';
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk: string) => {
      stderr = (stderr + chunk).slice(-STDERR_KEPT_CHARACTERS);
    });

    child.on('error', (error: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      resolve(error.code === 'ENOENT' ? { outcome: 'docker_missing' } : { outcome: 'failed', exitCode: null, stderr: error.message });
    });
    child.on('close', (exitCode) => {
      clearTimeout(timer);
      if (stopReason !== null) {
        resolve({ outcome: stopReason });
      } else if (exitCode !== 0) {
        resolve({ outcome: 'failed', exitCode, stderr });
      } else {
        resolve({ outcome: 'finished', output: Buffer.concat(chunks) });
      }
    });

    // A container that ends before it has read everything closes this pipe. The exit code says
    // what happened, so the write error itself is not needed.
    child.stdin.on('error', () => {});
    child.stdin.end(task.input);
  });
}
