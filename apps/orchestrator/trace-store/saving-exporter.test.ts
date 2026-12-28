// A traced run through the real Langfuse span processor, saved to a folder.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { createFreeStandInGateway } from '../director/free-stand-in.ts';
import { startLangfuseRun } from '../gateway/langfuse-run.ts';
import { createFolderStore } from './folder-store.ts';
import { openTraceStore } from './store-location.ts';
import { startFakeS3 } from './testing/fake-s3.ts';
import { isTraceFileName } from './trace-store.ts';
import type { TraceStore } from './trace-store.ts';

const scratch = await mkdtemp(join(tmpdir(), 'briefrender-saving-exporter-test-'));
after(() => rm(scratch, { recursive: true, force: true }));

async function traceOneRequest(store: TraceStore): Promise<string | null> {
  const run = startLangfuseRun({ kind: 'save', store, includeContent: false });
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

test('a save that fails is reported with its reason in the line about lost records', async () => {
  const notAFolder = join(scratch, 'file');
  await writeFile(notAFolder, '');
  assert.equal(
    await traceOneRequest(createFolderStore(notAFolder)),
    `The trace of this run could not be saved. Cannot write to the trace folder ${notAFolder} (EEXIST). The run itself is not affected.`,
  );
});

test('an expired sign-in and a storage that is not there are told apart, without a key', async (t) => {
  const credentialsFile = join(scratch, 'credentials');
  await writeFile(credentialsFile, '[default]\naws_access_key_id = old-key\naws_secret_access_key = not-real\n');
  for (const name of Object.keys(process.env).filter((variable) => variable.startsWith('AWS_'))) {
    delete process.env[name];
  }
  Object.assign(process.env, { AWS_SHARED_CREDENTIALS_FILE: credentialsFile, AWS_CONFIG_FILE: join(scratch, 'config'), AWS_EC2_METADATA_DISABLED: 'true' });
  const fake = await startFakeS3(t);
  fake.expiredKeyIds.add('old-key');
  const storeAt = (endpoint: string) =>
    openTraceStore('s3://trace-bucket/traces', { BRIEFRENDER_TRACE_STORE_ENDPOINT: endpoint, BRIEFRENDER_TRACE_STORE_REGION: 'auto', BRIEFRENDER_TRACE_STORE_PATH_STYLE: '1' });

  assert.equal(
    await traceOneRequest(storeAt(fake.endpoint)),
    `The trace of this run could not be saved. The sign-in for the trace storage s3://trace-bucket/traces/ at ${fake.endpoint} is missing or has expired; sign in again. The run itself is not affected.`,
  );
  assert.equal(
    await traceOneRequest(storeAt('http://127.0.0.1:1')),
    'The trace of this run could not be saved. The trace storage s3://trace-bucket/traces/ at http://127.0.0.1:1 could not be reached. The run itself is not affected.',
  );
});
