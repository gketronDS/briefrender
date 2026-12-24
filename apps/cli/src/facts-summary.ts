// The lines the `facts` command prints: one for each fact, and the result, which claims only
// what the comparison established.
import type { ComparedFact, FactOutcome, FactsRecordCheck, OutcomeCounts } from '../../../packages/contracts/src/facts-record-check.ts';
import { LONG_TEXT, printableSentence, quoted } from '../../../packages/contracts/src/printable-text.ts';
import { describeCoverage, describeMoment } from '../../orchestrator/sources/github/describe-record.ts';

const OUTCOME_WORDS: Record<FactOutcome, string> = {
  agrees: 'agrees',
  differs: 'differs',
  not_in_record: 'not in the record',
  consistent: 'consistent',
  not_compared: 'not compared',
};

export function factLine({ fact_id, outcome, reason, pull_request }: ComparedFact): string {
  const parts = [`${fact_id}: ${OUTCOME_WORDS[outcome]}.`, printableSentence(reason)];
  if (pull_request === null) {
    return parts.join(' ');
  }
  const wasMerged = pull_request.assessment !== 'in_progress' && pull_request.assessment !== 'dropped';
  if (outcome === 'agrees' && wasMerged) {
    // "Merged" alone is easily read as "delivered", so the record's own sentence follows it. It
    // can hold a branch name as GitHub gave it.
    parts.push(printableSentence(pull_request.sentence));
  }
  const titles = pull_request.title_difference;
  if (titles !== null) {
    // A fact's title has at most 300 characters, so it is never cut here.
    parts.push(`The fact gives the title ${quoted(titles.fact, LONG_TEXT)}, and the record gives ${quoted(titles.record, LONG_TEXT)}.`);
  }
  return parts.join(' ');
}

// True when something was compared and nothing was found to differ.
export function isConfirmed(counts: OutcomeCounts): boolean {
  return counts.differs === 0 && counts.agrees + counts.consistent > 0;
}

export function resultLine({ facts, counts, evidence }: FactsRecordCheck): string {
  const sentences = [
    ...openingSentences(counts),
    ...consistentSentences(facts, counts),
    ...notInRecordSentences(counts),
    ...notComparedSentences(facts, counts),
    ...deliverySentences(counts, evidence.repository.default_branch),
    ...titleSentences(counts),
    `The record was collected on ${describeMoment(evidence.collected_at)} and covers ${describeCoverage(evidence.selection)}.`,
  ];
  if (!evidence.complete) {
    sentences.push('The record is not complete: the repository has more pull requests than it lists.');
  }
  return `Facts: ${sentences.join(' ')}`;
}

function plural(count: number, one: string, many: string): string {
  return count === 1 ? one : many;
}

function openingSentences({ facts, agrees, differs, consistent }: OutcomeCounts): string[] {
  if (differs > 0) {
    const agreeing = agrees > 0 ? [`${agrees} ${plural(agrees, 'agrees', 'agree')} with it.`] : [];
    return ['not confirmed.', `${differs} of ${facts} ${plural(differs, 'differs', 'differ')} from the repository's record.`, ...agreeing];
  }
  if (agrees + consistent === 0) {
    return ['Nothing was compared, so this is not a confirmation.'];
  }
  return [`${agrees} of ${facts} ${plural(agrees, 'agrees', 'agree')} with the repository's record.`];
}

// Says what "consistent" leaves open for the kinds of fact that are.
function consistentSentences(facts: readonly ComparedFact[], { consistent }: OutcomeCounts): string[] {
  if (consistent === 0) {
    return [];
  }
  const hasKind = (kind: ComparedFact['source_kind']) => facts.some((fact) => fact.outcome === 'consistent' && fact.source_kind === kind);
  const totals = 'test totals';
  const content = 'what a commit holds';
  let unknown = hasKind('test_run') ? `${totals} are` : `${content} is`;
  if (hasKind('test_run') && hasKind('git_commit')) {
    unknown = `${totals} and ${content} are`;
  }
  return [`${consistent} ${plural(consistent, 'is', 'are')} consistent with it (${unknown} not in the record).`];
}

function notInRecordSentences({ not_in_record: count, agrees, consistent, differs }: OutcomeCounts): string[] {
  // The opening sentence names the record, unless nothing was compared.
  const record = agrees + consistent + differs > 0 ? 'it' : "the repository's record";
  return count === 0 ? [] : [`${count} ${plural(count, 'is', 'are')} not in ${record}.`];
}

// In the order they are printed.
const CITED_SOURCES: [ComparedFact['source_kind'], string][] = [
  ['document', 'a document'],
  ['file', 'a file'],
  ['statement', 'a person'],
  ['test_run', 'a test run'],
  ['git_commit', 'a commit'],
  ['pull_request', 'a pull request'],
];

// '5 were not compared (4 cite a document, 1 a person).' The verb stands only once.
function notComparedSentences(facts: readonly ComparedFact[], { not_compared: total }: OutcomeCounts): string[] {
  if (total === 0) {
    return [];
  }
  const parts: string[] = [];
  for (const [kind, source] of CITED_SOURCES) {
    const count = facts.filter((fact) => fact.outcome === 'not_compared' && fact.source_kind === kind).length;
    if (count > 0) {
      const verb = parts.length === 0 ? `${plural(count, 'cites', 'cite')} ` : '';
      parts.push(`${count} ${verb}${source}`);
    }
  }
  return [`${total} ${plural(total, 'was', 'were')} not compared (${parts.join(', ')}).`];
}

// These pull requests agree with the record, but a reader takes "merged" to mean "delivered".
function deliverySentences(counts: OutcomeCounts, defaultBranch: string): string[] {
  const { merged_not_known_in_default_branch: elsewhere, delivered_without_passing_checks: unchecked } = counts;
  const sentences: string[] = [];
  if (elsewhere > 0) {
    const subject = plural(elsewhere, 'merged pull request has a merge commit that is', 'merged pull requests have merge commits that are');
    sentences.push(`${elsewhere} ${subject} not in ${defaultBranch}, or not known to be.`);
  }
  if (unchecked > 0) {
    const subject = plural(unchecked, 'delivered pull request has', 'delivered pull requests have');
    sentences.push(`${unchecked} ${subject} checks that did not pass or had no final result.`);
  }
  return sentences;
}

function titleSentences({ titles_that_differ: count }: OutcomeCounts): string[] {
  return count === 0 ? [] : [`${count} ${plural(count, 'fact gives', 'facts give')} a pull request another title than the record does.`];
}
