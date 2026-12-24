// Carries out one change to a project at most once, however often it is asked for. The change
// and a receipt for it are saved in the same transaction; a repeat finds the receipt.
import type { Clock, Principal } from '../ports.ts';
import { sha256Hex } from '../projects/document-text.ts';
import { mutationReused, projectNotFound } from '../projects/refusals.ts';
import type { ProjectRefusal } from '../projects/refusals.ts';
import type { Database, SqlRunner } from './database.ts';

export type WorkResult<Value> =
  | { status: 'done'; projectId: string; value: Value }
  | { status: 'refused'; refusal: ProjectRefusal };

export interface MutationRequest<Value> {
  principal: Principal;
  // The same id with the same content is the same request; see mutationIdFor.
  mutationId: string;
  operation: string;
  requestSha256: string;
  // The project to change, locked so that it has one writer at a time; null when creating one.
  lockProjectId: string | null;
  // Reads the value back from a receipt.
  parseValue(raw: unknown): Value;
  // May run more than once, so it does database work only (see Database.write).
  work(sql: SqlRunner): Promise<WorkResult<Value>>;
}

export type MutationOutcome<Value> =
  // `replayed` is true when an earlier request had already saved this.
  | { status: 'committed'; value: Value; replayed: boolean }
  | { status: 'refused'; refusal: ProjectRefusal };

interface Receipt {
  operation: string;
  request_sha256: string;
  project_id: string;
  result: string;
}

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export async function runMutation<Value>(database: Database, clock: Clock, request: MutationRequest<Value>): Promise<MutationOutcome<Value>> {
  if (request.lockProjectId !== null && !UUID.test(request.lockProjectId)) {
    return { status: 'refused', refusal: projectNotFound() };
  }
  return runOnce(database, clock.now(), request);
}

// Thrown to leave the transaction, so that a refusal always rolls back whatever was written.
class RefusedError extends Error {
  readonly refusal: ProjectRefusal;

  constructor(refusal: ProjectRefusal) {
    super(refusal.message);
    this.refusal = refusal;
  }
}

async function runOnce<Value>(database: Database, createdAt: Date, request: MutationRequest<Value>): Promise<MutationOutcome<Value>> {
  try {
    return await database.write((sql) => lockThenWork(sql, createdAt, request));
  } catch (error) {
    if (error instanceof RefusedError) {
      return { status: 'refused', refusal: error.refusal };
    }
    throw error;
  }
}

// The order matters. The receipt is looked up under the lock, and before `work` checks which
// version is newest: otherwise a repeat of a save that worked would be told it is stale.
async function lockThenWork<Value>(sql: SqlRunner, createdAt: Date, request: MutationRequest<Value>): Promise<MutationOutcome<Value>> {
  const { principal, mutationId, operation, requestSha256, lockProjectId } = request;
  if (lockProjectId !== null) {
    await lockProject(sql, principal, lockProjectId);
  }
  const receipt = await readReceipt(sql, principal, mutationId);
  if (receipt !== null) {
    if (receipt.operation !== operation || receipt.request_sha256 !== requestSha256) {
      throw new RefusedError(mutationReused());
    }
    return { status: 'committed', value: request.parseValue(JSON.parse(receipt.result)), replayed: true };
  }
  const result = await request.work(sql);
  if (result.status === 'refused') {
    throw new RefusedError(result.refusal);
  }
  await sql.query(
    `INSERT INTO mutation_receipts (workspace_id, actor, mutation_id, operation, request_sha256, project_id, result, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [principal.workspaceId, principal.actor, mutationId, operation, requestSha256, result.projectId, JSON.stringify(result.value), createdAt],
  );
  return { status: 'committed', value: result.value, replayed: false };
}

async function lockProject(sql: SqlRunner, principal: Principal, projectId: string): Promise<void> {
  const locked = await sql.query('SELECT id FROM projects WHERE workspace_id = $1 AND id = $2 FOR UPDATE', [principal.workspaceId, projectId]);
  if (locked.length === 0) {
    throw new RefusedError(projectNotFound());
  }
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
