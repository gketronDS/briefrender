// The codes that a person copies to approve a price. A code fits one price at one moment: the
// command that shows a price prints it, and the command that spends the money asks for it.
import { sha256Hex } from '../../../packages/server/src/projects/document-text.ts';
import type { JobView } from '../../../packages/server/src/jobs/job-types.ts';

const CODE_LENGTH = 12;

// For a new plan. The newest job is part of it, so the same line from the terminal's history
// cannot start and pay for a second plan after the first one.
export function planCode(price: { versionId: string; previewDigest: string; latestJobId: string | null }): string {
  return codeOf(['plan', price.versionId, price.previewDigest, price.latestJobId]);
}

// For sending requests again whose answers are missing.
export function resendCode({ id, resend }: JobView): string {
  return codeOf(['resend', id, resend.attempt, resend.requests, resend.atMostUsd]);
}

function codeOf(parts: readonly (string | number | null)[]): string {
  return sha256Hex(JSON.stringify(parts)).slice(0, CODE_LENGTH);
}
