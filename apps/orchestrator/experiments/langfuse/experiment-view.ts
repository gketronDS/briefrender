// What Langfuse's own view of experiments needs: a dataset with an item per case, and for each
// attempt one observation that says which experiment and which item its trace belongs to.
//
// Since version 4 Langfuse builds that view from the attributes of observations, and it expects each
// item once per experiment. So every repeat of a run is an experiment of its own there. The traces
// exist already and cannot be changed, so the observation is added to them, without a parent because
// Langfuse asks for the root of a trace. See https://langfuse.com/integrations/native/opentelemetry/experiments
import { LangfuseOtelSpanAttributes as ATTRIBUTE } from '@langfuse/core';
import type { CreateDatasetItemRequest } from '@langfuse/core';
import { experimentAttributes } from '../../gateway/langfuse-run.ts';
import type { RunRecord } from '../run-record.ts';
import { ENVIRONMENT } from './attempt-scores.ts';
import { stableId } from './run-results.ts';
import type { RunCase, TracedAttempt } from './run-results.ts';

export function datasetName(experimentId: string): string {
  return `briefrender-experiment-${experimentId}`;
}

// An id may be used only once in a whole Langfuse project, so it names the experiment too.
function itemId(experimentId: string, { id, version, sha256 }: RunCase): string {
  return stableId(32, 'item', experimentId, id, version, sha256);
}

function caseFacts({ id, version, sha256 }: RunCase) {
  return { case_id: id, case_version: version, case_sha256: sha256 };
}

export function caseItem(experimentId: string, runCase: RunCase): CreateDatasetItemRequest {
  const { family, split } = runCase;
  return { datasetName: datasetName(experimentId), id: itemId(experimentId, runCase), input: caseFacts(runCase), metadata: { family, split } };
}

export function experimentName({ run_id, variant, kind, version_tested }: RunRecord, attempt: number): string {
  const changed = version_tested.uncommitted_changes === null ? '' : '-changed';
  return `${kind} ${variant} ${version_tested.commit.slice(0, 12)}${changed} attempt ${attempt} (run ${run_id.slice(0, 8)})`;
}

// The body of one OpenTelemetry request.
export function linkRequest(record: RunRecord, datasetId: string, attempts: { attempt: TracedAttempt; runCase: RunCase }[]): object {
  const spans = attempts.map(({ attempt, runCase }) => linkSpan(record, datasetId, attempt, runCase));
  const resource = { attributes: otlpAttributes({ 'service.name': 'briefrender' }) };
  return { resourceSpans: [{ resource, scopeSpans: [{ scope: { name: 'briefrender-experiment' }, spans }] }] };
}

function linkSpan(record: RunRecord, datasetId: string, { case_id, attempt, trace_id, status }: TracedAttempt, runCase: RunCase): object {
  const { run_id, experiment_id, variant, kind, version_tested, finished_at } = record;
  const spanId = stableId(16, 'link', run_id, case_id, attempt);
  // Langfuse replaces an observation only when its start time is the same too. It has no length,
  // because the record does not say when an attempt began.
  const time = `${BigInt(Date.parse(finished_at)) * 1_000_000n}`;
  const aboutRun = { run_id, variant, kind, commit: version_tested.commit, has_uncommitted_changes: version_tested.uncommitted_changes !== null, attempt };
  const attributes = {
    ...experimentAttributes({ experiment_id, variant, ...caseFacts(runCase), attempt, kind }),
    [ATTRIBUTE.TRACE_NAME]: 'briefrender.plan',
    [ATTRIBUTE.TRACE_SESSION_ID]: experiment_id,
    [ATTRIBUTE.TRACE_COMPAT_SESSION_ID]: experiment_id,
    [ATTRIBUTE.ENVIRONMENT]: ENVIRONMENT[kind],
    [ATTRIBUTE.OBSERVATION_TYPE]: 'span',
    [ATTRIBUTE.OBSERVATION_INPUT]: JSON.stringify({ ...caseFacts(runCase), attempt }),
    [ATTRIBUTE.OBSERVATION_OUTPUT]: JSON.stringify({ status }),
    [ATTRIBUTE.EXPERIMENT_ID]: stableId(16, 'experiment', run_id, attempt),
    [ATTRIBUTE.EXPERIMENT_NAME]: experimentName(record, attempt),
    [ATTRIBUTE.EXPERIMENT_METADATA]: JSON.stringify(aboutRun),
    [ATTRIBUTE.EXPERIMENT_DATASET_ID]: datasetId,
    [ATTRIBUTE.EXPERIMENT_ITEM_ID]: itemId(experiment_id, runCase),
    [ATTRIBUTE.EXPERIMENT_ITEM_ROOT_OBSERVATION_ID]: spanId,
  };
  return { traceId: trace_id, spanId, name: 'briefrender.experiment_item', kind: 1, startTimeUnixNano: time, endTimeUnixNano: time, attributes: otlpAttributes(attributes) };
}

function otlpAttributes(attributes: Record<string, string>): object[] {
  return Object.entries(attributes).map(([key, stringValue]) => ({ key, value: { stringValue } }));
}
