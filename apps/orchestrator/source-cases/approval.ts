// Whether the owner has approved a case, and whether it is still the case they approved.
//
// The approval holds a fingerprint of everything else in the case. If one word changes later, the
// fingerprint no longer fits and the case is a draft again until the owner looks at it. This
// catches a mistake or a quiet change; it is not a signature. The owner's own merge is.
import { canonicalJson, sha256Hex } from '../gateway/model-gateway.ts';
import type { SourceCase } from './case-schema.ts';

export type ApprovalState = 'draft' | 'approved' | 'changed_since_approval';

export function contentSha256(sourceCase: SourceCase): string {
  const { approval: _approval, ...content } = sourceCase;
  return sha256Hex(canonicalJson(content));
}

export function approvalState(sourceCase: SourceCase): ApprovalState {
  if (sourceCase.approval === null) {
    return 'draft';
  }
  return sourceCase.approval.content_sha256 === contentSha256(sourceCase) ? 'approved' : 'changed_since_approval';
}

export function openDecisions(sourceCase: SourceCase): string[] {
  return sourceCase.decisions.filter((decision) => decision.answer === null).map((decision) => decision.id);
}
