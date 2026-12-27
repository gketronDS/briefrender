// Compares the facts of a brief with the record collected from a repository. A pure function of
// the two: no file, no network, no model. It reads each fact's source, never the wording of its
// statement. The reasons speak of what the record says, not of now: both files are moments.
// docs/facts-against-the-record.md explains the outcomes.
import type { Fact, FactSource } from '../../../../packages/contracts/src/brief.ts';
import type { ComparedFact } from '../../../../packages/contracts/src/facts-record-check.ts';
import { quoted } from '../../../../packages/contracts/src/printable-text.ts';
import type { PullRequestEvidence, RepositoryEvidence } from '../../../../packages/contracts/src/repository-evidence.ts';
import { assessDelivery } from './assess-delivery.ts';
import type { DeliveryAssessment, DeliveryContext } from './assess-delivery.ts';
import { describeCoverage, listNumbers } from './describe-record.ts';
import { findCommit, isBeginningOf, listKnownCommits } from './known-commits.ts';
import type { KnownCommit } from './known-commits.ts';
import { summarizeChecks } from './summarize-checks.ts';

// What one fact's comparison found. Text from the brief inside `reason` is already escaped.
type Comparison = Pick<ComparedFact, 'outcome' | 'reason'> & Partial<Pick<ComparedFact, 'pull_request' | 'related_pull_requests'>>;

interface RepositoryRecord {
  evidence: RepositoryEvidence;
  knownCommits: KnownCommit[];
  // What assessDelivery needs to know.
  context: DeliveryContext;
}

type SourceOfKind<Kind extends FactSource['kind']> = Extract<FactSource, { kind: Kind }>;

export function compareFactsWithRecord(facts: readonly Fact[], evidence: RepositoryEvidence): ComparedFact[] {
  const context = { defaultBranch: evidence.repository.default_branch, collectedAt: evidence.collected_at };
  const record = { evidence, knownCommits: listKnownCommits(evidence), context };
  return facts.map((fact) => ({
    fact_id: fact.id,
    source_kind: fact.source.kind,
    pull_request: null,
    related_pull_requests: [],
    ...compareSource(fact, record),
  }));
}

function compareSource({ source, value }: Fact, record: RepositoryRecord): Comparison {
  switch (source.kind) {
    case 'pull_request':
      return comparePullRequest(source, record);
    case 'git_commit':
      return compareAtCommit(source.sha, record, (known) => compareCommit(source, known));
    case 'test_run':
      return compareAtCommit(source.commit, record, (known) => compareTestRun(source, known));
    case 'file':
      return notCompared(`The fact cites the file ${quoted(source.path)}; what a file holds is not in the record.`);
    case 'document':
      return notCompared(`The fact cites the document ${quoted(source.name)}; what a document says is not in the record.`);
    case 'statement':
      return notCompared(`A person said so (${quoted(source.by)}); the record cannot confirm that.`);
    case 'delivery_count':
      return compareDeliveryCount(source, value, record);
  }
}

// Counts again: the same pull requests must be in one of the fact's states in this record too.
// Anything else is a difference, also when the record covers other days than the fact's did. The
// exception is a record of chosen numbers: that it lists more of them says nothing.
function compareDeliveryCount(source: SourceOfKind<'delivery_count'>, value: Fact['value'], { evidence, context }: RepositoryRecord): Comparison {
  const { owner, name } = evidence.repository;
  const recordName = `${owner}/${name}`;
  // GitHub does not tell capitals from small letters in a name.
  if (source.repository.toLowerCase() !== recordName.toLowerCase()) {
    return { outcome: 'differs', reason: `The fact counts pull requests of ${source.repository}, and the record is of ${recordName}.` };
  }
  const counted = new Set(source.pull_requests);
  if (value !== undefined && value !== counted.size) {
    return { outcome: 'differs', reason: `The fact's value is ${typeof value === 'number' ? value : quoted(value)}, and it names ${countOfPullRequests(counted.size)}.` };
  }
  const states: ReadonlySet<DeliveryAssessment> = new Set(source.states);
  const assessed = evidence.pull_requests.map((pullRequest) => ({ number: pullRequest.number, assessment: assessDelivery(pullRequest, context).assessment }));
  const recorded = new Set(assessed.filter(({ assessment }) => states.has(assessment)).map(({ number }) => number));
  const listed = new Set(evidence.pull_requests.map(({ number }) => number));

  const notCounted = [...recorded].filter((number) => !counted.has(number));
  const inAnotherState = [...counted].filter((number) => listed.has(number) && !recorded.has(number));
  const notListed = [...counted].filter((number) => !listed.has(number));
  const differences: string[] = [];
  const isOfChosenNumbers = evidence.selection.kind === 'numbers';
  if (notCounted.length > 0 && !isOfChosenNumbers) {
    differences.push(`The record also counts ${namedPullRequests(notCounted)}.`);
  }
  if (inAnotherState.length > 0) {
    differences.push(`The record gives another state for ${namedPullRequests(inAnotherState)}.`);
  }
  if (differences.length > 0) {
    return { outcome: 'differs', reason: [`The fact counts ${countOfPullRequests(counted.size)}.`, ...differences].join(' ') };
  }
  if (notListed.length > 0) {
    return { outcome: 'not_in_record', reason: `The record does not list ${namedPullRequests(notListed)}: it covers ${describeCoverage(evidence.selection)}.` };
  }
  const related_pull_requests = assessed.filter(({ number }) => counted.has(number));
  if (notCounted.length > 0) {
    const same = counted.size === 0 ? 'The fact counts no pull request.' : `The record gives the same state for the ${countOfPullRequests(counted.size)} that the fact counts.`;
    const reason = `${same} The record lists only chosen numbers, so it cannot confirm that there were no others.`;
    return { outcome: 'consistent', reason, related_pull_requests };
  }
  return { outcome: 'agrees', reason: `The record counts the same ${countOfPullRequests(counted.size)}.`, related_pull_requests };
}

