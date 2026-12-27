// Whether the prompts and replies of a case may be recorded in a trace. A plan run asks its
// person for that with a setting. An evaluation needs no setting, because its cases are made up,
// so here the proof is the case itself.
//
// It is an object and not a flag, so that customer text cannot be let through by a wrong `true`:
// the only way to get one is to hand over a case that the loader read from the repository's own
// datasets and whose provenance allows it. The provenance alone is not enough: a person who
// copies a case and pastes a real brief into it also copies the words "made up".
import type { EvaluationCase } from './case-schema.ts';
import { isRepositoryCase } from './load-dataset.ts';

// An anonymised case is not in the list: it began as somebody's real words.
const RECORDABLE_KINDS: readonly EvaluationCase['provenance']['kind'][] = ['made_up', 'public'];

export class TextPermission {
  // A private field also makes the type its own: no object literal can pass for it.
  readonly #caseId: string;

  constructor(evaluationCase: EvaluationCase) {
    if (!textMayBeRecorded(evaluationCase)) {
      throw new Error('The text of this case may not be recorded.');
    }
    this.#caseId = evaluationCase.id;
  }

  // Asked again where the text would leave, about whatever arrived there.
  static covers(value: unknown, caseId: string): boolean {
    return typeof value === 'object' && value !== null && #caseId in value && value.#caseId === caseId;
  }
}

function textMayBeRecorded(evaluationCase: EvaluationCase): boolean {
  return isRepositoryCase(evaluationCase) && RECORDABLE_KINDS.includes(evaluationCase.provenance.kind);
}

export function permissionToRecordText(evaluationCase: EvaluationCase): TextPermission | null {
  return textMayBeRecorded(evaluationCase) ? new TextPermission(evaluationCase) : null;
}
