// Copies a dataset into the owner's own Langfuse server, one item per case. The addresses and
// field names are those of @langfuse/core 6.2.0 (its `datasets` and `datasetItems`); compare them
// when that package is updated. The requests are made here and not by its client, which would
// follow a redirect with the dataset's text and try a failed request again.
//
// Tested against a fake server on this machine only, never against a real Langfuse.
import type { CreateDatasetItemRequest, CreateDatasetRequest } from '@langfuse/core';
import type { LangfuseSettings } from '../gateway/langfuse-setup.ts';
import { readBoundedText } from '../sources/github/read-body.ts';
import type { EvaluationCase } from './case-schema.ts';
import type { Dataset } from './load-dataset.ts';

const REQUEST_TIMEOUT_MS = 15_000;
// The server answers with the item it stored, so an answer can be as large as a case.
const MAX_ANSWER_BYTES = 4_000_000;

export type PushOutcome =
  | { status: 'pushed'; count: number }
  // `pushedCount` cases arrived before the failure. Pushing again is safe.
  | { status: 'failed'; pushedCount: number; message: string };

// Langfuse writes an item over when its id is already there, and an id may be used only once in a
// whole project. So the id names the dataset too, and it never changes with the case's version.
export function datasetItem(datasetId: string, evaluationCase: EvaluationCase): CreateDatasetItemRequest {
  const { id, title, intended_viewer, takeaway, brief, expected, split, family, difficulty, purpose, tags, version } = evaluationCase;
  return {
    datasetName: datasetId,
    id: `${datasetId}:${id}`,
    input: { brief, request: { title, intended_viewer, takeaway } },
    expectedOutput: expected,
    metadata: { split, family, difficulty, purpose, tags, version },
  };
}

// A sentence that can be shown: it never holds a key or anything the server wrote.
class PushError extends Error {}

export async function pushDataset(dataset: Dataset, settings: LangfuseSettings, fetchFunction: typeof fetch): Promise<PushOutcome> {
  const { id, description } = dataset.manifest;
  let pushedCount = 0;
  try {
    await makeDatasetUnlessThere({ name: id, description }, settings, fetchFunction);
    for (const evaluationCase of dataset.cases) {
      const item = datasetItem(id, evaluationCase);
      const answer = await send('POST', '/api/public/dataset-items', item, settings, fetchFunction);
      requireField(answer, 'id', item.id, settings);
      pushedCount += 1;
    }
    return { status: 'pushed', count: pushedCount };
  } catch (error) {
    if (error instanceof PushError) {
      return { status: 'failed', pushedCount, message: error.message };
    }
    throw error;
  }
}

// Whether making a dataset a second time is allowed is not said in the library, so it is
// looked up first. A dataset that is there keeps the description it was made with.
async function makeDatasetUnlessThere(request: CreateDatasetRequest, settings: LangfuseSettings, fetchFunction: typeof fetch): Promise<void> {
  const path = `/api/public/v2/datasets/${encodeURIComponent(request.name)}`;
  const existing = await send('GET', path, undefined, settings, fetchFunction);
  const dataset = existing ?? (await send('POST', '/api/public/v2/datasets', request, settings, fetchFunction));
  requireField(dataset, 'name', request.name, settings);
}

// The server's JSON answer, or null when it answered that there is no such thing (404).
async function send(method: 'GET' | 'POST', path: string, body: unknown, settings: LangfuseSettings, fetchFunction: typeof fetch): Promise<unknown> {
  const { baseUrl, publicKey, secretKey } = settings;
  const keyPair = Buffer.from(`${publicKey}:${secretKey}`).toString('base64');
  let response: Response;
  try {
    response = await fetchFunction(`${baseUrl}${path}`, {
      method,
      headers: { Authorization: `Basic ${keyPair}`, 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      // A redirect is an answer like any other here, and never followed.
      redirect: 'manual',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch {
    throw new PushError(`The Langfuse server at ${baseUrl} could not be reached.`);
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    if (response.status === 404 && method === 'GET') {
      return null;
    }
    const isAboutKeys = response.status === 401 || response.status === 403;
    const reason = isAboutKeys ? `did not accept the keys (HTTP ${response.status})` : `answered with HTTP ${response.status}`;
    throw new PushError(`The Langfuse server at ${baseUrl} ${reason}.`);
  }
  try {
    return JSON.parse(await readBoundedText(response, MAX_ANSWER_BYTES));
  } catch {
    throw notLangfuse(baseUrl);
  }
}

// Another program on that address may also answer with status 200, so the answer must name what
// was sent.
function requireField(answer: unknown, field: 'id' | 'name', expected: string | undefined, settings: LangfuseSettings): void {
  const isExpected = typeof answer === 'object' && answer !== null && (answer as Record<string, unknown>)[field] === expected;
  if (!isExpected) {
    throw notLangfuse(settings.baseUrl);
  }
}

function notLangfuse(baseUrl: string): PushError {
  return new PushError(`What ${baseUrl} sent back is not the answer of a Langfuse server.`);
}
