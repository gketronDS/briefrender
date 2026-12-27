// Installs the packages of the tried version, only when package-lock.json has changed.
import { createHash } from 'node:crypto';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { installEnvironment } from './environment.ts';
import { runProgram } from './run-program.ts';

export interface InstallCommand {
  program: string;
  args: string[];
}

// The npm that runs this command, so that both use the same version.
export function npmInstallCommand(env: NodeJS.ProcessEnv): InstallCommand {
  // --ignore-scripts: a package must not run code just by being installed. None here needs to.
  const args = ['ci', '--ignore-scripts', '--no-audit', '--no-fund'];
  const npmScript = env.npm_execpath ?? '';
  if (basename(npmScript) === 'npm-cli.js') {
    return { program: process.execPath, args: [npmScript, ...args] };
  }
  return { program: 'npm', args };
}

export interface InstallOptions {
  folder: string;
  command: InstallCommand;
  stop: AbortSignal;
  say: (line: string) => void;
  onOutput: (chunk: Buffer) => void;
}

// Null when the packages are ready, otherwise what went wrong.
export async function installIfNeeded(options: InstallOptions): Promise<string | null> {
  const { folder } = options;
  // Checked before npm starts: without this file npm would look for one in the folders above,
  // and install into the user's own checkout.
  const lockText = await readFile(join(folder, 'package-lock.json')).catch(() => null);
  if (lockText === null) {
    return 'this version has no package-lock.json';
  }
  const lockDigest = createHash('sha256').update(lockText).digest('hex');
  const markerPath = join(folder, 'node_modules', '.briefrender-try-installed');
  const installedDigest = await readFile(markerPath, 'utf8').catch(() => '');
  if (installedDigest === lockDigest) {
    return null;
  }

  options.say('Installing packages; this can take a minute.');
  // Written again only at the end, so an install that was cut off is repeated.
  await rm(markerPath, { force: true });
  const installed = await runProgram(options.command.program, options.command.args, {
    cwd: folder,
    env: installEnvironment(process.env),
    isKillable: true,
    stop: options.stop,
    onOutput: options.onOutput,
  });
  if (installed.exitCode !== 0) {
    return 'the packages could not be installed';
  }
  try {
    await writeFile(markerPath, lockDigest);
  } catch {
    return 'npm ended without an error but made no node_modules folder';
  }
  return null;
}
