// The `facts` command: compares the facts of a brief with the record collected from a GitHub
// repository, prints what it found and writes it to facts-check.json. It reads two files of the
// job folder; no model is asked and nothing is sent anywhere.
// docs/facts-against-the-record.md explains the result.
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { countOutcomes, FACTS_RECORD_CHECK_FORMAT } from '../../../packages/contracts/src/facts-record-check.ts';
import type { ComparedFact, FactsRecordCheck } from '../../../packages/contracts/src/facts-record-check.ts';
import { printableJson } from '../../../packages/contracts/src/printable-text.ts';
import type { RepositoryEvidence, Selection } from '../../../packages/contracts/src/repository-evidence.ts';
import type { DeckFacts } from '../../media-executor/src/deck-writer/deck-facts.ts';
import { findOutsideLink, outsideLinkRefusal, writeFileAtomically } from '../../media-executor/src/job-files.ts';
import { compareFactsWithRecord } from '../../orchestrator/sources/github/compare-facts.ts';
import type { CliIo } from './cli.ts';
import { readFactsInputs } from './facts-files.ts';
import { collectHint, factLine, isConfirmed, resultLine } from './facts-summary.ts';
import { fileSystemError } from './plan-files.ts';

export const FACTS_USAGE_LINE = 'Usage: npm run cli -- facts <folder>';

const FACTS_CHECK_FILE = 'facts-check.json';

const EXIT_OK = 0;
const EXIT_FAILED = 1;
const EXIT_USAGE = 2;

// argv is what follows 'facts'. Anything but one folder is bad usage (null).
function parseFolder(argv: string[]): string | null {
  let positionals: string[];
  try {
    positionals = parseArgs({ args: argv, allowPositionals: true, options: {} }).positionals;
  } catch {
    return null;
  }
  const [folder, ...others] = positionals;
  // A blank folder, often an unset shell variable, would otherwise mean the current one.
  return folder === undefined || folder.trim() === '' || others.length > 0 ? null : folder;
}

export async function runFactsCommand(argv: string[], io: CliIo): Promise<number> {
  const folder = parseFolder(argv);
  if (folder === null) {
    io.stderr.write(`${FACTS_USAGE_LINE}\n`);
    return EXIT_USAGE;
  }
  const outsideLink = await findOutsideLink(folder, [FACTS_CHECK_FILE]);
  if (outsideLink !== null) {
    io.stderr.write(`${outsideLinkRefusal(outsideLink, 'written')}\n`);
    return EXIT_FAILED;
  }
  const inputs = await readFactsInputs(folder);
  if ('issue' in inputs) {
    io.stderr.write(`${inputs.issue.message}\n`);
    return EXIT_FAILED;
  }

  const check = checkFacts(inputs.deckFacts, inputs.evidence);
  const outputPath = join(folder, FACTS_CHECK_FILE);
  try {
    // Escaped, so the file is safe to show in a terminal too; the JSON means the same.
    await writeFileAtomically(outputPath, `${printableJson(check, 2)}\n`);
  } catch (error) {
    const fileError = fileSystemError(error);
    if (fileError === null) throw error;
    io.stderr.write(`Cannot write output: ${fileError.path ?? outputPath} (${fileError.code})\n`);
    return EXIT_FAILED;
  }

  const wayOut = check.counts.not_in_record > 0 ? [collectHint(inputs.deckFacts.facts, check.facts, inputs.evidence.repository, folder)] : [];
  for (const line of reportLines(check, outputPath, wayOut)) {
    io.stdout.write(`${line}\n`);
  }
  return isConfirmed(check.counts) ? EXIT_OK : EXIT_FAILED;
}

function checkFacts(deckFacts: DeckFacts, evidence: RepositoryEvidence): FactsRecordCheck {
  const { host, owner, name, default_branch } = evidence.repository;
  const facts = compareFactsWithRecord(deckFacts.facts, evidence);
  return {
    format: FACTS_RECORD_CHECK_FORMAT,
    fact_record: { brief_sha256: deckFacts.brief_sha256, deck_sha256: deckFacts.deck_sha256 },
    evidence: {
      repository: { host, owner, name, default_branch },
      collected_at: evidence.collected_at,
      selection: knownSelection(evidence.selection),
      complete: evidence.complete,
    },
    facts,
    counts: countOutcomes(facts),
  };
}

// Without fields this version does not know: the evidence file may hold any, of any size.
function knownSelection(selection: Selection): Selection {
  switch (selection.kind) {
    case 'newest':
      return { kind: 'newest', count: selection.count };
    case 'window':
      return { kind: 'window', since: selection.since, until: selection.until };
    case 'numbers':
      return { kind: 'numbers', numbers: selection.numbers };
  }
}

// The facts that differ come last, after the result, so nobody has to scroll up to find them.
// `wayOut` is what to do about pull requests the record does not list.
function reportLines(check: FactsRecordCheck, outputPath: string, wayOut: string[]): string[] {
  const differs = (fact: ComparedFact) => fact.outcome === 'differs';
  const otherFacts = check.facts.filter((fact) => !differs(fact));
  const differingFacts = check.facts.filter(differs);
  return [...otherFacts.map(factLine), `Wrote ${outputPath}`, resultLine(check), ...wayOut, ...differingFacts.map(factLine)];
}
