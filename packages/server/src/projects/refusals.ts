// Why an operation on a saved project was not carried out: a code for programs and one plain
// sentence for people. A refusal means that this attempt saved nothing.
import { LONG_TEXT, quoted } from '../../../contracts/src/printable-text.ts';

export type ProjectRefusalCode =
  | 'project_not_found'
  | 'project_busy'
  | 'version_not_found'
  | 'stale_version'
  | 'stale_voice'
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

const MAX_SHOWN_PATHS = 5;

export interface ProjectRefusal {
  code: ProjectRefusalCode;
  message: string;
  // With 'stale_version', the same facts for programs: a browser fetches the newest version and
  // shows what changed. Every place is listed here; the sentence names only the first few.
  newest?: { number: number; id: string };
  changedPaths?: string[];
  // With 'stale_voice': the project's newest voice track, or null when it has none.
  newestVoice?: { number: number; id: string } | null;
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
  return { code: 'invalid_mutation_id', message: 'A request id must have 1 to 200 characters and none that cannot be stored, so nothing was saved.' };
}

export function staleVersion(newest: { number: number; id: string }, changedPaths: string[], startedFrom: number): ProjectRefusal {
  const shownPaths = changedPaths.slice(0, MAX_SHOWN_PATHS).map((path) => quoted(path, LONG_TEXT)).join(', ');
  const hiddenCount = changedPaths.length - MAX_SHOWN_PATHS;
  const shownChanges = hiddenCount > 0 ? `${shownPaths} and ${hiddenCount} more` : shownPaths;
  const message = `Not saved: the project is now at version ${newest.number} (changed: ${shownChanges}), and your copy started from version ${startedFrom}.`;
  return { code: 'stale_version', message, newest, changedPaths };
}

// `startedFromKnown` is false when the caller's folder holds a track that is not in the project:
// after a backup is restored, a folder can be ahead of its project.
export function staleVoice(newestVoice: { number: number; id: string } | null, startedFromKnown: boolean): ProjectRefusal {
  const reason = startedFromKnown
    ? 'the project has a newer voice track than your folder'
    : 'your folder started from a voice track that this project does not have';
  return { code: 'stale_voice', message: `The voice was not saved: ${reason}.`, newestVoice };
}

export function editRefused(reasons: string[]): ProjectRefusal {
  const hiddenCount = reasons.length - 1;
  const more = hiddenCount > 0 ? ` There ${hiddenCount === 1 ? 'is 1 more problem' : `are ${hiddenCount} more problems`}.` : '';
  return { code: 'edit_refused', message: `The edit was refused: ${reasons[0] ?? 'no reason was given.'}${more}`, reasons };
}
