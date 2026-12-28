// Tells the person when the database keeps them waiting. A server that stops answering is given
// up only after about 35 seconds, and a save asks three times: without a word that looks frozen.
import { ConnectionLostError } from '../../../packages/server/src/db/database.ts';
import type { Database } from '../../../packages/server/src/db/database.ts';

// The same database. `sayWaiting` is called once, when no answer has come for `silenceMs`.
export function noticingSilence(database: Database, sayWaiting: () => void, silenceMs: number): Database {
  let timer: NodeJS.Timeout | null = null;
  let wasSaid = false;
  const startWaiting = () => {
    // A request that is sent again after a lost connection belongs to the same silence.
    if (wasSaid || timer !== null) {
      return;
    }
    timer = setTimeout(() => {
      wasSaid = true;
      sayWaiting();
    }, silenceMs);
  };
  const stopWaiting = () => {
    clearTimeout(timer ?? undefined);
    timer = null;
  };
  const watched = async <T>(request: () => Promise<T>): Promise<T> => {
    startWaiting();
    try {
      const answer = await request();
      stopWaiting();
      return answer;
    } catch (error) {
      if (!(error instanceof ConnectionLostError)) {
        stopWaiting();
      }
      throw error;
    }
  };
  return {
    write: (work) => watched(() => database.write(work)),
    readSnapshot: (work) => watched(() => database.readSnapshot(work)),
    close: () => {
      stopWaiting();
      return database.close();
    },
  };
}
