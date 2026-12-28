// Copies a dataset into the owner's own Langfuse server, one item per case. The addresses and
// field names are those of @langfuse/core 6.2.0 (its `datasets` and `datasetItems`); compare them
// when that package is updated.
//
// Tested against a fake server on this machine only, never against a real Langfuse.
import type { CreateDatasetItemRequest, CreateDatasetRequest } from '@langfuse/core';
import { LangfuseRequestError, requestLangfuse, requireField } from '../gateway/langfuse-request.ts';
import type { LangfuseSettings } from '../gateway/langfuse-setup.ts';
import type { EvaluationCase } from './case-schema.ts';
import type { Dataset } from './load-dataset.ts';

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

export async function pushDataset(dataset: Dataset, settings: LangfuseSettings, fetchFunction: typeof fetch): Promise<PushOutcome> {
  const { id, description } = dataset.manifest;
  let pushedCount = 0;
  try {
    await makeDatasetUnlessThere({ name: id, description }, settings, fetchFunction);
    for (const evaluationCase of dataset.cases) {
      const item = datasetItem(id, evaluationCase);
      const answer = await requestLangfuse('POST', '/api/public/dataset-items', item, settings, fetchFunction);
      requireField(answer, 'id', item.id, settings);
      pushedCount += 1;
    }
    return { status: 'pushed', count: pushedCount };
  } catch (error) {
    if (error instanceof LangfuseRequestError) {
      return { status: 'failed', pushedCount, message: error.message };
    }
    throw error;
  }
}

// Whether making a dataset a second time is allowed is not said in the library, so it is
// looked up first. A dataset that is there keeps the description it was made with.
export async function makeDatasetUnlessThere(request: CreateDatasetRequest, settings: LangfuseSettings, fetchFunction: typeof fetch): Promise<unknown> {
  const path = `/api/public/v2/datasets/${encodeURIComponent(request.name)}`;
  const existing = await requestLangfuse('GET', path, undefined, settings, fetchFunction);
  const dataset = existing ?? (await requestLangfuse('POST', '/api/public/v2/datasets', request, settings, fetchFunction));
  requireField(dataset, 'name', request.name, settings);
  return dataset;
}
