// One round of the collector: finds the trace files it has not dealt with yet and loads each
// into Langfuse.
import { quoted } from '../../../packages/contracts/src/printable-text.ts';
import type { LangfuseSettings } from '../gateway/langfuse-setup.ts';
import type { CollectorState, FileOutcome, HandledFiles } from './collector-state.ts';
import { loadTraceFile } from './langfuse-loader.ts';
import type { LoadOutcome } from './langfuse-loader.ts';
import { MAX_TRACE_FILE_BYTES, TraceStoreError, isTraceFileName } from './trace-store.ts';
import type { TraceStore } from './trace-store.ts';

export interface CollectorParts {
  store: TraceStore;
  state: CollectorState;
  settings: LangfuseSettings;
  fetch: typeof fetch;
  // Aborted by Ctrl-C: the file being sent is finished, and no other is begun.
  stop: AbortSignal;
}

// Why a round ended before every new file was dealt with. All of these can pass.
export type RoundProblem = {
  cause: 'storage-signed-out' | 'storage-unavailable' | 'langfuse-unavailable' | 'langfuse-misconfigured';
  message: string;
};

export interface RoundResult {
  loadedCount: number;
  // One sentence for each file that was set aside for good in this round.
  setAside: string[];
  // Names in the store that are not those of trace files. They are never read.
  otherNames: string[];
  problem: RoundProblem | null;
}

class StoppedError extends Error {}

// Reading from the store changes nothing, so on Ctrl-C it is simply not waited for.
async function unlessStopped<Result>(reading: Promise<Result>, stop: AbortSignal): Promise<Result> {
  let onStop = () => {};
  const stopped = new Promise<never>((_resolve, reject) => {
    onStop = () => reject(new StoppedError());
    stop.addEventListener('abort', onStop, { once: true });
  });
  if (stop.aborted) onStop();
  try {
    return await Promise.race([reading, stopped]);
  } finally {
    stop.removeEventListener('abort', onStop);
  }
}

// Keeps the list small. An empty store forgets nothing: it may be a drive or a shared folder
// that is not connected, whose files would all be loaded again once it is back.
function withoutExpired(handled: HandledFiles, namesInStore: ReadonlySet<string>): HandledFiles {
  if (namesInStore.size === 0) {
    return handled;
  }
  return new Map([...handled].filter(([name]) => namesInStore.has(name)));
}

type FileResult =
  | { kind: 'handled'; outcome: FileOutcome; sentence: string | null }
  | { kind: 'gone' }
  | { kind: 'problem'; problem: RoundProblem };

function resultOfLoading(name: string, outcome: LoadOutcome): FileResult {
  switch (outcome.kind) {
    case 'loaded':
      return { kind: 'handled', outcome: 'loaded', sentence: null };
    case 'rejected':
      return { kind: 'handled', outcome: 'rejected', sentence: `Langfuse rejected ${name} (${outcome.reason}); it is not sent again.` };
    case 'not-a-trace-file':
      return { kind: 'handled', outcome: 'not-a-trace-file', sentence: `${name} does not hold a trace; it is not read again.` };
    case 'try-later':
      return { kind: 'problem', problem: { cause: `langfuse-${outcome.cause}`, message: outcome.message } };
  }
}

async function handleFile(name: string, parts: CollectorParts): Promise<FileResult> {
  const content = await unlessStopped(parts.store.get(name, MAX_TRACE_FILE_BYTES), parts.stop);
  switch (content.kind) {
    case 'missing':
      return { kind: 'gone' };
    case 'too-large':
      return { kind: 'handled', outcome: 'not-a-trace-file', sentence: `${name} is too large for a trace file; it is not read again.` };
    case 'not-a-file':
      return { kind: 'handled', outcome: 'not-a-trace-file', sentence: `${name} is a link or something else that is not a plain file; it is not read again.` };
    case 'bytes':
      return resultOfLoading(name, await loadTraceFile(content.bytes, parts.settings, parts.fetch));
  }
}

// Loads what is new into `result`, and returns why it ended early, or null.
async function loadNewFiles(parts: CollectorParts, result: RoundResult): Promise<RoundProblem | null> {
  const allNames = await unlessStopped(parts.store.list(), parts.stop);
  result.otherNames = allNames.filter((name) => !isTraceFileName(name));
  const traceNames = allNames.filter(isTraceFileName).sort();

  const remembered = await parts.state.read();
  const handled = withoutExpired(remembered, new Set(traceNames));
  // Every name is compared, never only those after the last one: a run that saved its file late
  // has an older time in its name.
  const newNames = traceNames.filter((name) => !handled.has(name));
  if (newNames.length > 0 || handled.size !== remembered.size) {
    // Written before the first file is sent as well, so that a list that cannot be written is
    // found out while nothing has been loaded.
    await parts.state.write(handled);
  }

  for (const name of newNames) {
    const file = await handleFile(name, parts);
    if (file.kind === 'problem') {
      return file.problem;
    }
    if (file.kind === 'gone') {
      continue;
    }
    // If the program is killed between the answer from Langfuse and this line, the file is sent
    // a second time in the next round. The other order could lose it, which is worse.
    handled.set(name, file.outcome);
    await parts.state.write(handled);
    if (file.outcome === 'loaded') result.loadedCount += 1;
    if (file.sentence !== null) result.setAside.push(file.sentence);
  }
  return null;
}

export async function collectOnce(parts: CollectorParts): Promise<RoundResult> {
  const result: RoundResult = { loadedCount: 0, setAside: [], otherNames: [], problem: null };
  try {
    result.problem = await loadNewFiles(parts, result);
  } catch (error) {
    if (error instanceof StoppedError) {
      return result;
    }
    if (!(error instanceof TraceStoreError) || error.kind === 'setup') throw error;
    result.problem = { cause: error.kind === 'signed-out' ? 'storage-signed-out' : 'storage-unavailable', message: error.message };
  }
  return result;
}

// Names were given by whoever can write to the store, so only one is shown, escaped.
export function otherNamesSentence(names: readonly string[]): string | null {
  const [firstName] = names;
  if (firstName === undefined) {
    return null;
  }
  return names.length === 1
    ? `Left alone 1 file whose name is not that of a trace file: ${quoted(firstName)}.`
    : `Left alone ${names.length} files whose names are not those of trace files, such as ${quoted(firstName)}.`;
}
