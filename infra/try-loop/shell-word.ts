import { printableLine } from '../../packages/contracts/src/printable-text.ts';

// The path as it can be pasted into a command, also when it has spaces in it.
export function shellWord(path: string): string {
  const shown = printableLine(path, { maxLength: 300 });
  return /^[\w./-]+$/.test(shown) ? shown : `'${shown.replaceAll("'", "'\\''")}'`;
}
