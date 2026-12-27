// One round of the collector: finds the trace files it has not dealt with yet and loads each
// into Langfuse.
import { quoted } from '../../../packages/contracts/src/printable-text.ts';
import type { LangfuseSettings } from '../gateway/langfuse-setup.ts';
import type { CollectorMemory, CollectorState, FailingFile, FileOutcome } from './collector-state.ts';
import { loadTraceFile, serverAnswers, unreachableMessage } from './langfuse-loader.ts';
import type { LoadOutcome } from './langfuse-loader.ts';
import { MAX_TRACE_FILE_BYTES, TraceStoreError, isTraceFileName } from './trace-store.ts';
import type { TraceFileContent, TraceStore } from './trace-store.ts';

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

// In how many rounds a file must fail while another one does not, before the trouble is taken to
// be the file and not the server or the storage.
const ROUNDS_UNTIL_REPORTED = 3;
// How often a file is sent without an answer. Langfuse may record it again each time.
const MAX_UNANSWERED = 3;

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
  // Something that would meet every file.
  | { kind: 'problem'; problem: RoundProblem }
  // `reportSentence` is for a file that keeps failing while others do not.
  | { kind: 'failed'; wasUnanswered: boolean; problem: RoundProblem; reportSentence: string };

function resultOfLoading(name: string, outcome: LoadOutcome, server: string): FileResult {
  const reportSentence = `Langfuse at ${server} answers ${name} with an error every time, although it takes other files; it is left for last and tried again in every round.`;
  switch (outcome.kind) {
    case 'loaded':
      return { kind: 'handled', outcome: 'loaded', sentence: null };
    case 'rejected':
      return { kind: 'handled', outcome: 'rejected', sentence: `Langfuse rejected ${name} (${outcome.reason}); it is not sent again.` };
    case 'not-a-trace-file':
      return { kind: 'handled', outcome: 'not-a-trace-file', sentence: `${name} does not hold a trace; it is not read again.` };
    case 'try-later': {
      const problem: RoundProblem = { cause: `langfuse-${outcome.cause}`, message: outcome.message };
      return outcome.mayBeTheFile ? { kind: 'failed', wasUnanswered: false, problem, reportSentence } : { kind: 'problem', problem };
    }
    case 'no-answer':
      return { kind: 'failed', wasUnanswered: true, problem: { cause: 'langfuse-unavailable', message: outcome.message }, reportSentence };
  }
}

// The storage has just listed its files, so a failure to read one may be about that file only.
// An expired sign-in is not.
function resultOfUnreadable(name: string, error: unknown): FileResult {
  if (!(error instanceof TraceStoreError) || error.kind !== 'unavailable') throw error;
  return {
    kind: 'failed',
    wasUnanswered: false,
    problem: { cause: 'storage-unavailable', message: `The trace file ${name} could not be read. ${error.message}` },
    reportSentence: `The trace file ${name} cannot be read, although others can; it is left for last and tried again in every round. ${error.message}`,
  };
}

async function handleFile(name: string, parts: CollectorParts): Promise<FileResult> {
  let content: TraceFileContent;
  try {
    content = await unlessStopped(parts.store.get(name, MAX_TRACE_FILE_BYTES), parts.stop);
  } catch (error) {
    return resultOfUnreadable(name, error);
  }
  switch (content.kind) {
    case 'missing':
      return { kind: 'gone' };
    case 'too-large':
      return { kind: 'handled', outcome: 'not-a-trace-file', sentence: `${name} is too large for a trace file; it is not read again.` };
    case 'not-a-file':
      return { kind: 'handled', outcome: 'not-a-trace-file', sentence: `${name} is a link or something else that is not a plain file; it is not read again.` };
    case 'bytes':
      return resultOfLoading(name, await loadTraceFile(content.bytes, parts.settings, parts.fetch), parts.settings.baseUrl);
  }
}

// Files that failed before come last, the one tried longest ago first. So each round begins with
// another file, and one that always fails cannot hold up the others for ever.
function inOrderOfTrying(newNames: readonly string[], memory: CollectorMemory): string[] {
  const neverFailed = newNames.filter((name) => !memory.failing.has(name));
  const failedBefore = [...memory.failing.keys()].filter((name) => newNames.includes(name));
  return [...neverFailed, ...failedBefore];
}

// Counts one more failure of this file and moves it to the end of those that failed.
function rememberFailure(name: string, wasUnanswered: boolean, anotherWentWell: boolean, memory: CollectorMemory): FailingFile {
  const earlier = memory.failing.get(name) ?? { failedAlone: 0, unanswered: 0 };
  const failure = {
    failedAlone: earlier.failedAlone + (anotherWentWell ? 1 : 0),
    unanswered: earlier.unanswered + (wasUnanswered ? 1 : 0),
  };
  memory.failing.delete(name);
  memory.failing.set(name, failure);
  return failure;
}

function unansweredSentence(name: string, server: string): string {
  return `Langfuse at ${server} was sent ${name} ${MAX_UNANSWERED} times without an answer and may have recorded it, so it is not sent again; docs/collecting-traces.md says how to load it if it is missing.`;
}

// After a file was sent without an answer, the server is first asked whether it is there. While it
// is not, nothing is sent: that could only add copies, and use up the tries of files that are fine.
async function findSilentServer(newNames: readonly string[], memory: CollectorMemory, parts: CollectorParts): Promise<RoundProblem | null> {
  const someWereUnanswered = newNames.some((name) => (memory.failing.get(name)?.unanswered ?? 0) > 0);
  if (!someWereUnanswered) {
    return null;
  }
  const isThere = await unlessStopped(serverAnswers(parts.settings, parts.fetch), parts.stop);
  return isThere ? null : { cause: 'langfuse-unavailable', message: unreachableMessage(parts.settings.baseUrl) };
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

  const silentServer = await findSilentServer(newNames, memory, parts);
  if (silentServer !== null) {
    return silentServer;
  }

  let tookAFile = false;
  for (const name of inOrderOfTrying(newNames, memory)) {
    const file = await handleFile(name, parts);
    if (file.kind === 'gone') {
      continue;
    }
    if (file.kind === 'problem') {
      return file.problem;
    }
    if (file.kind === 'failed') {
      const earlierCount = memory.failing.get(name)?.failedAlone ?? 0;
      const failure = rememberFailure(name, file.wasUnanswered, tookAFile, memory);
      const isGivenUp = failure.unanswered >= MAX_UNANSWERED;
      if (isGivenUp) {
        memory.handled.set(name, 'no-answer');
        memory.failing.delete(name);
      }
      await state.write(memory);
      if (isGivenUp) {
        result.setAside.push(unansweredSentence(name, settings.baseUrl));
        continue;
      }
      if (failure.failedAlone < ROUNDS_UNTIL_REPORTED) {
        // It may well be the server or the storage, which should not be asked again and again.
        return file.problem;
      }
      if (earlierCount < ROUNDS_UNTIL_REPORTED) {
        result.setAside.push(file.reportSentence);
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
