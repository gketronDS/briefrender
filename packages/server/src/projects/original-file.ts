// The PowerPoint file a deck was read from, and the check that it really is that file.
import { LONG_TEXT, quoted } from '../../../contracts/src/printable-text.ts';
import { pptxSourceSha256 } from './deck-files.ts';
import type { LocalFile } from './deck-files.ts';
import { CANNOT_BE_STORED, CAN_BE_SEEN } from './names.ts';
import { MAX_FILE_BYTES } from './prepare-version.ts';
import type { ProjectRefusal, ProjectRefusalCode } from './refusals.ts';

export type OriginalFile = LocalFile & {
  // The name the person knows it by, given back when they download it.
  fileName: string;
};

export type OriginalCheck = { status: 'accepted'; file: OriginalFile } | { status: 'refused'; refusal: ProjectRefusal };

export const ORIGINAL_MEDIA_TYPE = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
const LONGEST_FILE_NAME = 255;
// A saved file name never changes and goes into the header of a download. There a line break could
// begin another header, and a mark that turns the direction of text could hide the real ending.
// Two format characters are fine: the joiners, which Persian words and many emoji are written with.
const CONTROL_OR_FORMAT = /(?![\u200c\u200d])[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;

// `deckText` is the saved text of a deck that was checked before. The deck names the hash of the
// file it was read from, and that decides: a name or an ending proves nothing.
export function checkOriginal(deckText: string, file: OriginalFile): OriginalCheck {
  const shownName = quoted(file.fileName, LONG_TEXT);
  if (!isUsableFileName(file.fileName)) {
    return refused('invalid_name', `The file name ${shownName} cannot be saved: it must be a plain name of 1 to ${LONGEST_FILE_NAME} characters, none of them invisible.`);
  }
  // An earlier contract may have accepted a deck without a source, so that is no error here.
  const deck = JSON.parse(deckText) as { source?: Record<string, unknown> | null };
  const source = deck.source ?? {};
  if (source.format !== 'pptx') {
    return refused('original_mismatch', 'This deck was not read from a PowerPoint file, so no original can be saved with it.');
  }
  if (pptxSourceSha256(source) !== file.sha256) {
    return refused('original_mismatch', `The file ${shownName} is not the PowerPoint file this deck was read from, so it was not saved.`);
  }
  if (file.sizeBytes > MAX_FILE_BYTES) {
    return refused('too_large', `The file ${shownName} is larger than 2 GB, so it cannot be saved.`);
  }
  // From its first bytes a .pptx looks like any zip file. The hash says which file it is.
  return { status: 'accepted', file: { ...file, mediaType: ORIGINAL_MEDIA_TYPE } };
}

// Also asked before a kept file is written under its name: a database can be changed by other hands.
export function isUsableFileName(name: string): boolean {
  const isPath = name.includes('/') || name.includes('\\') || name === '.' || name === '..';
  const hasBadCharacter = CANNOT_BE_STORED.test(name) || CONTROL_OR_FORMAT.test(name);
  return CAN_BE_SEEN.test(name) && [...name].length <= LONGEST_FILE_NAME && !isPath && !hasBadCharacter;
}

function refused(code: ProjectRefusalCode, message: string): OriginalCheck {
  return { status: 'refused', refusal: { code, message } };
}
