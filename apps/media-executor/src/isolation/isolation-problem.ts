// Whether the container that opens untrusted files can be used at all on this computer.
import { runInContainer, shortReason } from './container-run.ts';
import { DEFAULT_READER_IMAGE } from './read-untrusted-file.ts';
import type { Isolation } from './read-untrusted-file.ts';

const TIMEOUT_MS = 60_000;
// The newest of the programs in the image. An image from before it was added cannot make videos.
const NEEDED_FILE = '/app/apps/media-executor/src/isolation/make-video-task.ts';
const ADVICE = 'docs/untrusted-files.md says how to build it';

// A sentence for the person who starts the program, or null when the container works. It can hold
// Docker's own words, so it is not safe to print as it is.
export async function findIsolationProblem(isolation: Isolation): Promise<string | null> {
  const image = isolation.image || DEFAULT_READER_IMAGE;
  const run = await runInContainer({
    docker: isolation.docker ?? 'docker',
    image,
    command: ['test', '-f', NEEDED_FILE],
    input: new Uint8Array(),
    timeoutMs: TIMEOUT_MS,
    maxOutputBytes: 1000,
  });
  if (run.outcome === 'finished') {
    return null;
  }
  if (run.outcome === 'docker_missing') {
    return 'Docker was not found, and with --isolated files are only opened inside a container.';
  }
  if (run.outcome === 'failed' && run.exitCode === 1 && run.stderr.trim() === '') {
    return `The container image ${image} is older than this program. Build it again; ${ADVICE}.`;
  }
  const reason = run.outcome === 'failed' ? shortReason(run.stderr) : 'it did not answer in time';
  return `The container image ${image} cannot be used (${reason}). It has to be on this computer; ${ADVICE}.`;
}
