// Runs `work`, which fills a new folder, and removes the folder when the program is ended
// meanwhile: by Ctrl-C, by another ending signal or by process.exit. Only a kill -9, a crash of
// Node itself or a power loss leaves it behind. The caller removes it in every other case.
import { rmSync } from 'node:fs';

const ENDING_SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;

export async function removingWhenInterrupted<T>(folder: string, work: () => Promise<T>): Promise<T> {
  // Synchronous, because nothing asynchronous runs any more while the process ends. A copy that
  // is still going on may add a file meanwhile, so it is tried again.
  const removeFolder = () => rmSync(folder, { recursive: true, force: true, maxRetries: 3 });
  // With a listener Node no longer ends the process on the signal, so it is sent again once the
  // listener is gone. The process then ends as it would have without this file.
  const removeAndEnd = (signal: NodeJS.Signals) => {
    stopListening();
    try {
      removeFolder();
    } finally {
      process.kill(process.pid, signal);
    }
  };
  const stopListening = () => {
    process.off('exit', removeFolder);
    ENDING_SIGNALS.forEach((signal) => process.off(signal, removeAndEnd));
  };
  process.on('exit', removeFolder);
  ENDING_SIGNALS.forEach((signal) => process.on(signal, removeAndEnd));
  try {
    return await work();
  } finally {
    stopListening();
  }
}