function countOfPullRequests(count: number): string {
  return count === 1 ? '1 pull request' : `${count} pull requests`;
}

function namedPullRequests(numbers: readonly number[]): string {
  return `pull ${numbers.length === 1 ? 'request' : 'requests'} ${listNumbers(numbers)}`;
}

function notCompared(reason: string): Comparison {
  return { outcome: 'not_compared', reason };
}

const STATE_WORDS: Record<PullRequestEvidence['state'], string> = {
  merged: 'merged',
  open: 'open',
  closed_unmerged: 'closed without merging',
};

// A fact's word for each state, as the record writes it.
const RECORDED_STATES: Record<SourceOfKind<'pull_request'>['state'], PullRequestEvidence['state']> = {
  merged: 'merged',
  open: 'open',
  closed: 'closed_unmerged',
};

// The first 12 digits: enough to recognise a commit in a sentence.
function shortened(commitId: string): string {
  return commitId.slice(0, 12);
}

function commitNotFound(commitId: string, problem: 'unknown' | 'too_short'): Comparison {
  return problem === 'unknown'
    ? notCompared(`The record does not know commit ${shortened(commitId)}.`)
    : notCompared(`The commit id ${commitId} is too short: it begins more than one commit in the record; write more of its digits.`);
}

// A fact about a commit leans on the pull requests that have it, so the line says when one of
// them was reverted later, or was merged without its merge commit reaching the default branch.
function compareAtCommit(commitId: string, { knownCommits, context }: RepositoryRecord, compare: (known: KnownCommit) => Comparison): Comparison {
  const known = findCommit(knownCommits, commitId);
  if (typeof known === 'string') {
    return commitNotFound(commitId, known);
  }
  const { outcome, reason } = compare(known);
  // A merge that made no commit of its own has two places for one pull request.
  const pullRequests = new Set(known.places.map((place) => place.pullRequest));
  const related_pull_requests = [...pullRequests].map((pullRequest) => ({
    number: pullRequest.number,
    assessment: assessDelivery(pullRequest, context).assessment,
  }));
  const notes = undeliveredNotes(related_pull_requests, context.defaultBranch);
  return { outcome, reason: [reason, ...notes].join(' '), related_pull_requests };
}

function undeliveredNotes(pullRequests: ComparedFact['related_pull_requests'], defaultBranch: string): string[] {
  const numbersOf = (assessment: DeliveryAssessment) => pullRequests.filter((each) => each.assessment === assessment).map(({ number }) => number);
  const reverted = numbersOf('delivered_then_reverted');
  const elsewhere = numbersOf('merged_elsewhere');
  const reachUnknown = numbersOf('merged_reach_unknown');
  const notes: string[] = [];
  if (reverted.length > 0) {
    notes.push(`${recordedAsMerged(reverted)}, then reverted in ${defaultBranch}.`);
  }
  if (elsewhere.length > 0) {
    const commits = elsewhere.length === 1 ? 'its merge commit is' : 'their merge commits are';
    notes.push(`${recordedAsMerged(elsewhere)}, but ${commits} not in ${defaultBranch}.`);
  }
  if (reachUnknown.length > 0) {
    const commits = reachUnknown.length === 1 ? 'its merge commit is' : 'their merge commits are';
    notes.push(`${recordedAsMerged(reachUnknown)}, but whether ${commits} in ${defaultBranch} is not known.`);
  }
  return notes;
}

function recordedAsMerged(numbers: readonly number[]): string {
  const [noun, verb] = numbers.length === 1 ? ['request', 'was'] : ['requests', 'were'];
  return `The record says pull ${noun} ${listNumbers(numbers)} ${verb} merged`;
}

