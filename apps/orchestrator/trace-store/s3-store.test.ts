// The real S3 library against a small server on this machine. No sign-in of the person who
// runs the tests is used: the library is pointed at files made here.
import assert from 'node:assert/strict';
import dns from 'node:dns';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, beforeEach, test } from 'node:test';
import { openTraceStore } from './store-location.ts';
import { startFakeS3 } from './testing/fake-s3.ts';
import type { FakeS3 } from './testing/fake-s3.ts';
import { TraceStoreError, newTraceFileName } from './trace-store.ts';
import type { TraceStoreErrorKind } from './trace-store.ts';

const scratch = await mkdtemp(join(tmpdir(), 'briefrender-s3-store-test-'));
after(() => rm(scratch, { recursive: true, force: true }));
const credentialsFile = join(scratch, 'credentials');

for (const name of Object.keys(process.env).filter((variable) => variable.startsWith('AWS_'))) {
  delete process.env[name];
}
Object.assign(process.env, {
  AWS_SHARED_CREDENTIALS_FILE: credentialsFile,
  AWS_CONFIG_FILE: join(scratch, 'config'),
  AWS_EC2_METADATA_DISABLED: 'true',
});

const signIn = (keyId: string) => writeFile(credentialsFile, `[default]\naws_access_key_id = ${keyId}\naws_secret_access_key = not-real\naws_session_token = not-real\n`);
beforeEach(() => signIn('first-key'));

const NAME = newTraceFileName(new Date('2026-01-02T03:04:05.678Z'));
const BYTES = Buffer.from('{"resourceSpans":[]}\n');

function openFake(fake: FakeS3) {
  return openTraceStore('s3://trace-bucket/team/traces', {
    BRIEFRENDER_TRACE_STORE_ENDPOINT: fake.endpoint,
    BRIEFRENDER_TRACE_STORE_REGION: 'auto',
    BRIEFRENDER_TRACE_STORE_PATH_STYLE: '1',
  });
}

async function failureOf(work: Promise<unknown>): Promise<{ kind: TraceStoreErrorKind; message: string }> {
  const error = await work.then(() => null, (reason: unknown) => reason);
  assert.ok(error instanceof TraceStoreError, String(error));
  return { kind: error.kind, message: error.message };
}

test('a file is put under the prefix, listed and read back unchanged', async (t) => {
  const fake = await startFakeS3(t);
  const store = openFake(fake);
  assert.equal(store.address, `s3://trace-bucket/team/traces/ at ${fake.endpoint}`);
  await store.put(NAME, BYTES);
  assert.deepEqual([...fake.objects.keys()], [`trace-bucket/team/traces/${NAME}`]);
  assert.deepEqual(fake.objects.get(`trace-bucket/team/traces/${NAME}`), BYTES);
  assert.deepEqual(await store.list(), [NAME]);
  assert.deepEqual(await store.get(NAME, BYTES.length), { kind: 'bytes', bytes: BYTES });
  assert.deepEqual(await store.get(NAME, BYTES.length - 1), { kind: 'too-large' });
  assert.deepEqual(await store.get(newTraceFileName(new Date()), 10), { kind: 'missing' });
});

test('every page of a long list is read, and nothing outside the prefix', async (t) => {
  const fake = await startFakeS3(t);
  const names = Array.from({ length: 2_345 }, (_, index) => newTraceFileName(new Date(index)));
  names.forEach((name) => fake.objects.set(`trace-bucket/team/traces/${name}`, BYTES));
  for (const other of ['team/traces-of-others/a.json', 'team/traces/deeper/b.json', 'c.json']) {
    fake.objects.set(`trace-bucket/${other}`, BYTES);
  }
  assert.deepEqual((await openFake(fake).list()).sort(), names.sort());
  assert.equal(fake.requests.length, 3);
  assert.ok(fake.requests.every((request) => request.startsWith('GET /trace-bucket') && request.includes('prefix=team%2Ftraces%2F')));
});

