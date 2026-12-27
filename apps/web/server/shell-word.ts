// A path as one word of a command that a person copies into a terminal. In single quotes a shell
// reads everything as it stands, except a single quote itself.
export function shellWord(path: string): string {
  const isPlain = /^[A-Za-z0-9_./-]+$/.test(path);
  return isPlain ? path : `'${path.replaceAll("'", "'\\''")}'`;
}
