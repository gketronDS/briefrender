// The lines the `facts` command prints: one for each fact, and the result, which claims only
// what the comparison established.
import type { Fact, FactSource } from '../../../packages/contracts/src/brief.ts';
import type { ComparedFact, FactOutcome, FactsRecordCheck, OutcomeCounts } from '../../../packages/contracts/src/facts-record-check.ts';
import { LONG_TEXT, printableLine, printableSentence, quoted } from '../../../packages/contracts/src/printable-text.ts';
import type { RepositoryName } from '../../../packages/contracts/src/repository-evidence.ts';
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

// True when something was compared, nothing was found to differ, and every fact that cites a
// pull request agrees. Facts of other kinds may stay without a comparison.
export function isConfirmed(counts: OutcomeCounts): boolean {
  const { differs, not_in_record, pull_request_facts_not_compared, agrees, consistent } = counts;
  return differs + not_in_record + pull_request_facts_not_compared === 0 && agrees + consistent > 0;
}

export function resultLine({ facts, counts, evidence }: FactsRecordCheck): string {
  const sentences = [
    ...openingSentences(counts),
    ...consistentSentences(facts, counts),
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

function openingSentences(counts: OutcomeCounts): string[] {
  const { facts, agrees, consistent, differs } = counts;
  const problems = problemSentences(counts);
  const opening = problems.length > 0 ? ['not confirmed.', ...problems] : [];
  if (agrees + consistent + differs === 0) {
    return [...opening, 'Nothing was compared, so this is not a confirmation.'];
  }
  if (problems.length === 0) {
    return [`${agrees} of ${facts} ${plural(agrees, 'agrees', 'agree')} with the repository's record.`];
  }
  return agrees > 0 ? [...opening, `${agrees} ${plural(agrees, 'agrees', 'agree')} with it.`] : opening;
}

// Why the facts are not confirmed. The first sentence gives the total and names the record; the
// ones after it need not.
function problemSentences({ facts, differs, not_in_record, pull_request_facts_not_compared }: OutcomeCounts): string[] {
  const problems: [count: number, describe: (record: string) => string][] = [
    [differs, (record) => `${plural(differs, 'differs', 'differ')} from ${record}`],
    [not_in_record, (record) => `${plural(not_in_record, 'cites', 'cite')} a pull request that ${record} does not list`],
    [
      pull_request_facts_not_compared,
      (record) =>
        `${plural(pull_request_facts_not_compared, 'cites', 'cite')} a pull request that could not be compared with ${record}, because its commit id is too short`,
    ],
  ];
  const found = problems.filter(([count]) => count > 0);
  return found.map(([count, describe], index) => (index === 0 ? `${count} of ${facts} ${describe("the repository's record")}.` : `${count} ${describe('it')}.`));
}

// Says what "consistent" leaves open for the kinds of fact that are.
function consistentSentences(facts: readonly ComparedFact[], { consistent }: OutcomeCounts): string[] {
  if (consistent === 0) {
    return [];
  }
  const isKindConsistent = (kind: ComparedFact['source_kind']) => facts.some((fact) => fact.outcome === 'consistent' && fact.source_kind === kind);
  const openPoints: string[] = [];
  if (isKindConsistent('test_run')) openPoints.push('test totals');
  if (isKindConsistent('git_commit')) openPoints.push('what a commit holds');
  if (isKindConsistent('delivery_count')) openPoints.push('whether a count is complete');
  const verb = openPoints.length === 1 && openPoints[0] !== 'test totals' ? 'is' : 'are';
  const unknown = `${openPoints.join(' and ')} ${verb}`;
  return [`${consistent} ${plural(consistent, 'is', 'are')} consistent with it (${unknown} not in the record).`];
}

// In the order they are printed. Pull requests are not here: problemSentences names them.
const CITED_SOURCES: [ComparedFact['source_kind'], string][] = [
  ['document', 'a document'],
  ['file', 'a file'],
  ['statement', 'a person'],
  ['test_run', 'a test run'],
  ['git_commit', 'a commit'],
];

// '5 were not compared (4 cite a document, 1 a person).' The verb stands only once.
function notComparedSentences(facts: readonly ComparedFact[], { not_compared, pull_request_facts_not_compared }: OutcomeCounts): string[] {
  const total = not_compared - pull_request_facts_not_compared;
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

// These pull requests agree with the record, but a reader takes "merged" to mean "delivered and
// checked". From the most serious to the least; the guide lists them in the same order.
function deliverySentences(counts: OutcomeCounts, defaultBranch: string): string[] {
  const clauses: [count: number, one: string, many: string][] = [
    [
      counts.merged_not_known_in_default_branch,
      `merged pull request has a merge commit that is not in ${defaultBranch}, or not known to be`,
      `merged pull requests have merge commits that are not in ${defaultBranch}, or not known to be`,
    ],
    [counts.delivered_then_reverted, 'merged pull request was reverted later', 'merged pull requests were reverted later'],
    [counts.delivered_checks_failing, 'delivered pull request has checks that did not pass', 'delivered pull requests have checks that did not pass'],
    [counts.delivered_checks_pending, 'delivered pull request has checks without a final result', 'delivered pull requests have checks without a final result'],
    [counts.delivered_checks_unavailable, 'delivered pull request has checks that are not known', 'delivered pull requests have checks that are not known'],
    [counts.delivered_unchecked, 'delivered pull request has no checks, or none that gave a verdict', 'delivered pull requests have no checks, or none that gave a verdict'],
    [counts.delivered_checked_before_merge, 'delivered pull request was checked only before merging', 'delivered pull requests were checked only before merging'],
  ];
  return clauses.filter(([count]) => count > 0).map(([count, one, many]) => `${count} ${plural(count, one, many)}.`);
}

function titleSentences({ titles_that_differ: count }: OutcomeCounts): string[] {
  return count === 0 ? [] : [`${count} ${plural(count, 'fact gives', 'facts give')} a pull request another title than the record does.`];
}

function citedNumbers(source: FactSource): number[] {
  if (source.kind === 'delivery_count') {
    return source.pull_requests;
  }
  return source.kind === 'pull_request' ? [source.number] : [];
}

// The command that collects every pull request the facts lean on: the ones they cite by number,
// and the ones whose commits they cite, as far as the present record knows them. All of them,
// not only the ones that are missing, because `collect` replaces the record in the folder.
export function collectHint(facts: readonly Fact[], compared: readonly ComparedFact[], repository: RepositoryName, folder: string): string {
  const citedByNumber = facts.flatMap(({ source }) => citedNumbers(source));
  const citedByCommit = compared.flatMap((fact) => fact.related_pull_requests.map(({ number }) => number));
  const inOrder = [...new Set([...citedByNumber, ...citedByCommit])].sort((first, second) => first - second);
  const name = printableLine(`${repository.owner}/${repository.name}`, LONG_TEXT);
  return `To collect every pull request the facts lean on, run: npm run cli -- collect github ${name} --out ${shellWord(folder)} --pulls ${inOrder.join(',')}`;
}

// The user's own folder, quoted when a shell would read it as more than one plain word.
function shellWord(text: string): string {
  return /^[\w./-]+$/.test(text) ? text : `'${text.replaceAll("'", "'\\''")}'`;
}
