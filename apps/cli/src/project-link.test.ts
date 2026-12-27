import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, beforeEach, test } from 'node:test';
import { PROJECT_FILE, readProjectLink, writeProjectLink } from './project-link.ts';
import type { ProjectLink } from './project-link.ts';

const scratch = await mkdtemp(join(tmpdir(), 'briefrender-project-link-'));
after(() => rm(scratch, { recursive: true, force: true }));

let folder: string;
beforeEach(async () => {
  folder = await mkdtemp(join(scratch, 'job-'));
});

const LINK: ProjectLink = { projectId: 'project-1', versionNumber: 4, versionId: 'version-4', pending: null };

test('a link comes back as it was written, with and without a save in progress', async () => {
  const saving: ProjectLink = { ...LINK, pending: { kind: 'version', mutationId: `saveVersion:${'a'.repeat(64)}` } };
  for (const link of [LINK, saving]) {
    await writeProjectLink(folder, link);
    assert.deepEqual(await readProjectLink(folder), { status: 'linked', link });
  }
});

test('a folder without project.json belongs to no project', async () => {
  assert.deepEqual(await readProjectLink(folder), { status: 'none' });
});

test('a damaged link is one sentence', async () => {
  await writeProjectLink(folder, LINK);
  const good = JSON.parse(await readFile(join(folder, PROJECT_FILE), 'utf8')) as Record<string, unknown>;
  const noted = (mutation_id: string) => JSON.stringify({ ...good, pending: { kind: 'version', mutation_id } });
  const damaged = ['{', 'null', JSON.stringify({ ...good, version_number: 0 }), JSON.stringify({ ...good, address: 'x' }), noted('saveVersion:\0'), noted(`saveVersion:${'a'.repeat(64)}\n`), ' '.repeat(20_000)];
  for (const text of damaged) {
    await writeFile(join(folder, PROJECT_FILE), text);
    const result = await readProjectLink(folder);
    assert.ok(result.status === 'refused', text);
    assert.equal(result.refusal.code, 'link_damaged');
    assert.match(result.refusal.message, /^project\.json cannot be used \(.+\), so it is not known which project this folder belongs to\. Open the project into a new folder instead\.$/);
  }
});
