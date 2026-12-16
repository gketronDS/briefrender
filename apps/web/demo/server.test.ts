import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { type DemoServerOptions, startDemoServer } from './server.ts';
import type { AddressInfo } from 'node:net';

async function withServer(mediaDir: string, fn: (base: string) => Promise<void>, opts: DemoServerOptions = {}) {
  const server = await startDemoServer({ port: 0, mediaDir, fault: null, ...opts });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try { await fn(base); } finally { server.close(); }
}

test('serves the scene page and its labeled example fixture', async () => {
  await withServer(await mkdtemp(join(tmpdir(), 'scene-')), async (base) => {
    const page = await fetch(`${base}/scene`);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /Preview example/);
    const sourcePage = await fetch(`${base}/app`);
    const source = new URL(sourcePage.url);
    assert.notEqual(source.origin, base);
    assert.equal(source.searchParams.get('scenePort'), new URL(base).port);
    const sourceDecision = await fetch(`${source.origin}/scene/demonstration-request`);
    assert.equal(sourceDecision.status, 404);
    const fixture = await (await fetch(`${base}/scene/example.json`)).json();
    assert.equal(fixture.provenance, 'fixture');
    assert.equal(fixture.renderedArtifact.generated, false);
  });
});

test('streams the sample video, including byte ranges', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'scene-'));
  await writeFile(join(dir, 'example.mp4'), Buffer.from('0123456789'));
  await withServer(dir, async (base) => {
    const full = await fetch(`${base}/media/example.mp4`);
    assert.equal(full.status, 200);
    assert.equal(full.headers.get('content-type'), 'video/mp4');
    const part = await fetch(`${base}/media/example.mp4`, { headers: { range: 'bytes=2-4' } });
    assert.equal(part.status, 206);
    assert.equal(await part.text(), '234');
  });
});

test('missing sample media is a 404, and only declared files are reachable', async () => {
  await withServer(await mkdtemp(join(tmpdir(), 'scene-')), async (base) => {
    const res = await fetch(`${base}/media/example.mp4`);
    assert.equal(res.status, 404);
    assert.notEqual(res.headers.get('content-type'), 'video/mp4');
    assert.equal((await fetch(`${base}/media/..%2Fserver.ts`)).status, 404);
    assert.equal((await fetch(`${base}/nope`)).status, 404);
  });
});

const tmp = () => mkdtemp(join(tmpdir(), 'scene-'));
const reset = (base: string, role: string) => fetch(`${base}/app/reset?role=${role}`, { method: 'POST' });
const observed = async (base: string) => (await fetch(`${base}/scene/observations`)).json();

test('a direct viewer request is denied by the server and recorded for that run', async () => {
  await withServer(await tmp(), async (base) => {
    const { run } = await (await reset(base, 'viewer')).json();
    assert.equal((await fetch(`${base}/app/settings`)).status, 403);
    const packet = await observed(base);
    assert.equal(packet.run.id, run.id);
    assert.equal(packet.observations.length, 1);
    const [obs] = packet.observations;
    assert.equal(obs.runId, run.id);
    assert.equal(obs.environment.actorRole, 'viewer');
    assert.deepEqual(obs.outcome.kind, 'observed');
    assert.equal(obs.outcome.response.status, 403);
  });
});

test('reset to editor clears the prior run, and editor is allowed', async () => {
  await withServer(await tmp(), async (base) => {
    await reset(base, 'viewer');
    await fetch(`${base}/app/settings`);
    const { run } = await (await reset(base, 'editor')).json();
    assert.equal((await observed(base)).observations.length, 0);
    const res = await fetch(`${base}/app/settings`);
    assert.equal(res.status, 200);
    assert.equal((await res.json()).allowed, true);
    const [obs] = (await observed(base)).observations;
    assert.equal(obs.runId, run.id);
    assert.equal(obs.outcome.response.status, 200);
  });
});

test('an injected app failure is recorded as failed, never as a result', async () => {
  await withServer(await tmp(), async (base) => {
    await reset(base, 'editor');
    assert.equal((await fetch(`${base}/app/settings`)).status, 500);
    const [obs] = (await observed(base)).observations;
    assert.deepEqual(obs.outcome, { kind: 'failed', reason: 'tool_error' });
  }, { fault: 'settings' });
});

