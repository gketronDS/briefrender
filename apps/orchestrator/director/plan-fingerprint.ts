// A short value that stands for the exact content of a plan. An edit carries it, so that an
// edit written for one plan is never applied to another: every new plan starts at revision 0
// and names its scenes scn_01, scn_02, ..., so the revision and the scene ids alone would fit.
//
// It is the SHA-256 of the plan's content, not of the file's text. Spaces, line breaks and the
// order of keys do not count. `fact_check` does not count either: the `check` command writes it
// and changes nothing that an edit builds on.
import { createHash } from 'node:crypto';
import type { Hash } from 'node:crypto';
import type { VideoPlan } from '../../../packages/contracts/src/video-plan.ts';

export function planFingerprint(plan: VideoPlan): string {
  const { fact_check: _notCounted, ...content } = plan;
  const hash = createHash('sha256');
  hashValue(hash, content);
  return hash.digest('hex');
}

// Something still to be hashed: a JSON value, or a mark such as '[' that is hashed as it is.
type Waiting = { value: unknown } | { mark: string };

// Hashes a JSON value piece by piece. The pieces wait in a list instead of in nested function
// calls, because a plan can hold unknown keys nested so deeply that a function that calls
// itself, JSON.stringify included, runs out of stack.
function hashValue(hash: Hash, root: unknown): void {
  // The next piece is the last one in the list.
  const waiting: Waiting[] = [{ value: root }];
  for (let next = waiting.pop(); next !== undefined; next = waiting.pop()) {
    if ('mark' in next) {
      hash.update(next.mark);
      continue;
    }
    const { value } = next;
    if (typeof value !== 'object' || value === null) {
      hash.update(JSON.stringify(value) ?? 'null');
      continue;
    }
    // Pushed one by one: `push(...pieces)` fails for a very long list.
    for (const piece of piecesOf(value).reverse()) {
      waiting.push(piece);
    }
  }
}

// The marks keep different values apart: ["a", "b"] is not [["a"], "b"].
function piecesOf(value: object): Waiting[] {
  if (Array.isArray(value)) {
    const items = value.flatMap((item): Waiting[] => [{ value: item }, { mark: ',' }]);
    return [{ mark: '[' }, ...items, { mark: ']' }];
  }
  const record = value as Record<string, unknown>;
  // A key without a value is left out of a JSON file, so it is left out here.
  const keys = Object.keys(record).filter((key) => record[key] !== undefined).sort();
  const members = keys.flatMap((key): Waiting[] => [{ value: key }, { mark: ':' }, { value: record[key] }, { mark: ',' }]);
  return [{ mark: '{' }, ...members, { mark: '}' }];
}
