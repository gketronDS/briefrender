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

export function fileNotSupported(filename: string): IntakeError {
  const ending = /\.[a-z0-9]+$/.exec(filename.toLowerCase())?.[0] ?? '';
  const advice = ADVICE.find(([endings]) => endings.includes(ending))?.[1];
  return new IntakeError('file_not_supported', advice ?? `That kind of file cannot be read. You can use ${namesOfKinds()}.`);
}

function namesOfKinds(): string {
  const names = INTAKE_FILE_KINDS.map((kind) => kind.name);
  return `${names.slice(0, -1).join(', ')} or ${names.at(-1)} files`;
}
