// Why an operation on a saved project was not carried out: a code for programs and one plain
// sentence for people. A refusal means that nothing was saved.

export type ProjectRefusalCode =
  | 'project_not_found'
  | 'project_busy'
  | 'version_not_found'
  | 'stale_version'
  | 'mutation_reused'
  | 'invalid_mutation_id'
  | 'nothing_changed'
  | 'invalid_name'
  | 'invalid_document'
  | 'plan_for_other_deck'
  | 'edit_refused'
  | 'unsafe_file_path'
  | 'file_missing'
  | 'file_changed'
  | 'original_mismatch'
  | 'original_not_found'
  | 'too_large'
  | 'too_many_files';

const MAX_SHOWN_CHARACTERS = 200;
const MAX_SHOWN_PATHS = 5;

export interface ProjectRefusal {
  code: ProjectRefusalCode;
  message: string;
  // With 'stale_version', the same facts for programs: a browser fetches the newest version and
  // shows what changed. Every place is listed here; the sentence names only the first few.
  newest?: { number: number; id: string };
  changedPaths?: string[];
  // With 'edit_refused': one sentence for each problem, when the rules of editing found any.
  reasons?: string[];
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

export function invalidMutationId(): ProjectRefusal {
  return { code: 'invalid_mutation_id', message: 'A request id must have 1 to 200 characters and no NUL character, so nothing was saved.' };
}

export function staleVersion(newest: { number: number; id: string }, changedPaths: string[], startedFrom: number): ProjectRefusal {
  const shownPaths = changedPaths.slice(0, MAX_SHOWN_PATHS).map(printable).join(', ');
  const hiddenCount = changedPaths.length - MAX_SHOWN_PATHS;
  const shownChanges = hiddenCount > 0 ? `${shownPaths} and ${hiddenCount} more` : shownPaths;
  const message = `Not saved: the project is now at version ${newest.number} (changed: ${shownChanges}), and your copy started from version ${startedFrom}.`;
  return { code: 'stale_version', message, newest, changedPaths };
}

export function editRefused(reasons: string[]): ProjectRefusal {
  const hiddenCount = reasons.length - 1;
  const more = hiddenCount > 0 ? ` There ${hiddenCount === 1 ? 'is 1 more problem' : `are ${hiddenCount} more problems`}.` : '';
  return { code: 'edit_refused', message: `The edit was refused: ${reasons[0] ?? 'no reason was given.'}${more}`, reasons };
}

// What JSON.stringify leaves as it is but nobody can see, or what reorders the text around it:
// control and format characters, line separators, and four fillers that count as letters.
const INVISIBLE_CHARACTER = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\u115f\u1160\u3164\uffa0]/gu;

// Text that came from a file, shown on one line and in quotes. JSON.stringify writes quotes, line
// breaks, the older control characters and halves of a character pair as escapes. Long text is
// cut, so a sentence stays a sentence.
export function printable(text: string): string {
  const shown = text.length > MAX_SHOWN_CHARACTERS ? `${text.slice(0, MAX_SHOWN_CHARACTERS)}…` : text;
  return JSON.stringify(shown).replace(INVISIBLE_CHARACTER, (character) => `\\u{${character.codePointAt(0)?.toString(16)}}`);
}
