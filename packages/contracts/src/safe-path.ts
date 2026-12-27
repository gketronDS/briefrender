// The one rule for a file path that comes from a document: it must stay inside the job folder.

// True only for a relative POSIX path: not empty, no leading '/', no '\', no NUL, no ':'
// (a Windows drive), and no segment that is '', '.' or '..'. Deliberately strict: step 1
// writes `assets/<sha256>.png`, and anything else is refused rather than interpreted.
export function isSafeRelativePath(path: string): boolean {
  if (path === '' || path.startsWith('/') || path.includes('\\') || path.includes('\0') || path.includes(':')) {
    return false;
  }
  const segments = path.split('/');
  return segments.every((segment) => segment !== '' && segment !== '.' && segment !== '..');
}
