// Shell scripts that stand in for the Docker program, for tests that need no real container.
import { chmod, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPOSITORY = fileURLToPath(new URL('../../../..', import.meta.url)).replace(/\/$/, '');

// findIsolationProblem asks with `test -f`. The answer is yes.
const CHECK_OF_IMAGE = 'case "$*" in *" test -f "*) exit 0;; esac';

// `body` is what it does for `docker run`, apart from the question whether the image can be used. It lists no containers and "removes" any.
export async function writeStandInDocker(folder: string, body: string): Promise<string> {
  const docker = join(folder, 'stand-in-docker');
  await writeFile(docker, `#!/bin/sh\nif [ "$1" = ps ]; then exit 0; fi\nif [ "$1" = rm ]; then echo "$4"; exit 0; fi\n${CHECK_OF_IMAGE}\n${body}\n`);
  await chmod(docker, 0o755);
  return docker;
}

// Runs the program that is meant for the container, but right here: everything between it and its
// caller is then as it is with a real container. Only for files that a test made itself.
export function writeDockerWithoutContainer(folder: string): Promise<string> {
  // What stands before `--kill-after=5 <seconds>` is for Docker; the command comes after it.
  const command = `while [ "$1" != --kill-after=5 ]; do shift; done\nshift 3\nexec '${process.execPath}' "${REPOSITORY}\${1#/app}"`;
  return writeStandInDocker(folder, command);
}
