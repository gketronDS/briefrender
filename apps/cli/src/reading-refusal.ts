// Turns the refusals of the readers into sentences for the person who gave the link or the file.
// The readers' own messages are for the people who maintain them: they name parts of the file,
// or advise options that somebody who pastes a link does not have.
import { MAX_INTAKE_TEXT_BYTES } from '../../../packages/contracts/src/intake-files.ts';
import { printableSentence } from '../../../packages/contracts/src/printable-text.ts';
import type { DocumentFormat } from '../../media-executor/src/document/read-document.ts';
import { DeckReadError } from '../../media-executor/src/errors.ts';
import type { ReadFailureCode } from '../../media-executor/src/isolation/read-untrusted-file.ts';
import type { DeckFormat } from '../../media-executor/src/sniff.ts';
import type { GitHubError } from '../../orchestrator/sources/github/github-errors.ts';
import { IntakeError } from '../../orchestrator/sources/intake/intake-error.ts';

// Anything but a reader's refusal is a fault of ours and is given back as it is.
export function asIntakeError(error: unknown, format: DocumentFormat | DeckFormat): unknown {
  if (!(error instanceof DeckReadError)) {
    return error;
  }
  if (error.code === 'nothing_to_show') {
    return new IntakeError('nothing_to_read', nothingToShow(error, format));
  }
  return new IntakeError('unreadable_file', whyUnreadable(error, format));
}

function nothingToShow(error: DeckReadError, format: DocumentFormat | DeckFormat): string {
  if (format === 'html') {
    return 'No text was found on that page. Some pages show their text only after running a program, which is not done here. Save the page as a PDF and drop it here.';
  }
  return format === 'ipynb' ? ownSentence(error) : 'No text was found in that file.';
}

function whyUnreadable(error: DeckReadError, format: DocumentFormat | DeckFormat): string {
  switch (format) {
    case 'docx':
      return error.code === 'too_large'
        ? 'That Word file holds more text than can be read. Split it and use the part that matters.'
        : 'That Word file is damaged. Open it in Word, save a copy, and use the copy.';
    case 'pptx':
      return error.code === 'too_large'
        ? 'That deck is too large to read. Save a copy with only the slides that matter.'
        : 'That deck is damaged or holds something that cannot be read. Open it in PowerPoint, save a copy, and use the copy.';
    case 'pdf':
      return whyPdfUnreadable(error);
    // These readers write their sentences for the person who made the file.
    case 'ipynb':
      return ownSentence(error);
    default:
      return `That file holds more than ${MAX_INTAKE_TEXT_BYTES / 1_000_000} MB of text, which is the most that can be read.`;
  }
}

function whyPdfUnreadable(error: DeckReadError): string {
  switch (error.code) {
    case 'locked_pdf':
      return 'That PDF is protected, so its text cannot be read. Save a copy without a password or limits, and use the copy.';
    case 'too_large':
      return 'That PDF is too large to read. Save a copy with only the pages that matter.';
    case 'program_missing':
      return 'PDFs cannot be read here yet, because the program that opens them (poppler) is not installed.';
    case 'program_failed':
      return 'Reading that PDF was stopped before it was done. Try again, or save a simpler copy of it.';
    default:
      return 'That PDF is damaged. Open it, save or print it as a new PDF, and use that.';
  }
}

function ownSentence(error: DeckReadError): string {
  return `That file cannot be read: ${printableSentence(error.message)}.`;
}

// The container did not give an answer that can be used. Why is for whoever runs the program.
export function isolatedReadError(code: ReadFailureCode): IntakeError {
  switch (code) {
    case 'file_too_large':
    case 'answer_too_large':
      return new IntakeError('too_large', 'That file is too large to read. Save a copy with only the parts that matter.');
    case 'timed_out':
      return new IntakeError('took_too_long', 'Reading that file took too long, so it was stopped. Save a simpler copy of it, and use the copy.');
    case 'interrupted':
      return new IntakeError('stopped', 'Reading the file was stopped.');
    case 'answer_invalid':
      return new IntakeError('unreadable_file', 'That file could not be read safely. Save it as a PDF and use that.');
    case 'docker_missing':
    case 'container_failed':
      return new IntakeError('container_unusable', 'Files are opened only in a sealed container here, and it did not work this time. Nothing was opened. If it happens again, tell the person who runs Briefrender.');
  }
}

export function githubSentence(error: GitHubError): string {
  switch (error.code) {
    case 'repository_not_found':
    case 'access_refused':
      return 'GitHub does not show that to everyone, or it does not exist. Check that the link opens in a browser window where you are not signed in.';
    case 'allowance_used_up':
    case 'allowance_too_small':
      return 'GitHub takes only so many requests an hour from us, and they are used up. Try again in an hour. Until then, use the link of one file, such as the README: that does not count.';
    case 'ref_not_found':
      return 'That repository has no branch, tag or commit with the name in the link. If the name of a branch holds a "/", use the link of the repository itself.';
    case 'folder_not_found':
      return 'That repository has no such folder, or the folder holds no files.';
    case 'repository_empty':
      return 'That repository is empty.';
    case 'nothing_explains':
      return 'Nothing in that repository says what it is: it has no README, no description and no comments that explain it. Use the link of a file or page that does.';
    case 'repository_moved':
      return 'That repository was renamed or moved. Open the link in a browser and copy the new address.';
    case 'commit_not_found':
    case 'not_processed':
      return 'GitHub has nothing at that link. Check that it opens in a browser.';
    case 'reply_too_large':
    case 'evidence_too_large':
      return 'What is at that link is too large to read. Use the link of one file instead.';
    case 'github_unavailable':
    case 'request_timed_out':
    case 'network_error':
    case 'took_too_long':
    case 'blocked_for_now':
      return 'GitHub did not answer just now. Try again in a few minutes.';
    default:
      return 'GitHub gave an answer that cannot be used. Try again, or download the file and drop it here.';
  }
}
