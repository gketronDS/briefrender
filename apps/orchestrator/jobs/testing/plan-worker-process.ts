// One worker as a program of its own, so that a test can kill it: does one plan job and ends.
// Arguments: the test database, the folder of stored files, the address of the fake model server,
// and 'die-before-saving' to end the program by force when all answers are there.
import { randomUUID } from 'node:crypto';
import { openPgDatabase } from '../../../../packages/server/src/db/pg-database.ts';
import { runNextJob } from '../../../../packages/server/src/jobs/worker.ts';
import { openFolderObjectStore } from '../../../../packages/server/src/objects/folder-object-store.ts';
import type { ProjectServices } from '../../../../packages/server/src/projects/project-services.ts';
import { createAnthropicGateway } from '../../gateway/anthropic-gateway.ts';
import { PLAN_JOB, planJobHandler } from '../plan-job.ts';

const [databaseUrl, objectsFolder, modelUrl, mode] = process.argv.slice(2);
// Without this a wrong argument would send the requests to the real service.
if (!modelUrl?.startsWith('http://127.0.0.1:')) {
  throw new Error('This program talks to a fake model server on this computer only.');
}

const database = openPgDatabase(databaseUrl);
const services: ProjectServices = {
  database,
  objects: openFolderObjectStore(objectsFolder),
  clock: { now: () => new Date() },
  ids: { newId: mode === 'die-before-saving' ? dieInsteadOfNamingTheVersion : randomUUID },
};

// The id of the new version is made just before it is saved. SIGKILL cannot be caught: nothing
// after it runs, as in a power cut.
function dieInsteadOfNamingTheVersion(): never {
  process.kill(process.pid, 'SIGKILL');
  for (;;); // The signal may take a moment to arrive.
}

const openGateway = () => createAnthropicGateway({ apiKey: 'test-key-not-real', fetch, baseURL: modelUrl });
const handlers = { [PLAN_JOB]: planJobHandler(services, openGateway) };
await runNextJob({ database, handlers, stop: new AbortController().signal, log: (line) => console.log(line) });
await database.close();