test('an address in the AWS settings is not used: without our own setting the files go to AWS, as the store says', async (t) => {
  const fake = await startFakeS3(t);
  const configFile = join(scratch, 'config-with-endpoint');
  await writeFile(configFile, `[default]\nregion = eu-central-1\nendpoint_url = ${fake.endpoint}\n`);
  const usualConfigFile = process.env.AWS_CONFIG_FILE;
  Object.assign(process.env, { AWS_CONFIG_FILE: configFile, AWS_ENDPOINT_URL: fake.endpoint });
  t.after(() => {
    process.env.AWS_CONFIG_FILE = usualConfigFile;
    delete process.env.AWS_ENDPOINT_URL;
  });
  // Every name lookup fails, so the test never leaves this machine.
  const hosts = new Set<string>();
  t.mock.method(dns, 'lookup', (host: string, _options: unknown, done: (error: Error) => void) => {
    hosts.add(host);
    process.nextTick(done, Object.assign(new Error('no network'), { code: 'ENOTFOUND' }));
  });

  const store = openTraceStore('s3://trace-bucket/team', { AWS_ENDPOINT_URL: fake.endpoint, AWS_ENDPOINT_URL_S3: fake.endpoint });
  assert.equal(store.address, 's3://trace-bucket/team/ at AWS');
  assert.equal((await failureOf(store.put(NAME, BYTES))).kind, 'unavailable');
  assert.deepEqual([[...hosts], fake.requests], [['trace-bucket.s3.eu-central-1.amazonaws.com'], []]);
});

test('names with special characters come back as they are', async (t) => {
  const fake = await startFakeS3(t);
  const oddNames = ['a b+c%41.json', 'line\nbreak\u001b[31m.json', '<Key>&amp;.json', '..'];
  oddNames.forEach((name) => fake.objects.set(`trace-bucket/team/traces/${name}`, BYTES));
  assert.deepEqual((await openFake(fake).list()).sort(), oddNames.sort());
});

test('an expired sign-in is told apart, and a new one is used without a restart', async (t) => {
  const fake = await startFakeS3(t);
  const store = openFake(fake);
  fake.expiredKeyIds.add('first-key');
  const signedOut = {
    kind: 'signed-out',
    message: `The sign-in for the trace storage ${store.address} is missing or has expired; sign in again.`,
  };
  assert.deepEqual(await failureOf(store.list()), signedOut);
  await rm(credentialsFile);
  assert.deepEqual(await failureOf(store.list()), signedOut);
  await signIn('second-key');
  assert.deepEqual(await store.list(), []);
});

test('other failures are one sentence each, without the words of the storage', async (t) => {
  const fake = await startFakeS3(t);
  const store = openFake(fake);
  const place = `The trace storage ${store.address}`;
  for (const [status, code, message] of [
    [403, 'AccessDenied', `${place} does not allow this sign-in to do that (HTTP 403).`],
    [404, 'NoSuchBucket', `${place} refused the request (HTTP 404).`],
    [301, 'PermanentRedirect', `${place} is in another region; set BRIEFRENDER_TRACE_STORE_REGION to the right one.`],
  ] as const) {
    fake.failure = { status, code };
    assert.deepEqual(await failureOf(store.list()), { kind: 'unavailable', message });
  }
  const nobodyThere = openTraceStore('s3://trace-bucket/x', { BRIEFRENDER_TRACE_STORE_ENDPOINT: 'http://127.0.0.1:1', BRIEFRENDER_TRACE_STORE_REGION: 'auto' });
  assert.deepEqual(await failureOf(nobodyThere.list()), { kind: 'unavailable', message: `The trace storage ${nobodyThere.address} could not be reached.` });
  const noRegion = openTraceStore('s3://trace-bucket/x', { BRIEFRENDER_TRACE_STORE_ENDPOINT: fake.endpoint });
  assert.equal((await failureOf(noRegion.list())).kind, 'setup');
  const requestCount = fake.requests.length;
  assert.equal((await failureOf(noRegion.checkSetup())).kind, 'setup');
  await store.checkSetup();
  assert.equal(fake.requests.length, requestCount, 'the check connects to nothing');
});

test('a place or setting that cannot work is refused before any request', () => {
  const refused = (place: string, env: Record<string, string> = {}) =>
    assert.throws(() => openTraceStore(place, env), (error) => error instanceof TraceStoreError && error.kind === 'setup', place);
  for (const place of ['', ' ', 's3://', 's3://bucket', 's3://bucket/', 's3://Bucket/x', 's3://bucket//x', 's3://bucket/../x', 's3://bucket/x/..', 's3://bucket/a b', 'https://example.com/x', 'gs://bucket/x']) {
    refused(place);
  }
  for (const endpoint of ['nonsense', 'ftp://example.com', 'https://user:password@example.com', 'https://example.com/?a']) {
    refused('s3://bucket/x', { BRIEFRENDER_TRACE_STORE_ENDPOINT: endpoint });
  }
  refused('s3://bucket/x', { BRIEFRENDER_TRACE_STORE_REGION: 'eu central' });
  assert.equal(openTraceStore('s3://bucket/x/', {}).address, 's3://bucket/x/ at AWS');
  assert.equal(openTraceStore('/a/traces/', {}).address, openTraceStore('/a/traces', {}).address);
});
