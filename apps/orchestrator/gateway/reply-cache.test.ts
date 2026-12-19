import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import * as z from 'zod';
import { GatewayError, requestBody, type JsonRequest, type TextRequest } from './model-gateway.ts';
import { REPLY_CACHE_FORMAT, replyCacheKey, withReplyCache } from './reply-cache.ts';
import { createScriptedGateway, type ScriptedCall } from './scripted-gateway.ts';

async function freshCacheDir(t: TestContext): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), 'reply-cache-test-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  return folder;
}

const textRequest: TextRequest = {
  stage: 'annotate',
  label: 'el_1_2',
  model: 'claude-haiku-5-5',
  maxTokens: 256,
  prompt: 'Describe this chart.',
};

const sentencesSchema = z.object({ sentences: z.array(z.string()) });
const jsonRequest: JsonRequest<{ sentences: string[] }> = {
  ...textRequest,
  stage: 'narration',
  label: 'scn_02',
  schemaName: 'narration',
  schema: sentencesSchema,
};

function scriptedFor(prompts: string[], reply: unknown = 'A chart.') {
  const calls: ScriptedCall[] = prompts.map((prompt) => ({ prompt, reply }));
  return createScriptedGateway(calls);
}

// The path of the one entry file a request is stored in.
function entryPath(cacheDir: string, gatewayName: string, request: TextRequest): string {
  const key = replyCacheKey(gatewayName, requestBody(request));
  return join(cacheDir, key.slice(0, 2), `${key}.json`);
}

function assertCacheCorrupt(path: string) {
  return (error: unknown) =>
    error instanceof GatewayError &&
    error.code === 'cache_corrupt' &&
    error.message.includes(path) &&
    error.message.includes('delete it and run again');
}

test('a second identical request is answered from disk without calling the inner gateway', async (t) => {
  const cacheDir = await freshCacheDir(t);
  const inner = scriptedFor([textRequest.prompt]);
  const gateway = withReplyCache(inner, cacheDir);

  const first = await gateway.sendText(textRequest);
  const second = await gateway.sendText(textRequest);

  assert.equal(first.fromCache, false);
  assert.equal(second.fromCache, true);
  assert.equal(second.value, 'A chart.');
  assert.equal(inner.received.length, 1);
});

test('a JSON reply is cached and comes back checked', async (t) => {
  const cacheDir = await freshCacheDir(t);
  const inner = scriptedFor([jsonRequest.prompt], { sentences: ['One.'] });
  const gateway = withReplyCache(inner, cacheDir);

  await gateway.sendJson(jsonRequest);
  const second = await gateway.sendJson(jsonRequest);

  assert.equal(second.fromCache, true);
  assert.deepEqual(second.value, { sentences: ['One.'] });
  assert.equal(inner.received.length, 1);
});

test('a different model is a miss', async (t) => {
  const cacheDir = await freshCacheDir(t);
  const inner = scriptedFor([textRequest.prompt, textRequest.prompt]);
  const gateway = withReplyCache(inner, cacheDir);

  await gateway.sendText(textRequest);
  const other = await gateway.sendText({ ...textRequest, model: 'claude-sonnet-5-5' });

  assert.equal(other.fromCache, false);
  assert.equal(inner.received.length, 2);
});

test('one changed prompt character is a miss', async (t) => {
  const cacheDir = await freshCacheDir(t);
  const changedPrompt = 'Describe this chart!';
  const inner = scriptedFor([textRequest.prompt, changedPrompt]);
  const gateway = withReplyCache(inner, cacheDir);

  await gateway.sendText(textRequest);
  const other = await gateway.sendText({ ...textRequest, prompt: changedPrompt });

  assert.equal(other.fromCache, false);
  assert.equal(inner.received.length, 2);
});

test('a different max_tokens is a miss', async (t) => {
  const cacheDir = await freshCacheDir(t);
  const inner = scriptedFor([textRequest.prompt, textRequest.prompt]);
  const gateway = withReplyCache(inner, cacheDir);

  await gateway.sendText(textRequest);
  const other = await gateway.sendText({ ...textRequest, maxTokens: 512 });

  assert.equal(other.fromCache, false);
  assert.equal(inner.received.length, 2);
});

test('the label is never sent, so it does not change the key', async (t) => {
  const cacheDir = await freshCacheDir(t);
  const inner = scriptedFor([textRequest.prompt]);
  const gateway = withReplyCache(inner, cacheDir);

  await gateway.sendText(textRequest);
  const relabelled = await gateway.sendText({ ...textRequest, label: 'other label' });

  assert.equal(relabelled.fromCache, true);
});

