// Carries out one change to a project at most once, however often it is asked for. The change
// and a receipt for it are saved in the same transaction; a repeat finds the receipt.
import type { Clock, Principal } from '../ports.ts';
import { sha256Hex } from '../projects/document-text.ts';
import { CANNOT_BE_STORED } from '../projects/names.ts';
import { invalidMutationId, mutationReused, projectBusy, projectNotFound } from '../projects/refusals.ts';
import type { ProjectRefusal } from '../projects/refusals.ts';
import { WAITS_BEFORE_ATTEMPTS_MS, waitBeforeAttempt } from './attempts.ts';
import { ConnectionLostError, isLockTimeout } from './database.ts';
import type { Database, SqlRunner } from './database.ts';

export type WorkResult<Value> =
  | { status: 'done'; projectId: string; value: Value }
  | { status: 'refused'; refusal: ProjectRefusal };

export interface NewestVersion {
  number: number;
  id: string;
}

// What a receipt remembers a request by.
export interface RequestIdentity<Value> {
  principal: Principal;
  // The same id with the same content is the same request; see mutationIdFor.
  mutationId: string;
  operation: string;
  requestSha256: string;
  // Reads the value back from a receipt.
  parseValue(raw: unknown): Value;
}

export interface MutationRequest<Value> extends RequestIdentity<Value> {
  // The project to change, locked so that it has one writer at a time; null when creating one.
  lockProjectId: string | null;
  // May run more than once, so it does database work only (see Database.write). `newest` is the
  // locked project's newest version, or null when no project is locked.
  work(sql: SqlRunner, newest: NewestVersion | null): Promise<WorkResult<Value>>;
}

export type MutationOutcome<Value> =
  // `replayed` is true when an earlier request had already saved this.
  | { status: 'committed'; value: Value; replayed: boolean }
  | { status: 'refused'; refusal: ProjectRefusal }
  // The database could not be reached, so this attempt saved nothing. An earlier one with the
  // same id may have: after an 'unknown', this does not mean that the change was not saved.
  | { status: 'unavailable' }
  // COMMIT was sent and the reply was lost. Only sending the same request again can tell.
  | { status: 'unknown'; mutationId: string };

interface Receipt {
  operation: string;
  request_sha256: string;
  project_id: string;
  result: string;
}

const LONGEST_MUTATION_ID = 200;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

// Sends the request again when the connection is lost. An error that PostgreSQL itself reports,
// also in answer to COMMIT, is thrown on: nothing was saved then.
export async function runMutation<Value>(database: Database, clock: Clock, request: MutationRequest<Value>): Promise<MutationOutcome<Value>> {
  if (request.lockProjectId !== null && !isUuid(request.lockProjectId)) {
    return { status: 'refused', refusal: projectNotFound() };
  }
  let commitWasSent = false;
  for (const waitMs of WAITS_BEFORE_ATTEMPTS_MS) {
    await waitBeforeAttempt(waitMs);
    try {
      const outcome = await runUnlessTwinWon(database, clock.now(), request);
      if (!commitWasSent || settlesLostCommit(outcome, request)) {
        return outcome;
      }
    } catch (error) {
      const wasLost = error instanceof ConnectionLostError;
      // After a lost COMMIT the save may have worked, so no later error may call it a failure.
      if (!wasLost && !commitWasSent) {
        throw error;
      }
      commitWasSent ||= wasLost && error.commitWasSent;
    }
  }
  return commitWasSent ? { status: 'unknown', mutationId: request.mutationId } : { status: 'unavailable' };
}

// PostgreSQL refuses a malformed uuid with an error, so an id from outside is checked first.
export function isUuid(text: string): boolean {
  return UUID.test(text);
}

// Does this later outcome tell what became of a COMMIT whose reply was lost? A commit or a
// receipt does. A refusal does only when the project was locked first: the lock waits for the
// lost transaction to end, and the receipt was looked for after that.
function settlesLostCommit<Value>(outcome: MutationOutcome<Value>, request: MutationRequest<Value>): boolean {
  if (outcome.status !== 'refused') {
    return true;
  }
  const { code } = outcome.refusal;
  if (code === 'mutation_reused') {
    return true; // Read from a receipt: this id belongs to another change.
  }
  const lockWasTaken = request.lockProjectId !== null && code !== 'project_busy' && code !== 'project_not_found';
  return lockWasTaken;
}