test('observations cannot be posted, and nothing is recorded without a run', async () => {
  await withServer(await tmp(), async (base) => {
    assert.equal((await fetch(`${base}/app/settings`)).status, 409);
    const post = await fetch(`${base}/scene/observations`, { method: 'POST', body: '{"observations":[1]}' });
    assert.equal(post.status, 404);
    assert.equal((await reset(base, 'admin')).status, 400);
    assert.deepEqual(await observed(base), { run: null, observations: [] });
  });
});

async function readSelectedAttempts(base: string) {
  const response = await fetch(`${base}/scene/selected-observations`);
  return response.json();
}

function selectProbe(base: string, probe: { probeId: string; at: string }) {
  const query = new URLSearchParams({ probeId: probe.probeId, at: probe.at });
  return fetch(`${base}/scene/selected-observations?${query}`, { method: 'POST' });
}

test('selection keeps the original attempts across reset and replaces only the chosen role', async () => {
  await withServer(await tmp(), async (base) => {
    await reset(base, 'viewer');
    await fetch(`${base}/app/settings`);
    const viewerRun = await observed(base);
    const [viewerAttempt] = viewerRun.observations;
    assert.deepEqual(await readSelectedAttempts(base), []);
    const keepViewer = await selectProbe(base, viewerAttempt);
    assert.equal(keepViewer.status, 200);
    // A second click keeps the same record only once.
    await selectProbe(base, viewerAttempt);

    await reset(base, 'editor');
    const emptyEditorRun = await observed(base);
    assert.deepEqual(emptyEditorRun.observations, []);
    assert.deepEqual(await readSelectedAttempts(base), [viewerAttempt]);
    const previousRunSelection = await selectProbe(base, viewerAttempt);
    assert.equal(previousRunSelection.status, 409);

    await fetch(`${base}/app/settings`);
    await fetch(`${base}/app/settings`);
    const editorRun = await observed(base);
    const [firstEditorAttempt, secondEditorAttempt] = editorRun.observations;
    const staleSelection = await selectProbe(base, { ...firstEditorAttempt, at: 'stale' });
    assert.equal(staleSelection.status, 409);
    const fabricatedSelection = await selectProbe(base, { ...firstEditorAttempt, probeId: 'fabricated' });
    assert.equal(fabricatedSelection.status, 409);
    assert.deepEqual(await readSelectedAttempts(base), [viewerAttempt]);

    await selectProbe(base, firstEditorAttempt);
    assert.deepEqual(await readSelectedAttempts(base), [viewerAttempt, firstEditorAttempt]);
    await selectProbe(base, secondEditorAttempt);
    assert.deepEqual(await readSelectedAttempts(base), [viewerAttempt, secondEditorAttempt]);
  });
});

test('selecting a failed attempt preserves its failure through reset', async () => {
  await withServer(await tmp(), async (base) => {
    await reset(base, 'viewer');
    await fetch(`${base}/app/settings`);
    const viewerRun = await observed(base);
    const [failedAttempt] = viewerRun.observations;
    await selectProbe(base, failedAttempt);
    await reset(base, 'editor');
    assert.deepEqual(failedAttempt.outcome, { kind: 'failed', reason: 'tool_error' });
    assert.deepEqual(await readSelectedAttempts(base), [failedAttempt]);
  }, { fault: 'settings' });
});

