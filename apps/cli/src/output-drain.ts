// Writing to stdout and stderr when their reader may be gone, and waiting for them to drain
// before an interrupted run ends the process.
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

// The codes of a write to a pipe with no reader: the first such write, and any after it.
const READER_GONE_CODES: ReadonlySet<string> = new Set(['EPIPE', 'ERR_STREAM_DESTROYED']);

function isReaderGone(error: Error): boolean {
  return 'code' in error && READER_GONE_CODES.has(String(error.code));
}

// For the whole life of a command, whichever it is: main.ts calls this on stdout and stderr
// before anything is written. A reader that has read enough and gone, as in `edit … | head -1`,
// does not stop the command, which goes on and ends with its own exit code. Any other write
// error, such as a full disk, is thrown and ends the process, just as if this listener were not
// there, unless another listener is there to handle it.
export function ignoreReaderGone(stream: Writable): void {
  stream.on('error', (error: Error) => {
    const isHandledElsewhere = stream.listenerCount('error') > 1;
    if (!isReaderGone(error) && !isHandledElsewhere) {
      throw error;
    }
  });
}

// Writes the text and waits until it is handed to the system. A reader that has read enough
// and gone, as in `inspect … | head -1`, is not an error. Any other write error, such as a
// full disk, is returned; null means there was none.
export function writeUnlessReaderGone(stream: Writable, text: string): Promise<Error | null> {
  // The stream also emits the error as an event, which would end the process if nobody listened.
  ignoreWriteErrors(stream);
  return new Promise((resolve) => {
    stream.write(text, (error) => {
      const isRealProblem = error instanceof Error && !isReaderGone(error);
      resolve(isRealProblem ? error : null);
    });
  });
}
