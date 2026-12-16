// Round trip from a Director thread through the paid path and back, against loopback stand-ins only.
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { startSettingsApp } from '../../settings-demo/server.ts';
import type { DemonstrationDecisionRequest } from './decision.ts';
import { startProviderStandIn } from './provider-stand-in.ts';
import { startDemoServer } from './server.ts';

// live-batch.ts opens `.scene-batches.sqlite` in the working directory on every submit and
// collect, so move into a fresh directory before any approval to keep receipts out of the repo.
const workDirectory = await mkdtemp(join(tmpdir(), 'fac-103-roundtrip-'));
process.chdir(workDirectory);

// Scripted stand-in decision: one case per observed attempt, compared when there are two.
function decide(request: DemonstrationDecisionRequest) {
  const observedAttempts = request.assignment.observations.filter((attempt) => attempt.outcome?.kind === 'observed');
  const cases = observedAttempts.map((attempt) => ({
    id: attempt.environment.actorRole,
    purpose: 'Show what this role can open',
    setup: `Signed in as ${attempt.environment.actorRole}`,
    actionOrChange: 'Open workspace settings',
    resultToShow: 'The settings response for this role',
    dataOrigin: 'observed',
    material: { kind: 'available', evidence: [attempt.probeId] },
  }));
  const relations = [];
  if (cases.length === 2) {
    relations.push({
      kind: 'compare', cases: cases.map((entry) => entry.id), sharedConditions: ['Same workspace'],
      relevantDifference: 'The actor role', relationshipToExplain: 'Access follows the role',
    });
  }
  const design = { basis: request.basis, cases, relations, qualifications: [], omissions: [] };
  const evidenceRefs = observedAttempts.map((attempt) => attempt.probeId);
  return { kind: 'proposal', evidenceRefs, payload: { kind: 'demonstration_design', design } };
}

// The SDK reads these when submitApproved and collectSubmission construct their clients.
const provider = await startProviderStandIn(decide);
process.env.ANTHROPIC_API_KEY = 'offline-placeholder';
process.env.ANTHROPIC_BASE_URL = provider.origin;

// The scene reads a source it does not own, as in the one-command demo with DEMO_SOURCE_PORT.
const source = await startSettingsApp(0);
const sourceOrigin = `http://127.0.0.1:${(source.address() as AddressInfo).port}`;
const sourcePort = (source.address() as AddressInfo).port;
const mediaDir = await mkdtemp(join(tmpdir(), 'fac-103-media-'));
const scene: Server = await startDemoServer({ port: 0, mediaDir, fault: null, sourcePort });
const base = `http://127.0.0.1:${(scene.address() as AddressInfo).port}`;

after(async () => {
  scene.close();
  source.close();
  await provider.close();
});

async function getJson(path: string) {
  const response = await fetch(base + path);
  return response.json();
}

function postJson(path: string, body: unknown) {
  const headers = { origin: base, 'content-type': 'application/json' };
  return fetch(base + path, { method: 'POST', headers, body: JSON.stringify(body) });
}

// Runs one attempt as `role` on the source and keeps it on the scene.
async function keep(role: string) {
  await fetch(`${sourceOrigin}/app/reset?role=${role}`, { method: 'POST' });
  await fetch(`${sourceOrigin}/app/settings`);
  const packet = await getJson('/scene/observations');
  const [attempt] = packet.observations;
  const query = new URLSearchParams({ probeId: attempt.probeId, at: attempt.at });
  const kept = await fetch(`${base}/scene/selected-observations?${query}`, { method: 'POST' });
  assert.equal(kept.status, 200);
}

async function startThread(goal: string) {
  const response = await postJson('/scene/director/thread', { goal });
  assert.equal(response.status, 200);
  return response.json();
}

// Reads the preview, approves it as the scene page would, then collects the batch once.
async function approveAndCollect(requestId: string) {
  const preview = await getJson(`/scene/claude-preview?requestId=${requestId}`);
  const hash: string = preview.trials[0].paramsHash;
  const approval = await postJson(`/scene/submission?hash=${hash}`, {});
  assert.equal(approval.status, 200);
  const collected = await getJson(`/scene/submission?hash=${hash}`);
  return { hash, preview, collected };
}

test('an approved request returns a validated recommendation to the waiting thread', async () => {
  await keep('viewer');
  await keep('editor');
  const view = await startThread('Compare what viewers and editors can open.');
  const postsBefore = provider.batchPosts.length;
  const { hash, preview, collected } = await approveAndCollect(view.revisions[0].request.id);
  assert.equal(provider.batchPosts.length, postsBefore + 1);
  assert.deepEqual(provider.batchPosts.at(-1), preview.batch);
  assert.equal(collected.summary, 'Validated: proposal');
  assert.equal(collected.model, 'provider-stand-in');

  const decided = await getJson('/scene/director/thread');
  const [revision] = decided.revisions;
  assert.equal(revision.outcome.summary, 'Validated: proposal');
  assert.deepEqual(revision.outcome.result.payload.design.cases.map((entry: { id: string }) => entry.id), ['viewer', 'editor']);
  assert.equal(decided.waitingFor.kind, 'creator');

  // The page polls every 30 seconds; a second collection must not change the thread.
  await getJson(`/scene/submission?hash=${hash}`);
  assert.deepEqual(await getJson('/scene/director/thread'), decided);
  assert.equal(provider.batchPosts.length, postsBefore + 1);
});
