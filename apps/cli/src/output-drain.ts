// Waiting for stdout and stderr to drain before an interrupted run ends the process.
//
// After Ctrl-C on `plan … | tee log`, the signal reaches the whole pipeline, so the reader
// of stdout may already be gone when the cost lines are written. A write to such a pipe
// fails with EPIPE, and the stream then emits 'error' on a later tick. With no listener,
// Node turns that into a crash: a stack trace and exit code 1 instead of 128 + n. Here a
// write error only means that nothing more can be written, and the run carries on.
import type { Writable } from 'node:stream';

// Adds a listener that ignores the stream's write errors from now on. It must be attached
// before the cost lines are written, not just before draining: the error of a failed write
// is emitted on its own tick, which can come before the drain starts. main.ts calls this
// as soon as an interruption is heard, before the plan command prints anything more.
export function ignoreWriteErrors(stream: Writable): void {
  stream.on('error', () => {});
}

// Resolves once everything written to the stream so far has been handed to the system:
// a write's callback runs after that write and every earlier one have been flushed. It
// also resolves when the stream reports an error or has been destroyed, so it never hangs
// on a stream that can no longer be written to.
export function flushed(stream: Writable): Promise<void> {
  return new Promise((resolve) => {
    if (stream.destroyed) {
      resolve();
      return;
    }
    stream.once('error', () => resolve());
    stream.write('', () => resolve());
  });
}
