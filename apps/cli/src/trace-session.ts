// The id that groups the traces of one output folder's runs, kept in a small file in that
// folder. It is random, so it says nothing about the deck, the folder or the person.
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import * as z from 'zod';
import { writeFileAtomically } from '../../media-executor/src/job-files.ts';
import { readFileSafely } from '../../media-executor/src/brief-deck/safe-file.ts';

export const TRACE_SESSION_FILE = 'trace-session.json';

// The file this program writes has about 60 bytes.
const MAX_SESSION_FILE_BYTES = 1_000;

// Version 4 is the random kind. Whatever else the file says is never sent.
const TraceSessionSchema = z.object({ session_id: z.uuidv4() });

export type TraceSessionReading = { kind: 'read'; sessionId: string } | { kind: 'missing' } | { kind: 'unusable' };

// Never fails: whatever is wrong with the file, it is unusable.
export async function readTraceSession(folder: string): Promise<TraceSessionReading> {
  try {
    const reading = await readFileSafely(join(folder, TRACE_SESSION_FILE), { maxBytes: MAX_SESSION_FILE_BYTES, refuseSymlink: true });
    if (reading.status === 'read') {
      const content: unknown = JSON.parse(new TextDecoder().decode(reading.bytes));
      return { kind: 'read', sessionId: TraceSessionSchema.parse(content).session_id };
    }
    const isMissing = typeof reading.reason === 'object' && reading.reason.errorCode === 'ENOENT';
    return { kind: isMissing ? 'missing' : 'unusable' };
  } catch {
    return { kind: 'unusable' };
  }
}

// The folder's session id, made on first use. Call it only for a run that is really traced. A plan
// run calls it while holding the plan lock, so that two cannot each make one. A paid voice run does
// not hold that lock; at worst its trace is not grouped with the others. It never fails: a file that
// cannot be used is left as it is, and this run gets an id of its own. `newId` is the id to use when
// the folder has none; a run of an experiment passes the experiment's.
export async function traceSessionId(folder: string, newId: string = randomUUID()): Promise<string> {
  const session = await readTraceSession(folder);
  if (session.kind === 'read') {
    return session.sessionId;
  }
  if (session.kind === 'missing') {
    const content = `${JSON.stringify({ session_id: newId })}\n`;
    // Not writable. A trace that is not grouped is no reason to stop the run.
    await writeFileAtomically(join(folder, TRACE_SESSION_FILE), content).catch(() => {});
  }
  return newId;
}