function compareCommit({ sha }: SourceOfKind<'git_commit'>, known: KnownCommit): Comparison {
  // Pull requests can share a commit; naming the first is enough to find it.
  const place = known.places[0] as KnownCommit['places'][number];
  const { number, state } = place.pullRequest;
  const reason = `Commit ${shortened(sha)} is the ${place.role} commit of pull request ${number}, which the record lists as ${STATE_WORDS[state]}.`;
  return { outcome: 'consistent', reason };
}

function compareTestRun({ commit, passed, failed }: SourceOfKind<'test_run'>, known: KnownCommit): Comparison {
  // Pull requests can share a commit. All the checks read there count, so a failure is never hidden.
  const runs = known.places.flatMap((place) => place.checks.runs);
  const where = `at commit ${shortened(commit)}`;
  const summary = summarizeChecks(runs);
  // A known failure still counts; anything less certain does not, when some checks are missing.
  const areSomeUnknown = known.places.some((place) => place.checks.summary === 'unavailable');
  if (areSomeUnknown && summary !== 'failed') {
    return notCompared(`GitHub no longer has commit ${shortened(commit)}, so what its checks said is not known.`);
  }
  // Such a fact claims no passing run, so checks that passed do not support it. Checks that did
  // not pass do not support it either: which tests ran, and which failed, is not in the record.
  if (failed > 0 || passed === 0) {
    const counted = failed > 0 ? countOfFailedTests(failed) : 'no test';
    const recorded = `the record says the checks there ${CHECKS_WORDS[summary]}`;
    return notCompared(`The fact counts ${counted} ${where}, and ${recorded}; these may be different runs.`);
  }
  switch (summary) {
    case 'passed': {
      const totals = `The fact's totals (${passed} passed, ${failed} failed) are not in the record and were not compared.`;
      return { outcome: 'consistent', reason: `The record says the checks ${where} passed. ${totals}` };
    }
    case 'failed':
      return { outcome: 'differs', reason: `The fact says no test failed ${where}, and the record says the checks there did not pass.` };
    case 'pending':
      return notCompared(`The record has no final result for the checks ${where}.`);
    case 'none':
      return notCompared(`The record has no check with a verdict ${where}.`);
  }
}

const CHECKS_WORDS: Record<ReturnType<typeof summarizeChecks>, string> = {
  passed: 'passed',
  failed: 'did not pass',
  pending: 'had no final result',
  none: 'gave no verdict',
};

function countOfFailedTests(count: number): string {
  return count === 1 ? '1 failed test' : `${count} failed tests`;
}

function comparePullRequest(source: SourceOfKind<'pull_request'>, { evidence, knownCommits, context }: RepositoryRecord): Comparison {
  const { number, head_sha: factHead } = source;
  const recorded = evidence.pull_requests.find((pullRequest) => pullRequest.number === number);
  if (recorded === undefined) {
    const reason = `The record does not list pull request ${number}: it covers ${describeCoverage(evidence.selection)}.`;
    return { outcome: 'not_in_record', reason };
  }
  const pull_request = { number, ...assessDelivery(recorded, context), title_difference: titleDifference(source.title, recorded.title) };

  const differences = [stateDifference(source, recorded), headDifference(source, recorded)].filter((difference) => difference !== null);
  if (differences.length > 0) {
    return { outcome: 'differs', reason: differences.join(' '), pull_request };
  }
  // The id fits this pull request's head, but it could mean another commit just as well.
  if (findCommit(knownCommits, factHead) === 'too_short') {
    return { ...commitNotFound(factHead, 'too_short'), pull_request };
  }
  const reason = `The record says pull request ${number} was ${STATE_WORDS[recorded.state]}, with the same head commit (${shortened(factHead)}).`;
  return { outcome: 'agrees', reason, pull_request };
}

function stateDifference({ number, state }: SourceOfKind<'pull_request'>, recorded: PullRequestEvidence): string | null {
  const factState = RECORDED_STATES[state];
  if (factState === recorded.state) {
    return null;
  }
  return `The fact says pull request ${number} was ${STATE_WORDS[factState]}, and the record says it was ${STATE_WORDS[recorded.state]}.`;
}

function headDifference({ number, head_sha }: SourceOfKind<'pull_request'>, recorded: PullRequestEvidence): string | null {
  if (isBeginningOf(head_sha, recorded.head_commit)) {
    return null;
  }
  const values = `The fact says the head commit of pull request ${number} was ${head_sha}, and the record says ${recorded.head_commit}`;
  return `${values}: the pull request may have changed after the fact was written.`;
}

// Null when the fact gives no title, or the record's. Spaces around a title say nothing.
function titleDifference(factTitle: string | undefined, recordedTitle: string): { fact: string; record: string } | null {
  if (factTitle === undefined || factTitle.trim() === recordedTitle.trim()) {
    return null;
  }
  return { fact: factTitle, record: recordedTitle };
}
