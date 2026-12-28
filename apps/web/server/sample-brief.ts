// The brief behind "Try the sample".
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { readBrief } from '../../../packages/contracts/src/brief.ts';

const FILE_NAME = 'week-of-pull-requests.brief.json';
const SAMPLE_PATH = fileURLToPath(new URL(`../../media-executor/src/brief-deck/samples/${FILE_NAME}`, import.meta.url));

export interface SampleBrief {
  fileName: string;
  title: string;
  bytes: Uint8Array;
}

export async function loadSampleBrief(): Promise<SampleBrief> {
  const bytes = await readFile(SAMPLE_PATH);
  const reading = readBrief(bytes);
  if (reading.status === 'refused') {
    throw new Error('The sample brief of this program is not a brief.');
  }
  return { fileName: FILE_NAME, title: reading.brief.title, bytes };
}
