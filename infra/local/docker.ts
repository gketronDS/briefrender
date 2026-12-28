// Every Docker command goes through `runDocker`. Its output is never shown, because it can quote
// a line of a .env file.
import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { dockerEnvironment } from '../try-loop/environment.ts';
import { runProgram } from '../try-loop/run-program.ts';
import type { ProgramResult } from '../try-loop/run-program.ts';
import type { LocalService } from './services.ts';

// Docker can be slow to answer while it is starting.
const LOOK_LIMIT_MS = 20_000;

export type DockerState = 'ready' | 'not running' | 'not installed';

export function runBesidePage(program: string, args: string[], stop: AbortSignal, limitMs?: number, folder = process.cwd()): Promise<ProgramResult> {
  return runProgram(program, args, {
    cwd: folder,
    env: dockerEnvironment(process.env),
    // Cutting off a Docker command harms nothing: the containers belong to Docker itself.
    isKillable: true,
    stop,
    ...(limitMs === undefined ? {} : { limitMs }),
  });
}

export async function lookAtDocker(stop: AbortSignal): Promise<DockerState> {
  const version = await runBesidePage('docker', ['--version'], stop, LOOK_LIMIT_MS);
  if (version.exitCode !== 0) {
    return 'not installed';
  }
  return (await isDockerRunning(stop)) ? 'ready' : 'not running';
}

export async function isDockerRunning(stop: AbortSignal): Promise<boolean> {
  const info = await runBesidePage('docker', ['info', '--format', '{{.ServerVersion}}'], stop, LOOK_LIMIT_MS);
  // Some versions end without an error and only leave the server's version out.
  return info.exitCode === 0 && info.stdout.trim() !== '';
}

// True when Docker reports success.
export async function runCompose(root: string, service: LocalService, args: string[], stop: AbortSignal): Promise<boolean> {
  // Run in the service's folder too, so that the .env file of another folder can never count.
  const folder = join(root, service.folder);
  const result = await runBesidePage('docker', ['compose', '--project-directory', folder, ...args], stop, undefined, folder);
  return result.exitCode === 0;
}

// The same command as the user can type it in the root of the repository.
export function typedCompose(service: LocalService, args: string): string {
  return `docker compose --project-directory ${service.folder} ${args}`;
}

// The file that the service needs and that is not there, as a path from the root of the
// repository. Null when nothing is missing.
export async function findMissingSecrets(root: string, { folder, secrets }: LocalService): Promise<string | null> {
  if (secrets === null) {
    return null;
  }
  const found = await stat(join(root, folder, secrets.neededFile)).catch(() => null);
  return found !== null && found.isFile() ? null : `${folder}/${secrets.neededFile}`;
}
