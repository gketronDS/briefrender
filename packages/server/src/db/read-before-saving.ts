// What a save reads before its transaction: files are uploaded and edits are worked out while no
// lock is held. The receipt is looked up here too, so that a repeat uploads and works out
// nothing. runMutation looks again under the lock, because a twin may have saved in between.
import type { ProjectRefusal } from '../projects/refusals.ts';
import { WAITS_BEFORE_ATTEMPTS_MS, waitBeforeAttempt } from './attempts.ts';
import { ConnectionLostError } from './database.ts';
import type { Database, SqlRunner } from './database.ts';
import { readReplay } from './run-mutation.ts';
import type { MutationOutcome, RequestIdentity } from './run-mutation.ts';

export type ReadResult<Found> = { status: 'found'; found: Found } | { status: 'refused'; refusal: ProjectRefusal };

export type BeforeSaving<Found, Value> =
  | { status: 'found'; found: Found }
  // There is nothing left to save: this is the answer.
  | { status: 'settled'; outcome: MutationOutcome<Value> };

// The receipt and what `read` finds come from one unchanging view of the database. So when there
// is no receipt and `read` sees a newer version, that version was not made by this request.
export async function readBeforeSaving<Found, Value>(
  database: Database, request: RequestIdentity<Value>, read: (sql: SqlRunner) => Promise<ReadResult<Found>>,
): Promise<BeforeSaving<Found, Value>> {
  for (const waitMs of WAITS_BEFORE_ATTEMPTS_MS) {
    await waitBeforeAttempt(waitMs);
    try {
      return await database.readSnapshot(async (sql) => {
        const replay = await readReplay(sql, request);
        if (replay !== null) {
          return { status: 'settled', outcome: replay };
        }
        const result = await read(sql);
        return result.status === 'found' ? result : { status: 'settled', outcome: result };
      });
    } catch (error) {
      if (!(error instanceof ConnectionLostError)) {
        throw error;
      }
    }
  }
  // Nothing was sent to be saved now. Whether an earlier attempt was saved is still not known.
  return { status: 'settled', outcome: { status: 'unavailable' } };
}
