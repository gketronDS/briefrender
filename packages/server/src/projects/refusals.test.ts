import assert from 'node:assert/strict';
import { test } from 'node:test';
import { staleVersion } from './refusals.ts';

test('a stale save names a few changes in its sentence and lists all of them beside it', () => {
  const newest = { number: 5, id: 'v5' };
  const paths = ['/a', '/b', '/c', '/d', '/e\u202e', '/f', '/g'];
  assert.deepEqual(staleVersion(newest, paths, 4), {
    code: 'stale_version',
    message: 'Not saved: the project is now at version 5 (changed: "/a", "/b", "/c", "/d", "/e\\u202e" and 2 more), and your copy started from version 4.',
    newest,
    changedPaths: paths,
  });
});
