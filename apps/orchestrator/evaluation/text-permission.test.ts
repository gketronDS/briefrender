// The gate in front of recording text: only a case that the loader read, and whose provenance
// says that nobody's private words are in it, can get past it.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import type { EvaluationCase } from './case-schema.ts';
import { loadDataset } from './load-dataset.ts';
import { sampleCase, sampleManifest, writeDataset } from './testing/sample-dataset.ts';
import { TextPermission, permissionToRecordText } from './text-permission.ts';

const scratch = await mkdtemp(join(tmpdir(), 'briefrender-permission-'));
after(() => rm(scratch, { recursive: true, force: true }));

async function loadedCase(kind: EvaluationCase['provenance']['kind']): Promise<EvaluationCase> {
  const written = sampleCase('a');
  written.provenance.kind = kind;
  const folder = await writeDataset(join(scratch, kind), sampleManifest(['a']), { a: written });
  const loading = await loadDataset(folder);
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