test('the scripted and the Anthropic gateway never share an entry', () => {
  const body = requestBody(textRequest);
  assert.notEqual(replyCacheKey('scripted', body), replyCacheKey('anthropic', body));
  assert.match(replyCacheKey('scripted', body), /^[0-9a-f]{64}$/);
});

test('the cache reports the name of the gateway it wraps', async (t) => {
  const cacheDir = await freshCacheDir(t);
  assert.equal(withReplyCache(scriptedFor([]), cacheDir).name, 'scripted');
});

test('an entry whose stored request differs is cache_corrupt and names the file', async (t) => {
  const cacheDir = await freshCacheDir(t);
  const gateway = withReplyCache(scriptedFor([textRequest.prompt]), cacheDir);
  await gateway.sendText(textRequest);

  const path = entryPath(cacheDir, 'scripted', textRequest);
  const entry = JSON.parse(await readFile(path, 'utf8'));
  entry.request.max_tokens = 999;
  await writeFile(path, JSON.stringify(entry));

  await assert.rejects(gateway.sendText(textRequest), assertCacheCorrupt(path));
});

test('a file that is not JSON is cache_corrupt', async (t) => {
  const cacheDir = await freshCacheDir(t);
  const gateway = withReplyCache(scriptedFor([textRequest.prompt]), cacheDir);
  await gateway.sendText(textRequest);

  const path = entryPath(cacheDir, 'scripted', textRequest);
  await writeFile(path, '{"format": "briefrender-reply-cache/1", "val'); // a half-written file

  await assert.rejects(gateway.sendText(textRequest), assertCacheCorrupt(path));
});

test('an entry with the wrong format is cache_corrupt', async (t) => {
  const cacheDir = await freshCacheDir(t);
  const gateway = withReplyCache(scriptedFor([textRequest.prompt]), cacheDir);
  await gateway.sendText(textRequest);

  const path = entryPath(cacheDir, 'scripted', textRequest);
  const entry = JSON.parse(await readFile(path, 'utf8'));
  entry.format = `${REPLY_CACHE_FORMAT}-old`;
  await writeFile(path, JSON.stringify(entry));

  await assert.rejects(gateway.sendText(textRequest), assertCacheCorrupt(path));
});

test('a stored JSON reply that fails the schema is cache_corrupt', async (t) => {
  const cacheDir = await freshCacheDir(t);
  const gateway = withReplyCache(scriptedFor([jsonRequest.prompt], { sentences: ['One.'] }), cacheDir);
  await gateway.sendJson(jsonRequest);

  const path = entryPath(cacheDir, 'scripted', jsonRequest);
  const entry = JSON.parse(await readFile(path, 'utf8'));
  entry.value = { sentences: 'not a list' };
  await writeFile(path, JSON.stringify(entry));

  await assert.rejects(gateway.sendJson(jsonRequest), assertCacheCorrupt(path));
});

test('a stored text reply that is not a string is cache_corrupt', async (t) => {
  const cacheDir = await freshCacheDir(t);
  const gateway = withReplyCache(scriptedFor([textRequest.prompt]), cacheDir);
  await gateway.sendText(textRequest);

  const path = entryPath(cacheDir, 'scripted', textRequest);
  const entry = JSON.parse(await readFile(path, 'utf8'));
  entry.value = 42;
  await writeFile(path, JSON.stringify(entry));

  await assert.rejects(gateway.sendText(textRequest), assertCacheCorrupt(path));
});

test('a failed inner call writes nothing', async (t) => {
  const cacheDir = await freshCacheDir(t);
  const inner = createScriptedGateway([{ prompt: textRequest.prompt, failWith: 'provider_error' }]);
  const gateway = withReplyCache(inner, cacheDir);

  await assert.rejects(gateway.sendText(textRequest), (error) => error instanceof GatewayError);

  assert.deepEqual(await readdir(cacheDir, { recursive: true }), []);
});

test('no temporary file is left after a write', async (t) => {
  const cacheDir = await freshCacheDir(t);
  const gateway = withReplyCache(scriptedFor([textRequest.prompt]), cacheDir);

  await gateway.sendText(textRequest);

  const names = await readdir(cacheDir, { recursive: true });
  const files = names.filter((name) => name.endsWith('.json') || name.endsWith('.tmp'));
  assert.equal(files.length, 1);
  assert.ok(files[0]?.endsWith('.json'));
});
