// The lines the `facts` command prints: the result claims only what the
// comparison established.
import type { ComparedFact, FactsRecordCheck, OutcomeCounts } from '../../../packages/contracts/src/facts-record-check.ts';
import { describeCoverage, describeMoment } from '../../orchestrator/sources/github/describe-record.ts';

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
    `The record was collected on ${describeMoment(evidence.collected_at)} and covers ${describeCoverage(evidence.selection)}.`,
  ];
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
