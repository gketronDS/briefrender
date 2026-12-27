// The line `inspect` and `edit` print for whoever writes the next ops file: the two values
// that say which plan the ops are for, spelled as they stand in that file.
export function nextEditLine(revision: number, fingerprint: string): string {
  return `For the next edit: "base_revision": ${revision}, "base_fingerprint": "${fingerprint}"`;
}
