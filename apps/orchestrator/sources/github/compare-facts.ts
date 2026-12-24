// Compares the facts of a brief with the record collected from a repository. A pure function of
// the two: no file, no network, no model. It reads each fact's source, never the wording of its
// statement. The reasons speak of what the record says, not of now: both files are moments.
// docs/facts-against-the-record.md explains the outcomes.
import type { Fact, FactSource } from '../../../../packages/contracts/src/brief.ts';
import type { ComparedFact } from '../../../../packages/contracts/src/facts-record-check.ts';
import { quoted } from '../../../../packages/contracts/src/printable-text.ts';
import type { PullRequestEvidence, RepositoryEvidence } from '../../../../packages/contracts/src/repository-evidence.ts';
import { findCommit, listKnownCommits } from './known-commits.ts';
import type { KnownCommit } from './known-commits.ts';

// What one fact's comparison found. Text from the brief inside `reason` is already escaped.
type Comparison = Pick<ComparedFact, 'outcome' | 'reason'> & Partial<Pick<ComparedFact, 'pull_request'>>;

interface RepositoryRecord {
  evidence: RepositoryEvidence;
  knownCommits: KnownCommit[];
}

type SourceOfKind<Kind extends FactSource['kind']> = Extract<FactSource, { kind: Kind }>;

export function compareFactsWithRecord(facts: readonly Fact[], evidence: RepositoryEvidence): ComparedFact[] {
  const record = { evidence, knownCommits: listKnownCommits(evidence) };
  return facts.map((fact) => ({
    fact_id: fact.id,
    source_kind: fact.source.kind,
    pull_request: null,
    ...compareSource(fact.source, record),
  }));
}

function compareSource(source: FactSource, record: RepositoryRecord): Comparison {
  switch (source.kind) {
    case 'git_commit':
      return compareCommit(source, record);
    case 'file':
      return notCompared(`The fact cites the file ${quoted(source.path)}; what a file holds is not in the record.`);
    case 'document':
      return notCompared(`The fact cites the document ${quoted(source.name)}; what a document says is not in the record.`);
    case 'statement':
      return notCompared(`A person said so (${quoted(source.by)}); the record cannot confirm that.`);
    default:
      return notCompared('Not compared yet.');
  }
}

function notCompared(reason: string): Comparison {
  return { outcome: 'not_compared', reason };
}

const STATE_WORDS: Record<PullRequestEvidence['state'], string> = {
  merged: 'merged',
  open: 'open',
  closed_unmerged: 'closed without merging',
};

// The first 12 digits: enough to recognise a commit in a sentence.
function shortened(commitId: string): string {
  return commitId.slice(0, 12);
}

function commitNotFound(commitId: string, problem: 'unknown' | 'too_short'): Comparison {
  return problem === 'unknown'
    ? notCompared(`The record does not know commit ${shortened(commitId)}.`)
    : notCompared(`The commit id ${commitId} is too short: it begins more than one commit in the record.`);
}

function compareCommit({ sha }: SourceOfKind<'git_commit'>, { knownCommits }: RepositoryRecord): Comparison {
  const known = findCommit(knownCommits, sha);
  if (typeof known === 'string') {
    return commitNotFound(sha, known);
  }
  // Pull requests can share a commit; naming the first is enough to find it.
  const place = known.places[0] as KnownCommit['places'][number];
  const { number, state } = place.pullRequest;
  const reason = `Commit ${shortened(sha)} is the ${place.role} commit of pull request ${number}, which the record lists as ${STATE_WORDS[state]}.`;
  return { outcome: 'consistent', reason };
}
