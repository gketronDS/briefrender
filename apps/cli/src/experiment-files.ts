// The two files that connect a `plan` or `story` run with the program that runs an experiment. That program
// makes a fresh folder for each attempt, writes experiment-attempt.json into it and starts the
// ordinary command. The run copies those labels onto its trace, and leaves the trace's id in
// trace-written.json.
//
// Unlike trace-session.ts, a file that cannot be used stops the run: a paid attempt that nobody can
// find under its experiment is wasted money.
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import * as z from 'zod';
import { printableSentence } from '../../../packages/contracts/src/printable-text.ts';
import { readFileSafely } from '../../media-executor/src/brief-deck/safe-file.ts';
import { writeFileAtomically } from '../../media-executor/src/job-files.ts';
import type { ExperimentAttempt, RunFacts, RunTracing } from '../../orchestrator/gateway/langfuse-run.ts';
import { firstProblem } from './input-problem.ts';
import { fileSystemError } from './plan-files.ts';
import { TRACE_SESSION_FILE, readTraceSession, traceSessionId } from './trace-session.ts';

export const EXPERIMENT_ATTEMPT_FILE = 'experiment-attempt.json';
export const TRACE_WRITTEN_FILE = 'trace-written.json';

// A complete file has about 350 bytes.
const MAX_ATTEMPT_FILE_BYTES = 2_000;

// Every value goes to the tracking server, so none has room for a sentence.
export const ExperimentAttemptSchema: z.ZodType<ExperimentAttempt> = z.strictObject({
  experiment_id: z.uuidv4(),
  variant: z.enum(['baseline', 'candidate']),
  case_id: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,79}$/),
  case_version: z.number().int().min(1),
  case_sha256: z.string().regex(/^[0-9a-f]{64}$/),
  attempt: z.number().int().min(1).max(100),
  kind: z.enum(['real', 'rehearsal']),
});

export type AttemptReading =
  // An ordinary run, not one of an experiment.
  | { kind: 'none' }
  | { kind: 'attempt'; attempt: ExperimentAttempt }
  // One plain sentence that says why the run must not start.
  | { kind: 'problem'; message: string };

// Said by a run that would have been recorded and stops instead. Nothing was sent by then.
export const RECORDING_NOT_STARTED = 'Nothing was sent, because the recording of this run could not be started; installing the packages again with npm ci may help.';

const NOTHING_DONE = 'Nothing was sent or written.';

function problem(sentence: string): AttemptReading & { kind: 'problem' } {
  return { kind: 'problem', message: printableSentence(`${sentence} ${NOTHING_DONE}`) };
}

export async function readExperimentAttempt(folder: string): Promise<AttemptReading> {
  const path = join(folder, EXPERIMENT_ATTEMPT_FILE);
  const reading = await readFileSafely(path, { maxBytes: MAX_ATTEMPT_FILE_BYTES, refuseSymlink: true });
  if (reading.status === 'failed') {
    const { reason } = reading;
    const errorCode = typeof reason === 'object' ? reason.errorCode : null;
    if (errorCode === 'ENOENT') {
      return { kind: 'none' };
    }
    const whyNot = errorCode === 'ELOOP' ? 'it is a link' : (errorCode ?? (reason === 'too_large' ? 'it is too large' : 'it is not a file'));
    return problem(`Cannot use the experiment file ${path}: ${whyNot}.`);
  }
  try {
    const content: unknown = JSON.parse(new TextDecoder().decode(reading.bytes));
    return { kind: 'attempt', attempt: ExperimentAttemptSchema.parse(content) };
  } catch (error) {
    return problem(`Cannot use the experiment file ${path}: ${firstProblem(error)}.`);
  }
}

// The attempt this run belongs to, once it is known to fit the run and the folder's session.
export async function readAttemptForRun(folder: string, isPaid: boolean): Promise<AttemptReading> {
  const reading = await readExperimentAttempt(folder);
  if (reading.kind !== 'attempt') {
    return reading;
  }
  const { attempt } = reading;
  const path = join(folder, EXPERIMENT_ATTEMPT_FILE);
  if (isPaid && attempt.kind === 'rehearsal') {
    return problem(`${path} marks a rehearsal, but this would be a paid run.`);
  }
  if (!isPaid && attempt.kind === 'real') {
    return problem(`${path} marks a real attempt, but this is a run with the free stand-in.`);
  }
  // A session file that is there but damaged would leave the run outside the experiment as well.
  const session = await readTraceSession(folder);
  const isOtherSession = session.kind === 'unusable' || (session.kind === 'read' && session.sessionId !== attempt.experiment_id);
  if (isOtherSession) {
    return problem(`The experiment in ${path} is not the session in ${join(folder, TRACE_SESSION_FILE)}.`);
  }
  return reading;
}

// What the whole trace of a run says about it. Call it only for a run that is really traced, because
// it may write the folder's session file.
export async function runFactsOf(folder: string, environment: RunFacts['environment'], attempt: ExperimentAttempt | null): Promise<RunFacts> {
  if (attempt === null) {
    return { environment, sessionId: await traceSessionId(folder) };
  }
  const sessionId = await traceSessionId(folder, attempt.experiment_id);
  return { environment, sessionId, experimentAttempt: attempt };
}

// Called before an attempt starts, while the folder's lock is held: a trace file left by an earlier run
// would name the wrong trace. Returns the sentence that stops the run when it cannot be removed.
export async function forgetWrittenTrace(folder: string): Promise<string | null> {
  const path = join(folder, TRACE_WRITTEN_FILE);
  try {
    // A link is removed itself, not what it leads to.
    await rm(path, { force: true });
    return null;
  } catch (error) {
    const fileError = fileSystemError(error);
    if (fileError === null) throw error;
    return problem(`Cannot remove ${path}, which names the trace of an earlier run (${fileError.code}).`).message;
  }
}

// Called when an attempt has ended, whether or not it made anything. Without an attempt, or when no
// trace has begun, it does nothing. Returns the sentence to show when the file cannot be written;
// that is no reason to fail the run.
export async function rememberWrittenTrace(folder: string, tracing: Pick<RunTracing, 'planTrace'> | null): Promise<string | null> {
  const planTrace = tracing?.planTrace() ?? null;
  if (planTrace?.experimentAttempt === undefined) {
    return null;
  }
  const path = join(folder, TRACE_WRITTEN_FILE);
  try {
    await writeFileAtomically(path, `${JSON.stringify({ trace_id: planTrace.traceId })}\n`);
    return null;
  } catch (error) {
    const code = fileSystemError(error)?.code ?? 'unexpected error';
    return printableSentence(`Cannot write ${path} (${code}). The run itself is not affected.`);
  }
}
