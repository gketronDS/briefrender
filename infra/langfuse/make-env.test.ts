import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { readTracingSettings } from '../../apps/orchestrator/gateway/langfuse-setup.ts';
import { makeEnvFiles } from './make-env.ts';

const SCRIPT = fileURLToPath(new URL('./make-env.ts', import.meta.url));
const COMPOSE_FILE = fileURLToPath(new URL('./docker-compose.yml', import.meta.url));

async function emptyFolder(t: TestContext): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), 'briefrender-make-env-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  return folder;
}

function valuesIn(envText: string): Record<string, string> {
  const lines = envText.split('\n').filter((line) => line !== '' && !line.startsWith('#'));
  return Object.fromEntries(lines.map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]));
}

test('two files are written that only their owner can read, with new random secrets each time', async (t) => {
  const [first, second] = [await emptyFolder(t), await emptyFolder(t)];
  assert.equal(await makeEnvFiles(first), 'written');
  assert.equal(await makeEnvFiles(second), 'written');

  assert.deepEqual((await readdir(first)).toSorted(), ['.env', '.env.cli']);
  for (const name of ['.env', '.env.cli']) {
    assert.equal((await stat(join(first, name))).mode & 0o777, 0o600, name);
  }
  const firstValues = valuesIn(await readFile(join(first, '.env'), 'utf8'));
  const secondValues = valuesIn(await readFile(join(second, '.env'), 'utf8'));
  const { LANGFUSE_INIT_USER_EMAIL: _email, ...secrets } = firstValues;
  assert.equal(new Set(Object.values(secrets)).size, Object.keys(secrets).length);
  for (const [name, value] of Object.entries(secrets)) {
    // Letters, digits and dashes only: safe inside a database address and a command line.
    assert.match(value, /^[a-z0-9-]{32,}$/, name);
    assert.notEqual(value, secondValues[name], name);
  }
  assert.match(firstValues.ENCRYPTION_KEY!, /^[0-9a-f]{64}$/);
});

test("the CLI's file holds the project's keys, and none of the server's own secrets", async (t) => {
  const folder = await emptyFolder(t);
  await makeEnvFiles(folder);
  const server = valuesIn(await readFile(join(folder, '.env'), 'utf8'));
  const cli = valuesIn(await readFile(join(folder, '.env.cli'), 'utf8'));

  assert.deepEqual(cli, {
    LANGFUSE_BASE_URL: 'http://localhost:3000',
    LANGFUSE_PUBLIC_KEY: server.LANGFUSE_INIT_PROJECT_PUBLIC_KEY,
    LANGFUSE_SECRET_KEY: server.LANGFUSE_INIT_PROJECT_SECRET_KEY,
  });
  // The beginnings Langfuse insists on.
  assert.match(cli.LANGFUSE_PUBLIC_KEY!, /^pk-lf-/);
  assert.match(cli.LANGFUSE_SECRET_KEY!, /^sk-lf-/);
  assert.equal(readTracingSettings(cli, { kind: 'on' }).kind, 'on');
});

test('a file that exists is never overwritten, and nothing is written beside it', async (t) => {
  for (const name of ['.env', '.env.cli']) {
    const folder = await emptyFolder(t);
    await writeFile(join(folder, name), 'KEEP=me\n');
    assert.equal(await makeEnvFiles(folder), 'exists');
    assert.deepEqual(await readdir(folder), [name]);
    assert.equal(await readFile(join(folder, name), 'utf8'), 'KEEP=me\n');
  }
});

test('when the second file cannot be written the first is removed, so that the script can be run again', async (t) => {
  const folder = await emptyFolder(t);
  // A link that points nowhere looks like a missing file, and yet cannot be created.
  await symlink(join(folder, 'nowhere'), join(folder, '.env.cli'));

  await assert.rejects(makeEnvFiles(folder), /EEXIST/);

  assert.deepEqual(await readdir(folder), ['.env.cli']);
});

test('the script says what it did without showing a secret', async (t) => {
  const folder = await emptyFolder(t);
  const run = () => spawnSync(process.execPath, [SCRIPT, folder], { encoding: 'utf8' });

  const first = run();
  assert.equal(first.status, 0, first.stderr);
  const { LANGFUSE_INIT_USER_EMAIL: _email, ...secrets } = valuesIn(await readFile(join(folder, '.env'), 'utf8'));
  for (const [name, value] of Object.entries(secrets)) {
    assert.ok(!(first.stdout + first.stderr).includes(value), name);
  }

  const again = run();
  assert.equal(again.status, 1);
  assert.match(again.stderr, /^Nothing was changed: /);
});

// Read as text: the repository has no YAML reader, and Docker is not needed for the tests.
test('the compose file has exact versions but for MinIO, local ports only, and no secret with a default', async (t) => {
  const compose = await readFile(COMPOSE_FILE, 'utf8');
  const yaml = compose.split('\n').filter((line) => !line.trim().startsWith('#')).join('\n');

  const images = [...yaml.matchAll(/^ {4}image: (.+)$/gm)].map((match) => match[1]!);
  assert.equal(images.length, 6);
  // The one image without versions, the same that Langfuse's own file uses.
  const minioImage = 'cgr.dev/chainguard/minio:latest';
  assert.ok(images.includes(minioImage));
  for (const image of images.filter((name) => name !== minioImage)) {
    assert.match(image, /:\d+\.\d+[.\d]*$/);
  }

  const ports = [...yaml.matchAll(/^ {4}ports:\n((?: {6}- .+\n)+)/gm)].map((match) => match[1]!.trim());
  assert.deepEqual(ports, ['- 127.0.0.1:3000:3000']);
  assert.match(yaml, /TELEMETRY_ENABLED: "false"/);

  // Every ${…} stops compose when it is missing, and make-env.ts writes every one of them.
  const variables = [...yaml.matchAll(/\$\{([^}]*)\}/g)].map((match) => match[1]!);
  const names = variables.map((variable) => variable.replace(/:\?is missing\. Run make-env\.ts first$/, ''));
  assert.ok(names.every((name) => /^[A-Z_]+$/.test(name)), names.join(' '));
  const folder = await emptyFolder(t);
  await makeEnvFiles(folder);
  const written = Object.keys(valuesIn(await readFile(join(folder, '.env'), 'utf8')));
  assert.deepEqual([...new Set(names)].toSorted(), written.toSorted());

  // A password or key written into the file itself would be a default for everybody.
  const secretLines = yaml.split('\n').filter((line) => /(PASSWORD|SECRET|SALT|REDIS_AUTH|_KEY): /.test(line));
  assert.ok(secretLines.length > 0);
  assert.ok(secretLines.every((line) => line.includes(':?')), secretLines.join('\n'));
});
