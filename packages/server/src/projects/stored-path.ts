// The limits of a path that is saved with a project, whichever document names it.

// The path is part of a primary key, and PostgreSQL's index takes at most about 2,700 bytes. A
// character has up to four.
export const LONGEST_PATH = 500;
const PATH_IS_TOO_LONG = new RegExp(`^.{${LONGEST_PATH + 1}}`, 'su');

export function isPathTooLong(path: string): boolean {
  return PATH_IS_TOO_LONG.test(path);
}

// Mac and Linux disks take a name of 255 bytes. A longer one could be saved but never copied out.
export const LONGEST_NAME_BYTES = 255;

export function hasTooLongName(path: string): boolean {
  return path.split('/').some((name) => Buffer.byteLength(name) > LONGEST_NAME_BYTES);
}

// Two paths that give the same text here can be one file: a Mac ignores capitals, the two ways to
// write an é, and characters that draw nothing. Only for comparing, never for storing.
export function comparablePath(path: string): string {
  const visible = path.replace(/\p{Default_Ignorable_Code_Point}/gu, '');
  // To capitals first: that turns the long s into an ordinary one.
  return visible.toUpperCase().toLowerCase().normalize('NFC');
}
