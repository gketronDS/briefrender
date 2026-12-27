// Compares two versions of the record of released prompts (released-prompts.ts) as text, so
// that a line which was released cannot be changed together with the prompt it describes.
// The file is never run or imported here: only its text counts, so nothing written in it can
// hide a change. It imports nothing, because the workflow runs main's copy of this folder.

export const RECORD_PATH = 'apps/orchestrator/director/released-prompts.ts';

const END_OF_LIST = '];';
// The id and the version may have letters, digits and _ . - in them.
const RECORD_LINE = /^ {2}\{ id: '([\w.-]+)', version: '([\w.-]+)', sha256: '[0-9a-f]{64}' \},$/;

// 'plan.outline version 1.0.0', or null when the line is not a record line.
function promptVersionOf(line: string | undefined): string | null {
  const match = RECORD_LINE.exec(line ?? '');
  return match === null ? null : `${match[1]} version ${match[2]}`;
}

function changedLineProblem(lineNumber: number, oldLine: string, newLine: string | undefined): string {
  const now = newLine === undefined ? 'It is gone.' : `Now:    ${newLine.trim()}`;
  return (
    `Line ${lineNumber} of ${RECORD_PATH} changed.\nBefore: ${oldLine.trim()}\n${now}\n` +
    'Put it back. A prompt with new words gets a new version, and that version a new line at the end of the list.'
  );
}

// Null when the new record is the old one, with or without new lines at the end of its list.
// Otherwise a sentence that says what to do.
export function recordProblem(oldRecord: string, newRecord: string): string | null {
  // Git on Windows may write '\r\n' at the end of a line; that is not a change.
  const oldLines = oldRecord.split(/\r?\n/);
  const newLines = newRecord.split(/\r?\n/);
  const endOfOldList = oldLines.lastIndexOf(END_OF_LIST);
  if (endOfOldList === -1) {
    return `The earlier ${RECORD_PATH} has no line "${END_OF_LIST}", so this check cannot read it.`;
  }

  // Everything up to the end of the old list, comments included, stays as it was.
  for (const [index, oldLine] of oldLines.slice(0, endOfOldList).entries()) {
    if (newLines[index] !== oldLine) {
      return changedLineProblem(index + 1, oldLine, newLines[index]);
    }
  }

  // Then come only new record lines, each for a version that is not in the list yet.
  const recordedVersions = new Set(oldLines.map(promptVersionOf));
  let position = endOfOldList;
  let addedVersion = promptVersionOf(newLines[position]);
  while (addedVersion !== null) {
    if (recordedVersions.has(addedVersion)) {
      return `Line ${position + 1} of ${RECORD_PATH} records prompt ${addedVersion} again. Give the new words a new version.`;
    }
    recordedVersions.add(addedVersion);
    position += 1;
    addedVersion = promptVersionOf(newLines[position]);
  }

  // And then the same ending.
  const oldEnding = oldLines.slice(endOfOldList).join('\n');
  const newEnding = newLines.slice(position).join('\n');
  if (newEnding !== oldEnding) {
    return (
      `Line ${position + 1} of ${RECORD_PATH} is not a record line and was not there before: ${(newLines[position] ?? '').trim()}\n` +
      "Only lines like the ones above it may be added, at the end of the list: { id: '...', version: '...', sha256: '<64 digits 0-9 a-f>' },"
    );
  }
  return null;
}
