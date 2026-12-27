// A job folder with the two files the `facts` command reads, for its tests.
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { FactSource } from '../../../../packages/contracts/src/brief.ts';
import { sampleEvidence, samplePullRequest } from '../../../orchestrator/sources/github/testing/sample-evidence.ts';

export const HEAD_3 = 'aaaaaaa3'.padEnd(40, '0');
export const MERGE_3 = 'bbbbbbb3'.padEnd(40, '0');

// Pull request 3 was merged into main and its checks passed; 5 is open.
export const EVIDENCE = sampleEvidence([
  samplePullRequest(3, { head: HEAD_3, merge: MERGE_3, atMerge: ['success'] }),
  samplePullRequest(5, { head: 'ccccccc5'.padEnd(40, '0') }),
]);

// A deck.json, without slides, that holds one fact for each source: f_0, f_1 and so on.
export function deckWithFacts(sources: FactSource[]) {
  const facts = sources.map((source, index) => ({ id: `f_${index}`, statement: 'What the brief says.', source }));
  return { schema_version: 1, id: 'deck_1', source: { format: 'brief', sha256: 'a'.repeat(64), facts }, units: [], elements: {} };
}

// A string is written as it is, anything else as JSON.
export async function writeFactsFolder(folder: string, deck: unknown, evidence: unknown = EVIDENCE): Promise<void> {
  const textOf = (content: unknown) => (typeof content === 'string' ? content : JSON.stringify(content));
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, 'deck.json'), textOf(deck));
  await writeFile(join(folder, 'repository-evidence.json'), textOf(evidence));
}
