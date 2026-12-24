// The stored text of deck.json and plan.json, and the hash that names it.
// These functions work on the parsed JSON, not on the zod result: zod fills in defaults, and a
// project must come back with the same keys, in the same order, that the folder had.
import { createHash } from 'node:crypto';

// JSON with a 2-space indent and a final newline: what `decompose` and `plan` write today.
export function documentText(value: unknown): string {
  return JSON.stringify(value, null, 2) + '\n';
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
