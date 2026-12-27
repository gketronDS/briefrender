// What the person who makes the video should look at before a client sees a drafted brief. The
// signs are words in titles and labels, so some are missed and some are false: nothing is left
// out of the brief because of them.
import type { PullRequestEvidence } from '../../../../packages/contracts/src/repository-evidence.ts';

// 'Revert "Add the export"', 'revert(cli): add a command', 'chore: revert the export'
const REVERT = /^(?:\w+(?:\([^)]*\))?!?:\s*)*revert(?:s|ed)?\b/i;

const SECURITY_WORDS = /\b(?:security|vulnerabilit(?:y|ies)|vulnerable|exploits?|CVE-\d+|GHSA-\w+|XSS|CSRF|SSRF|RCE|injection)\b/i;

// One sentence for each thing to look at; none when there is nothing.
export function draftWarnings(pullRequests: readonly PullRequestEvidence[]): string[] {
  const reverts = pullRequests.filter(({ state, title }) => state === 'merged' && REVERT.test(title));
  const security = pullRequests.filter(({ title, labels }) => [title, ...labels].some((text) => SECURITY_WORDS.test(text)));
  const warnings: string[] = [];
  if (reverts.length > 0) {
    warnings.push(`Look at ${named(reverts)}: the title says that an earlier change was taken back. The brief may still list that change.`);
  }
  if (security.length > 0) {
    warnings.push(`Look at ${named(security)}: a title or label mentions security. Decide whether a client may see it.`);
  }
  return warnings;
}

function named(pullRequests: readonly PullRequestEvidence[]): string {
  const noun = pullRequests.length === 1 ? 'pull request' : 'pull requests';
  // Every number, however many: each is there to be looked at.
  return `${noun} ${pullRequests.map(({ number }) => number).join(', ')}`;
}
