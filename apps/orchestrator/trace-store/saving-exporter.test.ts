// A traced run through the real Langfuse span processor, saved to a folder.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { createFreeStandInGateway } from '../director/free-stand-in.ts';
import { startLangfuseRun } from '../gateway/langfuse-run.ts';
import { createFolderStore } from './folder-store.ts';
import { createSavingExporter } from './saving-exporter.ts';
import { isTraceFileName } from './trace-store.ts';
import type { TraceStore } from './trace-store.ts';

const scratch = await mkdtemp(join(tmpdir(), 'briefrender-saving-exporter-test-'));
after(() => rm(scratch, { recursive: true, force: true }));

// As the plan command will do it: the store's address stands where the server's would, and
// there are no keys, because nothing is sent to Langfuse from here.
async function traceOneRequest(store: TraceStore): Promise<string | null> {
  const settings = { baseUrl: store.address, publicKey: '', secretKey: '', includeContent: false };
  const run = startLangfuseRun(settings, createSavingExporter(store));
  await run.traceGateway(createFreeStandInGateway()).sendText({ stage: 'annotate', label: 'el_1_2', model: 'claude-sonnet-5-5', maxTokens: 10, prompt: 'x' });
  return run.finish();
}

test('a run is saved as OTLP JSON with its own times, and no server or key is needed', async () => {
  const folder = join(scratch, 'traces');
  const before = BigInt(Date.now()) * 1_000_000n;
  assert.equal(await traceOneRequest(createFolderStore(folder)), null);
  const later = BigInt(Date.now() + 1) * 1_000_000n;

  const [name = '', ...others] = await readdir(folder);
  assert.ok(isTraceFileName(name));
  assert.deepEqual(others, []);
  const { resourceSpans } = JSON.parse(await readFile(join(folder, name), 'utf8'));
  const span = resourceSpans[0].scopeSpans[0].spans[0];
  assert.equal(span.name, 'briefrender.annotate');
  const [start, end] = [BigInt(span.startTimeUnixNano), BigInt(span.endTimeUnixNano)];
  assert.ok(before <= start && start <= end && end <= later);
});

test('a save that fails is reported by the line about lost records', async () => {
  const notAFolder = join(scratch, 'file');
  await writeFile(notAFolder, '');
  assert.equal(
    await traceOneRequest(createFolderStore(notAFolder)),
    `The trace of this run could not be sent to ${notAFolder} (the batch could not be delivered). The run itself is not affected.`,
  );
});
