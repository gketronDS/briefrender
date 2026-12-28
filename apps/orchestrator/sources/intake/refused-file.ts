// The sentence for a file of a kind that cannot be read: what to do instead, where there is a way.
import { INTAKE_FILE_KINDS } from '../../../../packages/contracts/src/intake-files.ts';
import { IntakeError } from './intake-error.ts';

const ADVICE: readonly [readonly string[], string][] = [
  [['.doc', '.odt', '.rtf', '.pages'], 'That kind of document cannot be read. Save it as a Word file (.docx) or a PDF and use that.'],
  [['.ppt', '.key', '.odp'], 'That kind of presentation cannot be read. Save it as a PowerPoint file (.pptx) or a PDF and use that.'],
  [['.xlsx', '.xls', '.csv', '.tsv', '.numbers', '.ods'], 'Spreadsheets cannot be read yet. Put the tables that matter into a document, or save the sheet as a PDF.'],
  [['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.heic'], 'A picture alone cannot be read. Use the document or page that it belongs to.'],
  [['.mp4', '.mov', '.webm', '.mp3', '.wav', '.m4a'], 'Video and sound cannot be read. Use a document or page about the subject.'],
  [['.zip', '.gz', '.tar', '.7z', '.rar'], 'An archive cannot be read as a whole. Unpack it and use one of the files in it.'],
];

// The files that Office protects with a password begin like its files from before 2007.
const OLD_OFFICE_START = [0xd0, 0xcf, 0x11, 0xe0];

// `bytes` are looked at when the name promises a kind that can be read.
export function fileNotSupported(filename: string, bytes: Uint8Array): IntakeError {
  const ending = /\.[a-z0-9]+$/.exec(filename.toLowerCase())?.[0] ?? '';
  const promised = INTAKE_FILE_KINDS.find((kind) => kind.extensions.includes(ending));
  if (promised !== undefined) {
    const isProtected = OLD_OFFICE_START.every((byte, index) => bytes[index] === byte);
    return isProtected
      ? new IntakeError('unreadable_file', 'That file is protected with a password, or was saved by a very old program. Open it, save a copy without a password, and use the copy.')
      : new IntakeError('unreadable_file', `That file is damaged, or is no ${promised.name} file although its name says so. Open it, save a copy, and use the copy.`);
  }
  const advice = ADVICE.find(([endings]) => endings.includes(ending))?.[1];
  return new IntakeError('file_not_supported', advice ?? `That kind of file cannot be read. You can use ${namesOfKinds()}.`);
}

function namesOfKinds(): string {
  const names = INTAKE_FILE_KINDS.map((kind) => kind.name);
  return `${names.slice(0, -1).join(', ')} or ${names.at(-1)} files`;
}
