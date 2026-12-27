// One round of the collector: finds the trace files it has not dealt with yet and loads each
// into Langfuse.
import { quoted } from '../../../packages/contracts/src/printable-text.ts';
import type { LangfuseSettings } from '../gateway/langfuse-setup.ts';
import type { CollectorMemory, CollectorState, FileOutcome } from './collector-state.ts';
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
  // One sentence for each file that was set aside in this round, for good or as one that keeps
  // failing.
  setAside: string[];
  // Names in the store that are not those of trace files. They are never read.
  otherNames: string[];
  problem: RoundProblem | null;
}

// In how many rounds Langfuse must fail a file and yet take another one, before the trouble is
// taken to be the file and not the server.
const ROUNDS_UNTIL_REPORTED = 3;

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
function withoutExpired({ handled, failing }: CollectorMemory, namesInStore: ReadonlySet<string>): CollectorMemory {
  if (namesInStore.size === 0) {
    return { handled, failing };
  }
  return {
    handled: new Map([...handled].filter(([name]) => namesInStore.has(name))),
    failing: new Map([...failing].filter(([name]) => namesInStore.has(name))),
  };
}

type FileResult =
  | { kind: 'handled'; outcome: FileOutcome; sentence: string | null }
  | { kind: 'gone' }
  | { kind: 'problem'; mayBeTheFile: boolean; problem: RoundProblem };

function resultOfLoading(name: string, outcome: LoadOutcome): FileResult {
  switch (outcome.kind) {
    case 'loaded':
      return { kind: 'handled', outcome: 'loaded', sentence: null };
    case 'rejected':
      return { kind: 'handled', outcome: 'rejected', sentence: `Langfuse rejected ${name} (${outcome.reason}); it is not sent again.` };
    case 'not-a-trace-file':
      return { kind: 'handled', outcome: 'not-a-trace-file', sentence: `${name} does not hold a trace; it is not read again.` };
    case 'try-later':
      return { kind: 'problem', mayBeTheFile: outcome.mayBeTheFile, problem: { cause: `langfuse-${outcome.cause}`, message: outcome.message } };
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

// Files that failed before come last, the one tried longest ago first. So each round begins with
// another file, and one that always fails cannot hold up the others for ever.
function inOrderOfTrying(newNames: readonly string[], memory: CollectorMemory): string[] {
  const neverFailed = newNames.filter((name) => !memory.failing.has(name));
  const failedBefore = [...memory.failing.keys()].filter((name) => newNames.includes(name));
  return [...neverFailed, ...failedBefore];
}

// Remembers that Langfuse failed this file, and moves it to the end of those that failed. Returns
// in how many rounds that happened although Langfuse took another file.
function rememberFailure(name: string, tookAnotherFile: boolean, memory: CollectorMemory): number {
  const earlierCount = memory.failing.get(name) ?? 0;
  const count = tookAnotherFile ? earlierCount + 1 : earlierCount;
  memory.failing.delete(name);
  memory.failing.set(name, count);
  return count;
}

function keepsFailingSentence(name: string, server: string): string {
  return `Langfuse at ${server} answers ${name} with an error every time, although it takes other files; it is left for last and tried again in every round.`;
}

// Loads what is new into `result`, and returns why it ended early, or null.
async function loadNewFiles(parts: CollectorParts, result: RoundResult): Promise<RoundProblem | null> {
  const { state, settings } = parts;
  const allNames = await unlessStopped(parts.store.list(), parts.stop);
  result.otherNames = allNames.filter((name) => !isTraceFileName(name));
  const traceNames = allNames.filter(isTraceFileName).sort();

  const remembered = await state.read();
  const memory = withoutExpired(remembered, new Set(traceNames));
  // Every name is compared, never only those after the last one: a run that saved its file late
  // has an older time in its name.
  const newNames = traceNames.filter((name) => !memory.handled.has(name));
  if (newNames.length > 0 || memory.handled.size !== remembered.handled.size) {
    // Written before the first file is sent as well, so that a list that cannot be written is
    // found out while nothing has been loaded.
    await state.write(memory);
  }

  let tookAFile = false;
  for (const name of inOrderOfTrying(newNames, memory)) {
    const file = await handleFile(name, parts);
    if (file.kind === 'gone') {
      continue;
    }
    if (file.kind === 'problem') {
      if (!file.mayBeTheFile) {
        return file.problem;
      }
      const earlierCount = memory.failing.get(name) ?? 0;
      const count = rememberFailure(name, tookAFile, memory);
      await state.write(memory);
      if (count < ROUNDS_UNTIL_REPORTED) {
        // It may well be the server, which should not be asked again and again.
        return file.problem;
      }
      if (earlierCount < ROUNDS_UNTIL_REPORTED) {
        result.setAside.push(keepsFailingSentence(name, settings.baseUrl));
      }
      continue;
    }
    // If the program is killed between the answer from Langfuse and this line, the file is sent
    // a second time in the next round. The other order could lose it, which is worse.
    memory.handled.set(name, file.outcome);
    memory.failing.delete(name);
    await state.write(memory);
    if (file.outcome === 'loaded') {
      result.loadedCount += 1;
      tookAFile = true;
    }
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