test('prepare freezes the selected evidence until the creator prepares again', async () => {
  await withServer(await tmp(), async (base) => {
    const url = `${base}/scene/demonstration-request`;
    const previewUrl = new URL('/scene/claude-preview', base);
    const emptyPreview = await fetch(previewUrl);
    assert.equal(emptyPreview.status, 409);
    const prepare = () => fetch(url, { method: 'POST' });
    const submission = `${base}/scene/submission?hash=${'f'.repeat(64)}`;
    const crossOrigin = await fetch(submission, { method: 'POST', headers: { origin: 'https://example.org' } });
    assert.equal(crossOrigin.status, 403);
    const unprepared = await fetch(submission, { method: 'POST', headers: { origin: base } });
    assert.equal(unprepared.status, 409);
    const initial = await fetch(url);
    assert.equal(await initial.json(), null);
    await reset(base, 'viewer');
    await fetch(`${base}/app/settings`);
    const viewerRun = await observed(base);
    const [viewer] = viewerRun.observations;
    const missing = await prepare();
    assert.equal(missing.status, 409);

    await selectProbe(base, viewer);
    const viewerResponse = await prepare();
    assert.equal(viewerResponse.status, 200);
    const viewerRequest = await viewerResponse.json();
    const fixtureResponse = await fetch(`${base}/scene/example.json`);
    const fixture = await fixtureResponse.json();
    assert.equal(viewerRequest.assignment.goal, fixture.goal);
    assert.equal(viewerRequest.expectedResult, 'demonstration_design');
    const evidenceBytes = JSON.stringify([viewer]);
    const evidenceHash = createHash('sha256').update(evidenceBytes).digest('hex');
    assert.equal(viewerRequest.basis.evidence, `sha256:${evidenceHash}`);
    assert.deepEqual(viewerRequest.assignment.observations, [viewer]);

    await reset(base, 'editor');
    await fetch(`${base}/app/settings`);
    const editorRun = await observed(base);
    const [editor] = editorRun.observations;
    await selectProbe(base, editor);
    const stored = await fetch(url);
    assert.deepEqual(await stored.json(), viewerRequest);

    previewUrl.searchParams.set('requestId', viewerRequest.id);
    const previewResponse = await fetch(previewUrl);
    const preview = await previewResponse.json();
    assert.equal(previewResponse.status, 200);
    assert.equal(preview.batch.requests.length, 1);
    const [entry] = preview.batch.requests;
    assert.deepEqual(JSON.parse(entry.params.messages[0].content), viewerRequest);
    assert.equal(preview.trials[0].customId, entry.custom_id);
    assert.equal(preview.trials[0].requestId, viewerRequest.id);
    const inputTokens = Math.ceil(Buffer.byteLength(JSON.stringify(entry.params)) / 4);
    const expectedCost = inputTokens * 2 / 1_000_000 + 2000 * (10 / 1_000_000);
    assert.equal(preview.estimate.totalUsd, expectedCost);

    const comparisonResponse = await prepare();
    const comparison = await comparisonResponse.json();
    assert.deepEqual(comparison.assignment.observations, [viewer, editor]);
    assert.equal(comparison.basis.brief, viewerRequest.basis.brief);
    assert.notEqual(comparison.basis.evidence, viewerRequest.basis.evidence);
    assert.notEqual(comparison.id, viewerRequest.id);
    const stalePreview = await fetch(previewUrl);
    assert.equal(stalePreview.status, 409);
  });
});

test('a creator goal starts a Director thread whose frozen request drives the Claude preview', async () => {
  await withServer(await tmp(), async (base) => {
    const threadUrl = `${base}/scene/director/thread`;
    const start = (body: string, origin = base) =>
      fetch(threadUrl, { method: 'POST', body, headers: { origin, 'content-type': 'application/json' } });
    const goal = 'Show a new teammate why settings are locked for viewers.';
    assert.equal(await (await fetch(threadUrl)).json(), null);
    assert.equal((await start(JSON.stringify({ goal }), 'https://example.org')).status, 403);
    for (const body of ['not json', JSON.stringify({ goal: 7 }), JSON.stringify({ goal: 'g'.repeat(5000) })]) {
      assert.equal((await start(body)).status, 400);
    }
    assert.equal((await start(JSON.stringify({ goal: ' ' }))).status, 400);
    assert.equal((await start(JSON.stringify({ goal }))).status, 409); // nothing kept yet
    assert.equal(await (await fetch(threadUrl)).json(), null);

    await reset(base, 'viewer');
    await fetch(`${base}/app/settings`);
    const [viewer] = (await observed(base)).observations;
    await selectProbe(base, viewer);
    const started = await start(JSON.stringify({ goal }));
    assert.equal(started.status, 200);
    const view = await started.json();
    const [revision] = view.revisions;
    assert.equal(revision.request.assignment.goal, goal);
    assert.deepEqual(revision.request.assignment.observations, [viewer]);
    assert.deepEqual(view.waitingFor, { kind: 'decision', revision: 1, requestId: revision.request.id });

    // Keeping another attempt later must not change the frozen request.
    await reset(base, 'editor');
    await fetch(`${base}/app/settings`);
    const [editor] = (await observed(base)).observations;
    await selectProbe(base, editor);
    assert.deepEqual(await (await fetch(threadUrl)).json(), view);
    assert.deepEqual(await (await fetch(`${base}/scene/demonstration-request`)).json(), revision.request);
    const preview = await fetch(`${base}/scene/claude-preview?requestId=${encodeURIComponent(revision.request.id)}`);
    assert.equal(preview.status, 200);
    const [entry] = (await preview.json()).batch.requests;
    assert.deepEqual(JSON.parse(entry.params.messages[0].content), revision.request);
  });
});
