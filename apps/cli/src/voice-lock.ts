// One paid voice command at a time in a job folder. Two that start together would both find the
// same scenes unpaid and both pay for them. So the command holds the file voice.lock from before
// it looks at the folder until its last file is written, and a second one is refused.
import { closeSync, lstatSync, openSync, readFileSync, rmSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { fileSystemError } from './plan-files.ts';

const LOCK_FILE = 'voice.lock';
// A process id, what holds the lock, and a line end; anything longer was not written here.
const MAX_LOCK_BYTES = 30;
const ENDING_SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;

export type VoiceLockResult<T> = { ok: true; value: T } | { ok: false; message: string };

// What the lock is held for: a voice command, or the script editor while it changes which recording
// a scene uses. Only the first one can have sent something.
export type LockHolder = 'voice' | 'recordings';

// What the lock says, or null when it says nothing that was written here.
function readLock(path: string): { processId: number; holder: LockHolder } | null {
  try {
    const status = lstatSync(path);
    if (!status.isFile() || status.size > MAX_LOCK_BYTES) {
      return null;
    }
    const text = readFileSync(path, 'utf8');
    const [, processId, isForRecordings] = /^([1-9]\d{0,9})( recordings)?\n$/.exec(text) ?? [];
    return processId === undefined ? null : { processId: Number(processId), holder: isForRecordings === undefined ? 'voice' : 'recordings' };
  } catch {
    // The command that held it may just have ended.
    return null;
  }
}

// Signal 0 is not sent; it only asks whether the process is there.
function isRunning(processId: number): boolean {
  try {
    process.kill(processId, 0);
    return true;
  } catch (error) {
    return fileSystemError(error)?.code !== 'ESRCH';
  }
}

function recordingsLockMessage(processId: number): string {
  const deleteIt = `If no voice command and no script editor is working in this folder, delete the file ${LOCK_FILE} there and try again.`;
  if (isRunning(processId)) {
    return `The script editor (process ${processId}) is changing a recording in this folder. Nothing was sent. Wait for it to end. ${deleteIt}`;
  }
  return (
    `The script editor (process ${processId}, no longer running on this computer) was stopped while it changed a recording. ` +
    `It had sent nothing, and nothing was sent now. ${deleteIt}`
  );
}

// A lock is never taken over, also when its process has ended: a request of that run may have
// been paid for, and process ids mean nothing on another computer that shares the folder.
function lockedMessage(path: string): string {
  const deleteIt = `If no voice command is running in this folder, delete the file ${LOCK_FILE} there and run this again.`;
  const lock = readLock(path);
  if (lock === null) {
    return `Another voice command seems to be working in this folder. Nothing was sent. ${deleteIt}`;
  }
  const { processId } = lock;
  if (lock.holder === 'recordings') {
    return recordingsLockMessage(processId);
  }
  if (isRunning(processId)) {
    return `Another voice command (process ${processId}) is working in this folder. Nothing was sent. Wait for it to end. ${deleteIt}`;
  }
  return (
    `An earlier voice command (process ${processId}, no longer running on this computer) was stopped before it finished. ` +
    `Nothing was sent now, but its last request may have been billed; voice-cost.json lists what it sent. ${deleteIt}`
  );
}

// The flag 'wx' creates the file or fails when it exists, in one step of the file system.
function createLockFile(path: string, holder: LockHolder): void {
  const file = openSync(path, 'wx');
  let isWritten = false;
  try {
    writeSync(file, holder === 'voice' ? `${process.pid}\n` : `${process.pid} ${holder}\n`);
    isWritten = true;
  } finally {
    closeSync(file);
    // On a full disk the file is there but empty. It is ours, and would block every later run.
    if (!isWritten) {
      rmSync(path, { force: true });
    }
  }
}

// Runs `work` while holding the lock, and removes the lock however the work ends. Only a
// kill -9, a crash of Node itself or a power loss leaves it behind.
export async function withVoiceLock<T>(folder: string, work: () => Promise<T>, holder: LockHolder = 'voice'): Promise<VoiceLockResult<T>> {
  const path = join(folder, LOCK_FILE);
  try {
    createLockFile(path, holder);
  } catch (error) {
    const problem = fileSystemError(error);
    if (problem === null) throw error;
    const message = problem.code === 'EEXIST' ? lockedMessage(path) : `Cannot create ${LOCK_FILE} in the job folder (${problem.code}). Nothing was sent.`;
    return { ok: false, message };
  }

  // Synchronous, because nothing asynchronous runs any more while the process ends.
  const removeLock = () => rmSync(path, { force: true });
  const onSignal = (signal: NodeJS.Signals) => {
    // While scenes are sent, the paid run listens too: it still waits for the last reply and
    // then ends by itself. The lock stays until then.
    const isHandledElsewhere = process.listenerCount(signal) > 1;
    if (isHandledElsewhere) {
      return;
    }
    // With a listener Node does not end the process on a signal, so it is sent again without.
    removeLock();
    stopListening();
    process.kill(process.pid, signal);
  };
  const stopListening = () => {
    process.off('exit', removeLock);
    ENDING_SIGNALS.forEach((signal) => process.off(signal, onSignal));
  };
  process.on('exit', removeLock);
  ENDING_SIGNALS.forEach((signal) => process.on(signal, onSignal));

  try {
    return { ok: true, value: await work() };
  } finally {
    stopListening();
    removeLock();
  }
}
