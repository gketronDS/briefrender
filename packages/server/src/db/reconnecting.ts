// Runs database work again when the connection is lost. Only for work that gives the same result
// when it is done twice: after a lost COMMIT the first try may have been saved.
import { WAITS_BEFORE_ATTEMPTS_MS, waitBeforeAttempt } from './attempts.ts';
import { ConnectionLostError, StatementRefusedError } from './database.ts';

// Throws the last ConnectionLostError when every try has failed.
export function withReconnects<T>(work: () => Promise<T>): Promise<T> {
  return repeatWhile((error) => error instanceof ConnectionLostError, WAITS_BEFORE_ATTEMPTS_MS, work);
}

// For work that must not be lost: also tries again when the database answers, but cannot do it now.
export function withPatience<T>(waitsMs: readonly number[], work: () => Promise<T>): Promise<T> {
  return repeatWhile((error) => error instanceof ConnectionLostError || isPassing(error), waitsMs, work);
}

// Another change got in the way (40), no space or connections (53), a lock is held (55), or it was
// stopped or took too long (57).
function isPassing(error: unknown): boolean {
  return error instanceof StatementRefusedError && ['40', '53', '55', '57'].includes(error.code.slice(0, 2));
}

async function repeatWhile<T>(isWorthAnother: (error: unknown) => boolean, waitsMs: readonly number[], work: () => Promise<T>): Promise<T> {
  let lastError: unknown = null;
  for (const waitMs of waitsMs) {
    await waitBeforeAttempt(waitMs);
    try {
      return await work();
    } catch (error) {
      if (!isWorthAnother(error)) {
        throw error;
      }
      lastError = error;
    }
  }
  throw lastError;
}
