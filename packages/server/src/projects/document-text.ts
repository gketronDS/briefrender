// The stored text of deck.json and plan.json, and the hash that names it.
// These functions work on the parsed JSON, not on the zod result: zod fills in defaults, and a
// project must come back with the same keys, in the same order, that the folder had.
import { createHash } from 'node:crypto';

// JSON with a 2-space indent and a final newline: what `decompose` and `plan` write today.
export function documentText(value: unknown): string {
  return JSON.stringify(value, null, 2) + '\n';
}

// How many bytes documentText(value) has, without making that text: deep nesting can turn a few
// megabytes into a text longer than Node can hold. Stops as soon as the count is above `limit`.
// Only for values with bounded nesting, because it calls itself for each level.
export function documentTextBytes(value: unknown, limit: number): number {
  let bytes = 1; // The final newline.
  const count = (current: unknown, depth: number): void => {
    if (typeof current !== 'object' || current === null) {
      bytes += primitiveBytes(current, limit);
      return;
    }
    // A list may be very long, so its positions are counted and not made into a list of keys.
    const keys = Array.isArray(current) ? null : Object.keys(current);
    const items = keys === null ? (current as unknown[]) : Object.values(current);
    bytes += 2; // The brackets.
    if (items.length === 0) {
      return;
    }
    bytes += 1 + 2 * depth; // The line of the closing bracket.
    bytes += items.length - 1; // The commas.
    for (let index = 0; index < items.length && bytes <= limit; index += 1) {
      bytes += 1 + 2 * (depth + 1); // A new line and its indent.
      if (keys !== null) {
        bytes += primitiveBytes(keys[index], limit) + 2; // The key, a colon and a space.
      }
      count(items[index], depth + 1);
    }
  };
  count(value, 0);
  return bytes;
}

function primitiveBytes(value: unknown, limit: number): number {
  if (typeof value === 'string' && value.length > limit) {
    return value.length; // Already too long, so its escapes do not matter.
  }
  return Buffer.byteLength(JSON.stringify(value));
}

export function sha256Hex(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

// The plan as it is saved. The fact check is kept as its own record, so that recording one does
// not make a new version; only its place in the plan stays, holding null.
export function withoutFactCheck(planJson: unknown): unknown {
  if (!isRecord(planJson) || !Object.hasOwn(planJson, 'fact_check')) {
    return planJson;
  }
  return replaceFactCheck(planJson, null);
}

// The saved plan with a report put back. A plan that never had the key gets it at the end.
export function withFactCheck(planJson: unknown, report: unknown): unknown {
  if (!isRecord(planJson)) {
    return planJson;
  }
  return replaceFactCheck(planJson, report);
}

// Spread copies the keys in order, and giving an existing key a new value does not move it.
function replaceFactCheck(plan: Record<string, unknown>, report: unknown): Record<string, unknown> {
  return { ...plan, fact_check: report };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
