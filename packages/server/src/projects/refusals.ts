// Why an operation on a saved project was not carried out: a code for programs and one plain
// sentence for people. A refusal means that nothing was saved.

export type ProjectRefusalCode =
  | 'project_not_found'
  | 'project_busy'
  | 'version_not_found'
  | 'stale_version'
  | 'mutation_reused'
  | 'nothing_changed'
  | 'invalid_document'
  | 'plan_for_other_deck'
  | 'edit_refused'
  | 'unsafe_file_path'
  | 'file_missing'
  | 'file_changed'
  | 'too_large'
  | 'too_many_files';

const MAX_SHOWN_CHARACTERS = 200;

export interface ProjectRefusal {
  code: ProjectRefusalCode;
  message: string;
}

// One sentence for an unknown id, a malformed id and another workspace's project, so the answer
// never tells a stranger that a project exists.
export function projectNotFound(): ProjectRefusal {
  return { code: 'project_not_found', message: 'There is no saved project with this id.' };
}

export function projectBusy(): ProjectRefusal {
  return { code: 'project_busy', message: 'Not saved: another save is still running. Try again.' };
}

export function mutationReused(): ProjectRefusal {
  return { code: 'mutation_reused', message: 'This request id was already used for a different change, so nothing was saved.' };
}

// Text that came from a file, shown on one line: JSON.stringify adds quotes and writes a line
// break or a control character as an escape. Long text is cut, so a sentence stays a sentence.
export function printable(text: string): string {
  const shown = text.length > MAX_SHOWN_CHARACTERS ? `${text.slice(0, MAX_SHOWN_CHARACTERS)}…` : text;
  return JSON.stringify(shown);
}
