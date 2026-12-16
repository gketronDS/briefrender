// Checks the loopback stand-in against the real submit and collect code, without a scene server.
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { prepareDemonstrationDecision, type DemonstrationDecisionRequest } from './decision.ts';
import { collectSubmission, submitApproved } from './live-batch.ts';
import { buildBatchPreview } from './message-batch.ts';
import { startProviderStandIn } from './provider-stand-in.ts';
import { attempt } from './test-attempts.ts';

// live-batch.ts opens `.scene-batches.sqlite` in the working directory on every submit and
// collect, so move into a fresh directory first to keep receipts out of the repository.
process.chdir(await mkdtemp(join(tmpdir(), 'fac-103-stand-in-')));
process.env.ANTHROPIC_API_KEY = 'offline-placeholder';

// Scripted stand-in decision: one case that cites the first kept observation.
function decide(request: DemonstrationDecisionRequest) {
  const [firstObservation] = request.assignment.observations;
  const viewerCase = {
    id: 'viewer', purpose: 'Show the access limit', setup: 'Viewer role',
    actionOrChange: 'Open workspace settings', resultToShow: 'Access denied', dataOrigin: 'observed',
    material: { kind: 'available', evidence: [firstObservation.probeId] },
  };
  const design = { basis: request.basis, cases: [viewerCase], relations: [], qualifications: [], omissions: [] };
  return { kind: 'proposal', evidenceRefs: [firstObservation.probeId], payload: { kind: 'demonstration_design', design } };
}

test('the stand-in answers the real submit and collect code with the scripted, validated reply', async () => {
  const provider = await startProviderStandIn(decide);
  try {
    // The SDK reads the base URL when submitApproved and collectSubmission construct their clients.
    process.env.ANTHROPIC_BASE_URL = provider.origin;
    const request = prepareDemonstrationDecision([attempt('viewer', 1)], 'Show the viewer boundary.');
    assert.ok(request);
    const preview = await buildBatchPreview({ workspace: request }, 1);
    await submitApproved(request, preview);
    const state = await collectSubmission(preview.trials[0].paramsHash);

    // The preview may hold values JSON drops (such as undefined), so compare its wire form.
    const sentBatch = JSON.parse(JSON.stringify(preview.batch));
    assert.deepEqual(provider.batchPosts, [sentBatch]);
    assert.equal(state.summary, 'Validated: proposal');
    assert.equal(state.model, 'provider-stand-in');
    assert.equal(state.done, true);

    const unknown = await fetch(`${provider.origin}/v1/models`);
    assert.equal(unknown.status, 404);
  } finally {
    await provider.close();
  }
});

test('the stand-in answers a malformed batch and a failing script without stopping', async () => {
  const failingDecide = () => {
    throw new Error('scripted failure');
  };
  const provider = await startProviderStandIn(failingDecide);
  try {
    const batchesUrl = `${provider.origin}/v1/messages/batches`;
    const notJson = await fetch(batchesUrl, { method: 'POST', body: 'not json' });
    assert.equal(notJson.status, 400);
    const missingRequests = await fetch(batchesUrl, { method: 'POST', body: '{}' });
    assert.equal(missingRequests.status, 400);

    const wellFormed = {
      requests: [{ custom_id: 'trial-1', params: { messages: [{ content: JSON.stringify({ any: 'object' }) }] } }],
    };
    const created = await fetch(batchesUrl, { method: 'POST', body: JSON.stringify(wellFormed) });
    assert.equal(created.status, 200);
    const { id } = await created.json();
    const results = await fetch(`${batchesUrl}/${id}/results`);
    assert.equal(results.status, 500);

    // Still answering after all of the above shows the process did not stop.
    const unknown = await fetch(`${provider.origin}/v1/models`);
    assert.equal(unknown.status, 404);
  } finally {
    await provider.close();
  }
});