// Two equal requests without a project to lock can both find no receipt. The second then waits
// on the receipts' primary key and fails when the first commits. Run again, it finds the receipt.
async function runUnlessTwinWon<Value>(database: Database, createdAt: Date, request: MutationRequest<Value>): Promise<MutationOutcome<Value>> {
  try {
    return await runOnce(database, createdAt, request);
  } catch (error) {
    const twinWon = error instanceof Error && 'constraint' in error && error.constraint === 'mutation_receipts_pkey';
    if (!twinWon) {
      throw error;
    }
    return runOnce(database, createdAt, request);
  }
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
    if (isLockTimeout(error)) {
      return { status: 'refused', refusal: projectBusy() };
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
  const replay = await readReplay(sql, request);
  if (replay !== null) {
    if (replay.status === 'refused') {
      throw new RefusedError(replay.refusal);
    }
    return replay;
  }
  const newest = lockProjectId === null ? null : await readNewestVersion(sql, principal, lockProjectId);
  const result = await request.work(sql, newest);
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

// The answer that an earlier request with this id already settled, or null when there is none.
export async function readReplay<Value>(sql: SqlRunner, request: RequestIdentity<Value>): Promise<MutationOutcome<Value> | null> {
  const { principal, mutationId, operation, requestSha256 } = request;
  const canBeKept = mutationId.length >= 1 && mutationId.length <= LONGEST_MUTATION_ID && !CANNOT_BE_STORED.test(mutationId);
  if (!canBeKept) {
    return { status: 'refused', refusal: invalidMutationId() };
  }
  const receipt = await readReceipt(sql, principal, mutationId);
  if (receipt === null) {
    return null;
  }
  if (receipt.operation !== operation || receipt.request_sha256 !== requestSha256) {
    return { status: 'refused', refusal: mutationReused() };
  }
  return { status: 'committed', value: request.parseValue(JSON.parse(receipt.result)), replayed: true };
}

async function lockProject(sql: SqlRunner, principal: Principal, projectId: string): Promise<void> {
  const locked = await sql.query('SELECT id FROM projects WHERE workspace_id = $1 AND id = $2 FOR UPDATE', [principal.workspaceId, projectId]);
  if (locked.length === 0) {
    throw new RefusedError(projectNotFound());
  }
}

// Never join this to the locking statement. A statement sees the database as it was when it
// started: one that waited for the lock while another save committed would still look for the
// old version, find no row, and call an existing project unknown. A second statement sees it.
async function readNewestVersion(sql: SqlRunner, principal: Principal, projectId: string): Promise<NewestVersion> {
  const [newest] = await sql.query<NewestVersion>(
    `SELECT version.number, version.id FROM projects AS project
     JOIN project_versions AS version
       ON version.workspace_id = project.workspace_id AND version.project_id = project.id AND version.number = project.head_version
     WHERE project.workspace_id = $1 AND project.id = $2`,
    [principal.workspaceId, projectId],
  );
  return newest;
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

export type SettledReceipt =
  | { status: 'found'; result: unknown }
  // The request was not carried out, and is not on its way either.
  | { status: 'not_found' }
  | { status: 'refused'; refusal: ProjectRefusal }
  // Still not known: the database did not answer.
  | { status: 'unavailable' };

// What became of an earlier request whose answer never arrived. It takes the project's lock
// before it looks, so it waits for a save that is still running; an unlocked look could miss it.
export async function settleReceipt(
  database: Database, principal: Principal, request: { projectId: string; mutationId: string; operation: string },
): Promise<SettledReceipt> {
  const { projectId, mutationId, operation } = request;
  if (!isUuid(projectId)) {
    return { status: 'refused', refusal: projectNotFound() };
  }
  try {
    return await database.write(async (sql) => {
      await lockProject(sql, principal, projectId);
      const receipt = await readReceipt(sql, principal, mutationId);
      const isThisRequest = receipt !== null && receipt.project_id === projectId && receipt.operation === operation;
      return isThisRequest ? { status: 'found', result: JSON.parse(receipt.result) } : { status: 'not_found' };
    });
  } catch (error) {
    if (error instanceof ConnectionLostError) {
      return { status: 'unavailable' };
    }
    if (isLockTimeout(error)) {
      return { status: 'refused', refusal: projectBusy() };
    }
    if (error instanceof RefusedError) {
      return { status: 'refused', refusal: error.refusal };
    }
    throw error;
  }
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
