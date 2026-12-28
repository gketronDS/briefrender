// Checks the files only: no container is started here.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

const compose = await readFile(new URL('./docker-compose.yml', import.meta.url), 'utf8');
const guide = await readFile(new URL('../../docs/saved-projects.md', import.meta.url), 'utf8');
const yaml = compose.split('\n').filter((line) => !line.trim().startsWith('#')).join('\n');

function settingOf(name: string): string {
  return new RegExp(`^ {6}${name}: (.+)$`, 'm').exec(yaml)?.[1] ?? assert.fail(`${name} is not set`);
}

test('the server is reached from this machine only, and keeps its data in a named volume', () => {
  const ports = [...yaml.matchAll(/^ {4}ports:\n((?: {6}- .+\n)+)/gm)].map((match) => match[1]?.trim());
  assert.deepEqual(ports, ['- 127.0.0.1:5433:5432']);
  assert.doesNotMatch(yaml, /network_mode|expose/);
  assert.match(yaml, /^ {4}volumes:\n {6}- postgres_data:\/var\/lib\/postgresql\/data$/m);
  assert.match(yaml, /^volumes:\n {2}postgres_data:$/m);
  // Sorting by the image's own language rules could break the indexes when the image changes.
  assert.match(settingOf('POSTGRES_INITDB_ARGS'), /--locale=C /);
  assert.match(yaml, /^ {4}image: docker\.io\/postgres:16$/m);
  assert.match(yaml, /^ {4}healthcheck:\n {6}test: .*pg_isready/m);
});

test("the guide's address fits the server, and its command names this file", () => {
  const address = new URL(/postgresql:\/\/[^\s@]+@[^\s]+/.exec(guide)?.[0] ?? assert.fail('the guide has no address'));
  assert.equal(`${address.hostname}:${address.port}`, '127.0.0.1:5433');
  assert.equal(address.username, settingOf('POSTGRES_USER'));
  assert.equal(address.password, settingOf('POSTGRES_PASSWORD'));
  assert.equal(address.pathname, `/${settingOf('POSTGRES_DB')}`);
  const files = [...guide.matchAll(/docker compose -f (\S+)/g)].map((match) => match[1]);
  assert.ok(files.length > 0 && files.every((file) => file === 'infra/postgres/docker-compose.yml'), files.join(' '));
});
