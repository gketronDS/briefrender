// Runs database work again when the connection is lost. Only for work that gives the same result
// when it is done twice: after a lost COMMIT the first try may have been saved.
import { WAITS_BEFORE_ATTEMPTS_MS, waitBeforeAttempt } from './attempts.ts';
import { ConnectionLostError } from './database.ts';

// Throws the last ConnectionLostError when every try has failed.
export async function withReconnects<T>(work: () => Promise<T>, waitsMs: readonly number[] = WAITS_BEFORE_ATTEMPTS_MS): Promise<T> {
  let lastLoss: ConnectionLostError | null = null;
  for (const waitMs of waitsMs) {
    await waitBeforeAttempt(waitMs);
    try {
      return await work();
    } catch (error) {
      if (!(error instanceof ConnectionLostError)) {
        throw error;
      }
      lastLoss = error;
    }
  }
  throw lastLoss;
}
