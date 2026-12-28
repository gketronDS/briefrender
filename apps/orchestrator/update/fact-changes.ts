// What is different between the facts a video was made from and the facts of a new brief. Facts
// are matched by their id, so an id must keep its meaning from one brief to the next.
import { isDeepStrictEqual } from 'node:util';
import type { Fact, FactSource } from '../../../packages/contracts/src/brief.ts';

export interface ChangedFact {
  before: Fact;
  after: Fact;
  // False when only the place it comes from is another one, such as a newer commit. A source that
  // reports another result (an open pull request was merged, a test failed) does count.
  saysSomethingElse: boolean;
}

export interface FactChanges {
  changed: ChangedFact[];
  added: Fact[];
  removed: Fact[];
  sameCount: number;
}

export function compareFacts(factsBefore: Fact[], factsAfter: Fact[]): FactChanges {
  const beforeById = new Map(factsBefore.map((fact) => [fact.id, fact]));
  const idsAfter = new Set(factsAfter.map((fact) => fact.id));

  const changes: FactChanges = {
    changed: [],
    added: [],
    removed: factsBefore.filter((fact) => !idsAfter.has(fact.id)),
    sameCount: 0,
  };
  for (const after of factsAfter) {
    const before = beforeById.get(after.id);
    if (before === undefined) {
      changes.added.push(after);
    } else if (isDeepStrictEqual(before, after)) {
      changes.sameCount += 1;
    } else {
      changes.changed.push({ before, after, saysSomethingElse: saysSomethingElse(before, after) });
    }
  }
  return changes;
}

export function saysSomethingElse(before: Fact, after: Fact): boolean {
  return before.statement !== after.statement || before.value !== after.value || hasOtherResult(before, after);
}

// True when both sources report a result, and not the same one.
export function hasOtherResult(before: Fact, after: Fact): boolean {
  const [resultBefore, resultAfter] = [sourceResult(before.source), sourceResult(after.source)];
  return resultBefore !== null && resultAfter !== null && resultBefore !== resultAfter;
}

// The part of a source that can make a sentence false.
export function sourceResult(source: FactSource): string | null {
  switch (source.kind) {
    case 'pull_request':
      return source.state;
    case 'test_run':
      return `${source.passed} passed, ${source.failed} failed`;
    default:
      return null;
  }
}
