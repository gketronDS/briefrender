// The gate in front of recording text: only a case that the loader read, and whose provenance
// says that nobody's private words are in it, can get past it.
import assert from 'node:assert/strict';
import { mkdtemp, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import type { EvaluationCase } from './case-schema.ts';
import { loadDataset } from './load-dataset.ts';
import { newRepositoryDatasetFolder, sampleCase, sampleManifest, writeDataset } from './testing/sample-dataset.ts';
import { TextPermission, permissionToRecordText } from './text-permission.ts';

const scratch = await mkdtemp(join(tmpdir(), 'briefrender-permission-'));
const repositoryFolder = await newRepositoryDatasetFolder();
after(async () => {
  await rm(scratch, { recursive: true, force: true });
  await rm(repositoryFolder, { recursive: true, force: true });
});

type Kind = EvaluationCase['provenance']['kind'];

async function writeCase(folder: string, kind: Kind): Promise<string> {
  const written = sampleCase('a');
  written.provenance.kind = kind;
  return writeDataset(folder, sampleManifest(['a']), { a: written });
}

// The only case of the dataset in the repository's own folder, or in the one that is named.
async function loadedCase(kind: Kind, folder?: string): Promise<EvaluationCase> {
  const loading = await loadDataset(folder ?? (await writeCase(repositoryFolder, kind)));
  assert.ok(loading.status === 'loaded', JSON.stringify(loading));
  return loading.dataset.cases[0]!;
}

for (const kind of ['made_up', 'public'] as const) {
  test(`a loaded case that is ${kind} may be recorded, under its own id only`, async () => {
    const permission = permissionToRecordText(await loadedCase(kind));
    assert.ok(TextPermission.covers(permission, 'a'));
    assert.ok(!TextPermission.covers(permission, 'b'));
  });
}

for (const kind of ['made_up', 'public'] as const) {
  test(`a case that says ${kind} in a folder outside the repository's datasets may not be recorded`, async () => {
    const outside = await writeCase(join(scratch, kind), kind);
    const evaluationCase = await loadedCase(kind, outside);
    assert.equal(permissionToRecordText(evaluationCase), null);
    assert.throws(() => new TextPermission(evaluationCase), /may not be recorded/);
  });
}

test('where a dataset really is decides, not the path that leads to it', async (t) => {
  const outside = await writeCase(join(scratch, 'really-outside'), 'made_up');
  const linkInside = `${repositoryFolder}-link`;
  await symlink(outside, linkInside);
  t.after(() => rm(linkInside));
  assert.equal(permissionToRecordText(await loadedCase('made_up', linkInside)), null);
  const climbing = join(repositoryFolder, '..') + '/../../../../../../../../../../..' + outside;
  assert.equal(permissionToRecordText(await loadedCase('made_up', climbing)), null);

  const linkOutside = join(scratch, 'link-to-inside');
  await symlink(await writeCase(repositoryFolder, 'made_up'), linkOutside);
  assert.notEqual(permissionToRecordText(await loadedCase('made_up', linkOutside)), null);
});

test('a loaded case that is anonymised may not be recorded', async () => {
  const evaluationCase = await loadedCase('anonymised');
  assert.equal(permissionToRecordText(evaluationCase), null);
  assert.throws(() => new TextPermission(evaluationCase), /may not be recorded/);
});

test('a case that did not come through the loader may not be recorded, whatever it says', async () => {
  const loaded = await loadedCase('made_up');
  for (const evaluationCase of [sampleCase('a'), { ...loaded }, structuredClone(loaded)]) {
    assert.equal(permissionToRecordText(evaluationCase), null);
    assert.throws(() => new TextPermission(evaluationCase), /may not be recorded/);
  }
});

test('a loaded case cannot be changed afterwards, so its text is the text that was checked', async () => {
  const anonymised = await loadedCase('anonymised');
  assert.throws(() => (anonymised.provenance.kind = 'made_up'), TypeError);
  const madeUp = await loadedCase('made_up');
  assert.throws(() => (madeUp.brief.slides[0]!.heading = 'Customer text'), TypeError);
  assert.throws(() => madeUp.brief.facts.push(madeUp.brief.facts[0]!), TypeError);
});

test('nothing that only looks like a permission is one', () => {
  const lookalikes = [true, { caseId: 'a' }, Object.create(TextPermission.prototype), null, undefined, 'a'];
  for (const lookalike of lookalikes) {
    assert.equal(TextPermission.covers(lookalike, 'a'), false);
  }
  // @ts-expect-error A plain object is not a permission for the compiler either.
  const fromObject: TextPermission = { caseId: 'a' };
  // @ts-expect-error And neither is a flag.
  const fromFlag: TextPermission = true;
  void [fromObject, fromFlag];
});
