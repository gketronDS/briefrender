// The receipts of changes that were carried out, and the identity of a request.
import type { Principal } from '../ports.ts';
import { sha256Hex } from '../projects/document-text.ts';
import type { Database, SqlRunner } from './database.ts';

interface Receipt {
  operation: string;
  request_sha256: string;
  project_id: string;
  result: string;
}

async function readReceipt(sql: SqlRunner, principal: Principal, mutationId: string): Promise<Receipt | null> {
  const receipts = await sql.query<Receipt>(
    `SELECT operation, request_sha256, project_id, result::text AS result FROM mutation_receipts
     WHERE workspace_id = $1 AND actor = $2 AND mutation_id = $3`,
    [principal.workspaceId, principal.actor, mutationId],
  );
  return receipts[0] ?? null;
}

export async function findReceipt(database: Database, principal: Principal, mutationId: string): Promise<{ projectId: string; result: unknown } | null> {
  const receipt = await database.readSnapshot((sql) => readReceipt(sql, principal, mutationId));
  return receipt === null ? null : { projectId: receipt.project_id, result: JSON.parse(receipt.result) };
}

// The hash of what is asked for. JSON keeps the parts apart: ['ab', 'c'] is not ['a', 'bc'].
export function requestSha256(operation: string, parts: readonly (string | number | null)[]): string {
  return sha256Hex(JSON.stringify([operation, ...parts]));
}

// The command line remembers nothing between runs, so it derives the id from the content:
// typing the same command again is then the same request.
export function mutationIdFor(operation: string, requestHash: string): string {
  return `${operation}:${requestHash}`;
}
