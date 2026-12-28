// The kinds of file that a new video can start from, for the pages and commands that offer them.
// It imports nothing, so a page can load it as it is. A file's content decides what it is; the
// endings only help a person to choose.
export interface IntakeFileKind {
  // Finishes the sentence 'You can use ...'.
  name: string;
  // In lower case, with the dot.
  extensions: readonly string[];
  maxBytes: number;
}

export const MAX_INTAKE_BYTES = 50_000_000;
// Text is a lot smaller than pictures; a file beyond this is a list of data and no document.
export const MAX_INTAKE_TEXT_BYTES = 10_000_000;

export const INTAKE_FILE_KINDS: readonly IntakeFileKind[] = [
  { name: 'PowerPoint', extensions: ['.pptx'], maxBytes: MAX_INTAKE_BYTES },
  { name: 'PDF', extensions: ['.pdf'], maxBytes: MAX_INTAKE_BYTES },
  { name: 'Word', extensions: ['.docx'], maxBytes: MAX_INTAKE_BYTES },
  { name: 'Jupyter notebook', extensions: ['.ipynb'], maxBytes: MAX_INTAKE_BYTES },
  { name: 'Markdown', extensions: ['.md', '.markdown'], maxBytes: MAX_INTAKE_TEXT_BYTES },
  { name: 'plain text', extensions: ['.txt'], maxBytes: MAX_INTAKE_TEXT_BYTES },
  { name: 'saved web page', extensions: ['.html', '.htm'], maxBytes: MAX_INTAKE_TEXT_BYTES },
];
