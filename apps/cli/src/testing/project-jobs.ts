// Job folders and services for tests of the `project` commands.
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ConnectionLostError } from '../../../../packages/server/src/db/database.ts';
import type { Database } from '../../../../packages/server/src/db/database.ts';
import type { ProjectServices } from '../../../../packages/server/src/projects/project-services.ts';
import { writeOriginal } from '../../../../packages/server/src/testing/sample-project.ts';
import { sampleVoice } from '../../../../packages/server/src/testing/sample-voice.ts';
import { writeMarkerJob } from '../../../media-executor/src/testing/marker-job.ts';

type Json = Record<string, unknown>;

export async function changeJson(path: string, change: (json: Json) => void): Promise<void> {
  const json = JSON.parse(await readFile(path, 'utf8')) as Json;
  change(json);
  await writeFile(path, JSON.stringify(json, null, 2) + '\n');
}

export function changePlan(folder: string, outline: string): Promise<void> {
  return changeJson(join(folder, 'plan.json'), (plan) => { plan.outline = outline; });
}

// The marker job as if it was read from a PowerPoint file. Returns the path of that file.
export async function writePptxJob(folder: string): Promise<string> {
  await writeMarkerJob(folder);
  const { original, source } = await writeOriginal(folder, 'talk.pptx');
  await changeJson(join(folder, 'deck.json'), (deck) => { deck.source = source; });
  // As the plan command writes it.
  await changeJson(join(folder, 'plan.json'), (plan) => { plan.fact_check = null; });
  return original.sourcePath;
}

// Gives the folder a paid voice of this speaker: voice.json, one clip and its word times.
export async function changeVoice(folder: string, speaker: string): Promise<void> {
  const { voiceText } = await sampleVoice(folder, speaker);
  await writeFile(join(folder, 'voice.json'), voiceText);
}

const lost = (commitWasSent: boolean) => async (): Promise<never> => { throw new ConnectionLostError('lost', commitWasSent); };

export function withDatabase(services: ProjectServices, changes: Partial<Database>): ProjectServices {
  return { ...services, database: { ...services.database, ...changes } };
}

export function unreachable(services: ProjectServices): ProjectServices {
  return withDatabase(services, { write: lost(false), readSnapshot: lost(false) });
}

// Every write is really saved, and no answer to it ever arrives.
export function losingAnswers(services: ProjectServices): ProjectServices {
  const write: Database['write'] = async (work) => {
    await services.database.write(work);
    return lost(true)();
  };
  return withDatabase(services, { write });
}
