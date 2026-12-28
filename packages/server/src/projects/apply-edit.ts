// Applies one edit to a saved plan, and saves the result as the next version.
import { parseDeck } from '../../../contracts/src/deck.ts';
import type { Deck } from '../../../contracts/src/deck.ts';
import { parseVideoPlan } from '../../../contracts/src/video-plan.ts';
import type { VideoPlan } from '../../../contracts/src/video-plan.ts';
import { readBeforeSaving } from '../db/read-before-saving.ts';
import { mutationIdFor, requestSha256 } from '../db/run-mutation.ts';
import type { MutationOutcome, RequestIdentity } from '../db/run-mutation.ts';
import type { Principal } from '../ports.ts';
import { commitNextVersion } from './commit-next-version.ts';
import { pptxSourceSha256 } from './deck-files.ts';
import { sha256Hex } from './document-text.ts';
import { readExpectedVersion } from './expected-version.ts';
import { prepareEditRequest, prepareNextPlan } from './prepare-version.ts';
import type { ProjectServices } from './project-services.ts';
import { editRefused } from './refusals.ts';
import type { ProjectRefusal } from './refusals.ts';
import { NextVersionRefSchema, normalizedId } from './version-ref.ts';
import type { NextVersionRef } from './version-ref.ts';

const OPERATION = 'applyEdit';

// The rules of editing. They are passed in, because they live in an app and not in a package.
// All of the edit is applied, or none of it.
export type EditPlan = (plan: VideoPlan, deck: Deck, edits: unknown, options: { reassemble: boolean }) =>
  Promise<{ status: 'edited'; plan: VideoPlan } | { status: 'refused'; issues: readonly { message: string }[] }>;

export interface EditToApply {
  projectId: string;
  // The id of the version the edit was made for.
  expectedVersionId: string;
  edits: unknown;
  reassemble: boolean;
  mutationId?: string;
}

export async function applyEdit(
  services: ProjectServices, principal: Principal, editPlan: EditPlan, input: EditToApply,
): Promise<MutationOutcome<NextVersionRef>> {
  const projectId = normalizedId(input.projectId);
  const expectedVersionId = normalizedId(input.expectedVersionId);
  const { edits, reassemble, mutationId } = input;
  const editRequest = prepareEditRequest(edits, reassemble);
  if (editRequest.status === 'refused') {
    return editRequest;
  }
  const requestHash = requestSha256(OPERATION, [projectId, expectedVersionId, sha256Hex(editRequest.text)]);
  const request: RequestIdentity<NextVersionRef> = {
    principal,
    mutationId: mutationId ?? mutationIdFor(OPERATION, requestHash),
    operation: OPERATION,
    requestSha256: requestHash,
    parseValue: (raw) => NextVersionRefSchema.parse(raw),
  };
  const before = await readBeforeSaving(services.database, request, (sql) => readExpectedVersion(sql, principal, projectId, expectedVersionId));
  if (before.status === 'settled') {
    return before.outcome;
  }
  // Worked out before the transaction. That is safe: a saved version never changes, and
  // commitNextVersion saves nothing when this one is no longer the newest.
  const expected = before.found;
  if (expected.planText === null) {
    return refused({ code: 'edit_refused', message: 'This version has no plan yet, so there is nothing to edit.' });
  }
  const deck = parseIfItFits(parseDeck, expected.deckText);
  if (deck === null) {
    return refused(savedInAnotherForm('deck'));
  }
  const plan = parseIfItFits(parseVideoPlan, expected.planText);
  if (plan === null) {
    return refused(savedInAnotherForm('plan'));
  }
  const result = await editPlan(plan, deck, edits, { reassemble });
  if (result.status === 'refused') {
    return refused(editRefused(result.issues.map((issue) => issue.message)));
  }
  const { deckText, deckSha256 } = expected;
  const next = prepareNextPlan({ deckText, deckSha256, deckId: deck.id, sourceSha256: pptxSourceSha256(deck.source) }, result.plan);
  if (next.status === 'refused') {
    return next;
  }
  return commitNextVersion(services, request, { projectId, expected, prepared: next.prepared, reason: 'edited', editRequest: editRequest.text });
}

// The saved text fitted the contract on the day it was saved. The contract may be stricter now.
function parseIfItFits<Document>(parse: (json: unknown) => Document, savedText: string): Document | null {
  try {
    return parse(JSON.parse(savedText));
  } catch {
    return null;
  }
}

function savedInAnotherForm(name: 'deck' | 'plan'): ProjectRefusal {
  return {
    code: 'edit_refused',
    message: `The saved ${name} does not have the form that this Briefrender expects, so it cannot be edited. Save a new ${name} to go on.`,
  };
}

function refused(refusal: ProjectRefusal): { status: 'refused'; refusal: ProjectRefusal } {
  return { status: 'refused', refusal };
}
