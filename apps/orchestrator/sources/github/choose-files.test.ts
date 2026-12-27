import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MOST_PARTS, chooseFiles } from './choose-files.ts';

const list = (...paths: string[]) => paths.map((path) => ({ path, blobId: 'a'.repeat(40), bytes: 10 }));

test('takes the README, the documents about structure and use, and one file for each part', () => {
  const chosen = chooseFiles(
    list('README.md', 'README.fr.md', 'CONTRIBUTING.md', 'docs/architecture.md', 'docs/release.md', 'package.json', 'compose.yaml', 'web/package.json', 'web/AGENTS.md', 'web/src/index.ts',
      'packages/core/src/index.ts', 'packages/core/src/deep/index.ts', 'packages/bare/src/one.ts', 'examples/README.md', '.agents/README.md', 'LICENSE', 'ee/LICENSE'),
  );
  assert.equal(chosen.readme?.path, 'README.md');
  assert.deepEqual(chosen.guides.map((file) => file.path), ['CONTRIBUTING.md', 'docs/architecture.md']);
  assert.equal(chosen.manifest?.path, 'package.json');
  assert.equal(chosen.compose?.path, 'compose.yaml');
  assert.deepEqual(chosen.parts.map(({ folder, file }) => [folder, file?.path ?? null]), [
    ['web', 'web/AGENTS.md'],
    ['packages/core', 'packages/core/src/index.ts'],
    ['packages/bare', null],
  ]);
  assert.deepEqual(chosen.licences.map((file) => file.path), ['LICENSE', 'ee/LICENSE']);
});

test('parts at the top come before those inside a folder of many, and the rest is named', () => {
  const inner = Array.from({ length: MOST_PARTS }, (_, index) => `packages/p${String(index).padStart(2, '0')}/README.md`);
  const chosen = chooseFiles(list(...inner, 'worker/README.md'));
  assert.equal(chosen.parts[0]?.folder, 'worker');
  assert.equal(chosen.parts.length, MOST_PARTS);
  assert.deepEqual(chosen.partsLeftOut, [`packages/p${MOST_PARTS - 1}`]);
});

test('a program named licence is no licence', () => {
  const chosen = chooseFiles(list('src/license.ts', 'a/LICENSE.md', 'b/LICENSE-APACHE', 'c/COPYING', 'd/LICENSE-2.0.txt', 'e/license-checker.js', 'f/COPYING.LESSER', 'g/MIT-LICENSE.txt', 'h/LICENSE_EE.txt', 'i/LICENSE.apache-2.0', 'licences/list.md', 'j/LICENSES.md', 'k/BSD-3-Clause-LICENSE.txt'));
  assert.deepEqual(chosen.licences.map((file) => file.path), ['a/LICENSE.md', 'b/LICENSE-APACHE', 'c/COPYING', 'd/LICENSE-2.0.txt', 'f/COPYING.LESSER', 'g/MIT-LICENSE.txt', 'h/LICENSE_EE.txt', 'i/LICENSE.apache-2.0', 'j/LICENSES.md', 'k/BSD-3-Clause-LICENSE.txt']);
});
