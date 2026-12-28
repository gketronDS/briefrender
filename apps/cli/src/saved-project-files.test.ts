import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { KEPT_NAMES, UNSTORED_NAMES } from './saved-project-files.ts';

test('the guide names every file that is kept, and every file that is not', async () => {
  const guide = await readFile(new URL('../../../docs/saved-projects.md', import.meta.url), 'utf8');
  const section = guide.split('\n## ').find((part) => part.startsWith('What is not kept')) ?? assert.fail('the section is gone');
  const [kept, notKept] = section.split('It does not keep these yet');
  for (const name of KEPT_NAMES) {
    assert.ok(kept?.includes(`\`${name}\``), name);
  }
  for (const name of UNSTORED_NAMES) {
    assert.ok(notKept?.includes(`\`${name}\``), name);
  }
});
