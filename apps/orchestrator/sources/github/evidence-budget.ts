// Bounds the whole document. Every reply can be within its own limits and still add up to more
// than fits in memory or in one JSON text, so the total is counted as pull requests come in
// and the collection stops as soon as it is passed. That early count is of characters without
// indentation, which is never more than the bytes of the file, so the file itself is measured
// again before it is written.
import { MAX_TOTAL_CHECKS } from '../../../../packages/contracts/src/repository-evidence.ts';
import type { Checks } from '../../../../packages/contracts/src/repository-evidence.ts';
import { evidenceTooLarge } from './github-errors.ts';

// Of the whole file as it is written, in UTF-8: `collect` writes no larger one and `facts`
// reads no larger one.
export const MAX_EVIDENCE_BYTES = 20_000_000;

export interface EvidenceBudget {
  // Throws when this pull request takes the document past a limit.
  spend(pullRequest: { checks: Checks }): void;
}

export function createEvidenceBudget(): EvidenceBudget {
  let checkCount = 0;
  let characterCount = 0;
  return {
    spend(pullRequest) {
      const { merge_commit: atMerge, head_commit: atHead } = pullRequest.checks;
      checkCount += (atMerge?.runs.length ?? 0) + atHead.runs.length;
      // Measured as JSON, because a control character takes six characters there.
      characterCount += JSON.stringify(pullRequest).length;
      if (checkCount > MAX_TOTAL_CHECKS || characterCount > MAX_EVIDENCE_BYTES) {
        throw evidenceTooLarge(MAX_TOTAL_CHECKS, MAX_EVIDENCE_BYTES);
      }
    },
  };
}

// Throws when the exact text of the file is over the limit.
export function checkEvidenceSize(text: string): void {
  if (Buffer.byteLength(text, 'utf8') > MAX_EVIDENCE_BYTES) {
    throw evidenceTooLarge(MAX_TOTAL_CHECKS, MAX_EVIDENCE_BYTES);
  }
}
