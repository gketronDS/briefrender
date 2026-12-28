// A loop that the first published version of `npm run try` started. It wrote no process id down,
// so the user has to end it. It is the only program that keeps the lock file open.
import { join } from 'node:path';
import { shellWord } from '../try-loop/shell-word.ts';

// The command that ends it, for the user to paste.
export function endOlderLoop(stateFolder: string): string {
  return `kill $(lsof -t ${shellWord(join(stateFolder, 'lock'))})`;
}
