// Which job folder a page belongs to. The editor can be ended and started again with another folder
// on the same port while a page is open, and a copy of the folder holds the same plan. So the page
// is told an id of the folder and sends it back with every change.
//
// It is made from the real path: the same after a restart, and another one for a copy.
import { createHash } from 'node:crypto';
import type { IncomingMessage } from 'node:http';

const JOB_HEADER = 'x-script-job';
const OTHER_JOB = 'The editor in the terminal now works on another job folder than this page, so nothing was changed. Start it again with the earlier folder. Or copy or download what you want to keep, and reload this page.';

export function jobIdOf(realJobFolder: string): string {
  return createHash('sha256').update(realJobFolder).digest('hex');
}

// Null when the request is for this folder, or does not say for which.
export function findOtherJob(request: IncomingMessage, realJobFolder: string): string | null {
  const sent = request.headers[JOB_HEADER];
  return sent === undefined || sent === jobIdOf(realJobFolder) ? null : OTHER_JOB;
}
